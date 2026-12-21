import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blobStoreConfigured,
  readBlobJson,
  writeBlobJson,
  mutateBlobJson,
} from '../api/_blob-store.ts';
import { sanitizeProperties } from '../api/_business-events.ts';
import { accountIdPath, accountPath, createSessionToken } from '../api/_customer-session.ts';
import addresses from '../api/customer-addresses.ts';
import account from '../api/customer-auth.ts';
import designs from '../api/customer-designs.ts';
import share from '../api/design-share.ts';
import { invoke, isolate, isolatedDb } from './isolated-api.mjs';

const member = { id: 'member', email: 'sample@club.invalid' };
const env = {
  ...isolatedDb,
  BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_unit_sample',
  SHABABUNA_AUTH_SECRET: 'isolated-session'.repeat(3),
};
const session = () => ({
  cookie: 'shababuna_customer_session=' + createSessionToken(member),
  'x-shababuna-account': member.id,
});
const draftPath = 'users/member/designs.json';
const blobHost = 'unit.private.blob.vercel-storage.com';

test('missing store identity and unsafe private paths are rejected before any blob requests', async (t) => {
  const calls = isolate(t);
  assert.equal(blobStoreConfigured(), false);
  process.env.BLOB_READ_WRITE_TOKEN = 'incomplete';
  assert.equal(blobStoreConfigured(), false);
  await assert.rejects(readBlobJson(draftPath), /blob_store_id_missing/);
  process.env.BLOB_READ_WRITE_TOKEN = env.BLOB_READ_WRITE_TOKEN;
  assert.equal(blobStoreConfigured(), true);
  for (const path of ['', '/', 'users//drafts', 'users/../drafts']) {
    await assert.rejects(readBlobJson(path), /invalid_blob_path/);
    await assert.rejects(writeBlobJson(path, []), /invalid_blob_path/);
  }
  assert.equal(calls.length, 0);
});

test('a successful blob write without JSON retains the canonical path and server ETag', async (t) => {
  const calls = isolate(t, env, ({ method, host }) =>
    method === 'PUT' && host === 'vercel.com'
      ? new Response('stored', { headers: { etag: '"v2"' } })
      : undefined,
  );
  const result = await writeBlobJson('/' + draftPath, [{ name: 'badge' }]);
  assert.deepEqual(result, { pathname: draftPath, etag: '"v2"' });
  assert.equal(calls[0].init.headers['x-vercel-blob-access'], 'private');
  assert.equal(calls[0].url.searchParams.get('pathname'), draftPath);
  assert.equal(calls[0].init.headers['x-add-random-suffix'], '0');
});

test('optimistic writes retry only stale versions and terminate without overwriting concurrent drafts', async (t) => {
  let revision = 0;
  const calls = isolate(t, env, ({ method, host }) => {
    if (method === 'GET' && host === blobHost) {
      revision++;
      return Response.json([{ revision }], { headers: { etag: '"rev-' + revision + '"' } });
    }
    if (method === 'PUT' && host === 'vercel.com')
      return new Response('stale revision', { status: 412 });
  });
  const add = (rows) => [...rows, { revision: 3 }];
  await assert.rejects(mutateBlobJson(draftPath, [], add, 0), /blob_mutation_failed/);
  assert.equal(calls.length, 0);
  await assert.rejects(mutateBlobJson(draftPath, [], add, 2), { status: 412 });
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'PUT', 'GET', 'PUT'],
  );
  const writes = calls.filter((c) => c.method === 'PUT');
  for (const [index, write] of writes.entries()) {
    assert.equal(write.init.headers['x-if-match'], '"rev-' + (index + 1) + '"');
    assert.deepEqual(JSON.parse(write.init.body), [{ revision: index + 1 }, { revision: 3 }]);
  }
});

test('interrupted draft writes are not repeated when their final state is unknown', async (t) => {
  const calls = isolate(t, env, ({ method }) => {
    if (method === 'GET') return new Response(null, { status: 404 });
    if (method === 'PUT') throw new TypeError('connection closed');
  });
  await assert.rejects(
    mutateBlobJson(draftPath, [], (rows) => [...rows, { name: 'team' }]),
    /connection closed/,
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'PUT'],
  );
  assert.equal(calls[1].init.headers['x-allow-overwrite'], '0');
});

test('a malformed address book can be reinitialized only for the active account', async (t) => {
  const calls = isolate(t, env, ({ host, method }) => {
    if (method === 'GET' && host === blobHost)
      return Response.json({ unexpected: 'state' }, { headers: { etag: '"v1"' } });
    if (method === 'PUT' && host === 'vercel.com') return Response.json({ etag: '"v2"' });
  });
  const body = {
    action: 'save',
    address: {
      firstName: 'Sample',
      lastName: 'Member',
      line1: 'Unit 8',
      country: 'ly',
      city: 'Tripoli',
      user_id: 'other',
    },
  };
  const headers = session();
  const stale = await invoke(addresses, {
    headers: { ...headers, 'x-shababuna-account': 'other' },
    body,
  });
  assert.equal(stale.code, 409);
  assert.equal(calls.length, 0);
  const saved = await invoke(addresses, { headers, body });
  assert.equal(saved.code, 200);
  assert.equal(saved.data.address.user_id, member.id);
  assert.equal(saved.data.address.country, 'LY');
  assert.equal(saved.data.address.is_default, true);
  const write = calls.find((c) => c.method === 'PUT');
  assert.equal(write.init.headers['x-if-match'], '"v1"');
  assert.equal(write.url.searchParams.get('pathname'), 'users/member/addresses.json');
  assert.deepEqual(JSON.parse(write.init.body), [saved.data.address]);
});

test('storage outages with nonstandard rejection values return a generic account error without writes', async (t) => {
  const failures = [
    null,
    { message: '' },
    'private storage failure',
    'private design failure',
    'private account failure',
  ];
  const calls = isolate(t, env, ({ host }) => {
    if (host === blobHost) return Promise.reject(failures.shift());
  });
  const headers = session();
  for (const [handler, req, error] of [
    [addresses, { body: { action: 'delete' } }, 'addresses_unavailable'],
    [addresses, { body: { action: 'save' } }, 'addresses_unavailable'],
    [addresses, { body: { action: 'default' } }, 'addresses_unavailable'],
    [designs, { method: 'GET' }, 'design_storage_unavailable'],
    [account, { body: { action: 'metadata' } }, 'account_service_unavailable'],
  ]) {
    const result = await invoke(handler, { headers, ...req });
    assert.equal(result.code, 503);
    assert.deepEqual(result.data, { ok: false, error });
  }
  assert.equal(failures.length, 0);
  assert.ok(!calls.some((c) => c.method === 'PUT'));
});

test('metadata updates support old accounts without a metadata field and reject role or id injection', async (t) => {
  const calls = isolate(t, env, ({ path, method }) => {
    if (path === '/' + accountIdPath(member.id)) return Response.json(member);
    if (method === 'PUT') return Response.json({ etag: '"v2"' });
  });
  const body = {
    action: 'metadata',
    metadata: { firstName: 'Sample', name: 'Sample Member', role: 'staff', id: 'other' },
  };
  const response = await invoke(account, { headers: session(), body });
  assert.equal(response.code, 200);
  const user = response.data.data.user;
  assert.equal(user.id, member.id);
  assert.equal(user.user_metadata.first_name, 'Sample');
  assert.equal(user.user_metadata.account_type, 'customer');
  assert.ok(!('role' in user.user_metadata));
  const writes = calls.filter((c) => c.method === 'PUT');
  assert.deepEqual(
    writes.map((c) => c.url.searchParams.get('pathname')),
    [accountIdPath(member.id), accountPath(member.email)],
  );
  for (const write of writes) {
    const stored = JSON.parse(write.init.body);
    assert.equal(stored.id, member.id);
    assert.deepEqual(stored.metadata, user.user_metadata);
  }
});

test('registration fails safely when the first private write loses connectivity', async (t) => {
  const calls = isolate(t, env, ({ method, host }) => {
    if (method === 'GET' && host === blobHost) return new Response(null, { status: 404 });
    if (method === 'PUT') throw new TypeError('connection closed');
  });
  const result = await invoke(account, {
    body: { action: 'signup', email: member.email, password: 'synthetic-account-input' },
  });
  assert.equal(result.code, 503);
  assert.equal(result.data.error, 'account_service_unavailable');
  assert.ok(!('set-cookie' in result.headers));
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 1);
});

test('sharing a design normalizes proxy address lists and forwards only the first client address to verification', async (t) => {
  const calls = isolate(
    t,
    { ...isolatedDb, TURNSTILE_SECRET_KEY: 'sample-only' },
    ({ host, path }) => {
      if (host === 'challenges.cloudflare.com') return Response.json({ success: true });
      if (path === '/rest/v1/rpc/respond_to_shared_design')
        return Response.json({ status: 'approved' });
    },
  );
  const body = { token: 'fixture-'.repeat(5), action: 'approve', turnstileToken: 'test-only' };
  for (const headers of [
    { 'x-forwarded-for': ['192.0.2.1, 192.0.2.2', '192.0.2.3'] },
    { 'x-real-ip': ['192.0.2.4', '192.0.2.5'] },
  ]) {
    const response = await invoke(share, { body, headers });
    assert.equal(response.code, 200);
    assert.deepEqual(response.data.result, { status: 'approved' });
  }
  const verifications = calls.filter((c) => c.host === 'challenges.cloudflare.com');
  assert.deepEqual(
    verifications.map((c) => new URLSearchParams(c.init.body).get('remoteip')),
    ['192.0.2.1', '192.0.2.4'],
  );
  const writes = calls.filter((c) => c.path.endsWith('/respond_to_shared_design'));
  assert.equal(writes.length, 2);
  for (const write of writes) assert.doesNotMatch(write.init.body, /test-only|192\.0\.2/);
});

test('proof reads fail closed on missing tokens and unstructured provider errors', async (t) => {
  const failures = [null, { message: '' }, 'private database failure'];
  isolate(t, isolatedDb, ({ path }) => {
    if (path === '/rest/v1/rpc/get_shared_design') return Promise.reject(failures.shift());
  });
  const noMethod = await invoke(share, { method: '' });
  assert.equal(noMethod.code, 405);
  assert.equal((await invoke(share, { method: 'GET' })).code, 400);
  for (let i = 0; i < 3; i++) {
    const response = await invoke(share, { method: 'GET', query: { token: 'fixture-'.repeat(5) } });
    assert.equal(response.code, 503);
    assert.deepEqual(response.data, { ok: false, error: 'design_share_unavailable' });
  }
  assert.equal(failures.length, 0);
});

test('analytics property filtering accepts absent metadata and drops nested customer records', () => {
  assert.deepEqual(sanitizeProperties(), {});
  assert.deepEqual(
    sanitizeProperties({
      email: 'private',
      user: { id: 3 },
      total: 8,
      note: '  paid ',
      enabled: true,
    }),
    { total: 8, note: 'paid', enabled: true },
  );
});
