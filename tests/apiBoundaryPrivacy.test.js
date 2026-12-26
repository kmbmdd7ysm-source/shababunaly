import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { isolate, invoke, isolatedDb, staffHeaders, requestId } from './isolated-api.mjs';
import clientError from '../api/client-error.ts';
import config from '../api/public-config.ts';
import geo from '../api/geo.ts';
import users from '../api/admin-users.ts';
import { hashPassword, verifyPassword } from '../api/_customer-session.ts';
import { decodeJwtPayload, requireStaffSession } from '../api/_staff-auth.ts';

test('browser diagnostics scrub personal and payment data in both stores without altering monitoring credentials', async (t) => {
  const calls = isolate(
    t,
    {
      ...isolatedDb,
      ERROR_MONITORING_INGEST_URL: 'https://monitor.invalid/service/9876543210',
      ERROR_MONITORING_TOKEN: 'monitor.1234567890',
    },
    () => new Response(null, { status: 204 }),
  );
  const body = {
    name: 'PaymentError',
    event: 'RETRY',
    code: 400,
    path: '/checkout?code=private#account',
    message: 'Call +218 900 123 456 or test@example.invalid. token=private Bearer private',
    occurredAt: '2026-11-02T00:00:00.000Z',
    context: {
      count: 2,
      visible: true,
      receipt: { bytes: 'private' },
      item: { token: 'private' },
      values: ['private'],
      contact: 'help@example.invalid',
      bankAccount: 'private',
      beneficiary: 'private value',
      detail: 'beneficiary=First private',
      source: 'a'.repeat(500),
      'bad@example.invalid': 'private',
      optional: null,
    },
  };
  const res = await invoke(clientError, { body });
  assert.equal(res.code, 202);
  assert.deepEqual(res.data, { ok: true });
  assert.match(res.headers['cache-control'], /no-store/);
  const writes = calls.filter((x) => x.path !== '/rest/v1/rpc/consume_edge_rate_limit');
  assert.deepEqual(writes.map((x) => x.path).sort(), [
    '/rest/v1/security_events',
    '/service/9876543210',
  ]);
  for (const { init, host } of writes) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'POST');
    assert.doesNotMatch(init.body, /private|example\.invalid|900 123|monitor\./);
    const row = JSON.parse(init.body);
    assert.equal(row.event_name, 'RETRY');
    assert.equal(row.error_name, 'PaymentError');
    assert.equal(row.error_code, '400');
    assert.equal(row.occurred_at, body.occurredAt);
    assert.equal(row.path, '/checkout');
    assert.deepEqual(row.context, {
      count: 2,
      visible: true,
      receipt: '[redacted]',
      item: '[redacted]',
      values: '[redacted]',
      contact: '[email]',
      bankAccount: '[redacted]',
      beneficiary: '[redacted]',
      detail: '[redacted]',
      source: 'a'.repeat(300),
      optional: '[redacted]',
    });
    if (host === 'monitor.invalid')
      assert.equal(init.headers.Authorization, 'Bearer monitor.1234567890');
  }
});

test('diagnostic guards stop unauthorized origins, oversize payloads and unsupported methods before delivery', async (t) => {
  const calls = isolate(t);
  for (const [req, code] of [
    [{ method: 'GET' }, 405],
    [{ headers: { origin: 'invalid', host: 'shop.invalid' } }, 403],
    [{ headers: { 'content-length': '20001' } }, 413],
  ]) {
    const res = await invoke(clientError, req);
    assert.equal(res.code, code);
    assert.equal(res.data.ok, false);
  }
  assert.equal(calls.length, 0);
});

test('diagnostics remain available without a token or when storage and a monitoring service fail', async (t) => {
  const calls = isolate(
    t,
    { ...isolatedDb, ERROR_MONITORING_INGEST_URL: 'https://monitor.invalid/errors' },
    () => {
      throw new Error('upstream offline');
    },
  );
  const result = await invoke(clientError, { body: 'invalid' });
  assert.equal(result.code, 202);
  const monitor = calls.find((c) => c.host === 'monitor.invalid');
  assert.equal(monitor.init.headers.Authorization, undefined);
  const data = JSON.parse(monitor.init.body);
  assert.equal(data.error_name, 'Error');
  assert.equal(data.event_name, 'client_error');
  assert.deepEqual(data.context, {});
  assert.equal(data.message, '');
  assert.ok(Number.isFinite(Date.parse(data.occurred_at)));
});

test('untrusted destination schemes and malformed event timestamps cannot reach external monitoring', async (t) => {
  const calls = isolate(t, isolatedDb, () => Response.json({}));
  for (const endpoint of [
    '',
    'not a url',
    'http://monitor.invalid',
    'https://sample@monitor.invalid',
    'https://:sample@monitor.invalid',
  ]) {
    process.env.ERROR_MONITORING_INGEST_URL = endpoint;
    const result = await invoke(clientError, {
      body: { occurredAt: 'private', context: [], name: {}, message: null },
    });
    assert.equal(result.code, 202);
  }
  assert.ok(calls.every((c) => c.host === 'db.invalid'));
  const writes = calls.filter((c) => c.path === '/rest/v1/security_events');
  assert.equal(writes.length, 5);
  for (const w of writes) {
    const row = JSON.parse(w.init.body);
    assert.deepEqual(row.context, {});
    assert.ok(Number.isFinite(Date.parse(row.occurred_at)));
  }
});

test('public configuration refuses mutations, supports cache-free HEAD and exposes only publishable fields', async (t) => {
  isolate(t, { SUPABASE_SERVICE_ROLE_KEY: 'never-publish' });
  const absent = await invoke(config, { method: 'GET' });
  assert.deepEqual(absent.data, { configured: false, supabaseUrl: '', supabaseAnonKey: '' });
  process.env.SUPABASE_URL = 'https://fallback.invalid';
  assert.equal((await invoke(config, { method: 'GET' })).data.configured, false);
  process.env.VITE_SUPABASE_URL = '  ';
  process.env.PUBLIC_SUPABASE_URL = 'https://public.invalid';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'public-fixture';
  const result = await invoke(config, { method: 'GET' });
  assert.deepEqual(result.data, {
    configured: true,
    supabaseUrl: 'https://public.invalid',
    supabaseAnonKey: 'public-fixture',
  });
  const head = await invoke(config, { method: 'HEAD' });
  assert.equal(head.code, 204);
  assert.equal(head.data, null);
  assert.match(head.headers['cache-control'], /no-store/);
  const denied = await invoke(config);
  assert.equal(denied.code, 405);
  assert.equal(denied.headers.allow, 'GET, HEAD');
});

test('the edge country is an uncached hint, with no inferred default destination', async (t) => {
  isolate(t);
  for (const [headers, country] of [
    [{}, ''],
    [{ 'x-vercel-ip-country': 'us' }, 'US'],
  ]) {
    const res = await invoke(geo, { headers, method: 'GET' });
    assert.deepEqual(res.data, { country });
    assert.equal(res.headers['cache-control'], 'private, no-store');
  }
});

test('existing customer verifiers reject corrupt storage records and fail closed if the library is unavailable', (t) => {
  const sample = 'test account fixture';
  const record = hashPassword(sample);
  const [scheme, salt, digest] = record.split('$');
  assert.equal(verifyPassword(sample, record), true);
  for (const invalid of [
    undefined,
    {},
    record.repeat(10),
    record + '$',
    scheme + '$' + salt.substring(1) + '$' + digest,
    record.slice(0, -3),
    scheme + '$' + salt + '=$' + digest,
    record + '=',
  ]) {
    assert.equal(verifyPassword(sample, invalid), false);
  }
  assert.equal(verifyPassword('', record), false);
  assert.equal(verifyPassword(sample.repeat(11), record), false);
  t.mock.method(crypto, 'scryptSync', () => {
    throw new Error('library unavailable');
  });
  assert.equal(verifyPassword(sample, record), false);
});

test('staff sessions require an active role and strong session assurance before restricted operations', async (t) => {
  let user = { id: 'local' };
  isolate(t, isolatedDb, () => Response.json(user));
  assert.equal(decodeJwtPayload(null), null);
  assert.equal(decodeJwtPayload('sample.not-json.sample'), null);
  const header = staffHeaders({ aal: 'aal2' });
  await assert.rejects(requireStaffSession({ headers: header }), /staff_required/);
  user = { id: 'local', app_metadata: { role: 'operations' } };
  await assert.rejects(requireStaffSession({ headers: staffHeaders({}) }), /mfa_required/);
  assert.equal(
    (await requireStaffSession({ headers: header }, { roles: ['operations'] })).role,
    'operations',
  );
  const other = staffHeaders({ aal: 'aal2', app_metadata: { role: 'admin' } });
  await assert.rejects(
    requireStaffSession({ headers: other }, { roles: ['admin'] }),
    /staff_required/,
  );
});

test('staff users sanitizes a missing metadata object, clamps pagination and does not expose raw fields', async (t) => {
  const headers = staffHeaders({ aal: 'aal2' });
  let result = Response.json({ users: [{ id: 'one', private: 'staff only' }] });
  const calls = isolate(t, isolatedDb, ({ path }) =>
    path === '/auth/v1/user'
      ? Response.json({ id: 'local', app_metadata: { role: 'super_admin' } })
      : result,
  );
  const page = await invoke(users, {
    method: 'GET',
    headers,
    query: { page: ['invalid'], perPage: ['invalid'] },
  });
  assert.deepEqual(
    { page: page.data.page, perPage: page.data.perPage, total: page.data.total },
    { page: 1, perPage: 50, total: 1 },
  );
  assert.equal(page.data.users[0].private, undefined);
  assert.equal(page.data.users[0].role, 'customer');
  result = new Response('not json');
  const empty = await invoke(users, {
    method: 'GET',
    headers,
    query: { page: 9999, perPage: 1000 },
  });
  assert.deepEqual(empty.data, { ok: true, users: [], page: 1000, perPage: 100, total: 0 });
  assert.equal(calls.at(-1).url.search, '?page=1000&per_page=100');
  assert.equal((await invoke(users, { method: 'PATCH', headers })).code, 400);
  assert.equal((await invoke(users, { method: null, headers })).code, 405);
});

test('staff update preserves metadata and correctly handles a declined admin request', async (t) => {
  const headers = staffHeaders({ aal: 'aal2' });
  const calls = isolate(t, isolatedDb, ({ path, method }) => {
    if (path === '/auth/v1/user')
      return Response.json({ id: 'local', app_metadata: { role: 'super_admin' } });
    if (method === 'GET') return Response.json({ id: requestId, app_metadata: null });
    return new Response('denied', { status: 403 });
  });
  const result = await invoke(users, {
    method: 'PATCH',
    headers,
    body: { userId: requestId, role: 'sales' },
  });
  assert.equal(result.code, 403);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { app_metadata: { role: 'sales' } });
});

test('no staff data is returned during identity outages or undefined upstream replies', async (t) => {
  const headers = staffHeaders({ aal: 'aal2' });
  let resolved = false;
  isolate(t, isolatedDb, ({ path }) => {
    if (path === '/auth/v1/user' && resolved)
      return Response.json({ id: 'local', app_metadata: { role: 'super_admin' } });
    return Promise.reject(null);
  });
  const denied = await invoke(users, { method: 'GET', headers });
  assert.equal(denied.code, 401);
  assert.deepEqual(denied.data, { ok: false, error: '' });
  resolved = true;
  const failed = await invoke(users, { method: 'GET', headers });
  assert.equal(failed.code, 502);
  assert.equal(failed.data.ok, false);
});

test('a statusless service outage cannot be mistaken for an approved staff request', async (t) => {
  const headers = staffHeaders({ aal: 'aal2' });
  let authenticated = false;
  isolate(t, isolatedDb, ({ path }) => {
    if (path === '/auth/v1/user' && authenticated)
      return Response.json({ id: 'local', app_metadata: { role: 'super_admin' } });
    return Promise.reject({ status: 0, message: 'offline' });
  });
  const denied = await invoke(users, { method: 'GET', headers });
  assert.equal(denied.code, 401);
  authenticated = true;
  const failed = await invoke(users, { method: 'GET', headers });
  assert.equal(failed.code, 502);
  assert.equal(failed.data.ok, false);
  assert.ok(!('users' in failed.data));
});

test('the native store counts reports privately and shares the same 20 per minute limit across instances', async (t) => {
  const headers = { 'user-agent': 'private-browser', 'x-real-ip': '192.0.2.40' };
  const body = { message: 'Phone +218 910000000 token=private', path: '/checkout?secret=value' };
  let state,
    version = 0;
  t.mock.method(Date, 'now', () => 60000);
  const calls = isolate(
    t,
    {
      NODE_ENV: 'production',
      BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_unit_fixture',
      SHABABUNA_STORE_SECRET: 'private-only'.repeat(4),
      ERROR_MONITORING_INGEST_URL: 'https://monitor.invalid/report',
    },
    ({ method, init, host, url }) => {
      if (host === 'monitor.invalid') return new Response(null, { status: 204 });
      if (method === 'GET') {
        assert.equal(host, 'unit.private.blob.vercel-storage.com');
        return state
          ? Response.json(state, { headers: { etag: String(version) } })
          : new Response(null, { status: 404 });
      }
      assert.equal(method, 'PUT');
      assert.equal(host, 'vercel.com');
      assert.equal(init.headers['x-vercel-blob-access'], 'private');
      assert.equal(init.headers['x-allow-overwrite'], state ? '1' : '0');
      assert.equal(init.headers['x-if-match'], state ? String(version) : undefined);
      assert.match(url.searchParams.get('pathname'), /^security\/client-error\/[a-f0-9]{3}\.json$/);
      state = JSON.parse(init.body);
      return Response.json({ etag: String(++version) });
    },
  );
  for (let n = 0; n < 20; n++)
    assert.equal((await invoke(clientError, { headers, body })).code, 202);
  const denied = await invoke(clientError, { headers, body });
  assert.equal(denied.code, 429);
  assert.equal(denied.headers['retry-after'], '60');
  assert.equal(version, 20);
  assert.equal(calls.filter((c) => c.host === 'monitor.invalid').length, 20);
  for (const call of calls)
    assert.doesNotMatch(
      call.url.href + (call.init.body || ''),
      /private-browser|192\.0\.2|private-only|token=private|910000000|secret=value/,
    );
  Date.now.mock.mockImplementation(() => 120000);
  assert.equal((await invoke(clientError, { headers, body })).code, 202);
  assert.deepEqual(Object.values(state.counts), [1]);
});

test('native reporting fails closed on storage failure or corrupted counters, and rejects write races', async (t) => {
  let get;
  let failure = 412;
  const calls = isolate(
    t,
    {
      NODE_ENV: 'production',
      BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_unit_fixture',
      SHABABUNA_STORE_SECRET: 'private-only'.repeat(4),
    },
    ({ method }) => (method === 'GET' ? get : new Response(null, { status: failure })),
  );
  for (const invalid of [
    new Response(null, { status: 502 }),
    Response.json({ window: 0, counts: {} }),
    Response.json({}, { headers: { etag: '1' } }),
  ]) {
    get = invalid;
    assert.equal((await invoke(clientError)).code, 503);
  }
  get = new Response(null, { status: 404 });
  for (const status of [409, 412, 500]) {
    failure = status;
    assert.equal((await invoke(clientError)).code, status === 500 ? 503 : 429);
  }
  const count = calls.length;
  process.env.SUPABASE_URL = 'https://partial.invalid';
  assert.equal((await invoke(clientError)).code, 503);
  delete process.env.SUPABASE_URL;
  process.env.SHABABUNA_STORE_SECRET = 'short';
  assert.equal((await invoke(clientError)).code, 503);
  assert.equal(calls.length, count);
});

test('native monitoring retains only an allowlisted event classification when no destination accepts the report', async (t) => {
  const calls = isolate(
    t,
    {
      NODE_ENV: 'production',
      BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_unit_fixture',
      SHABABUNA_STORE_SECRET: 'private-only'.repeat(4),
    },
    ({ method }) =>
      method === 'GET'
        ? new Response(null, { status: 404 })
        : method === 'PUT'
          ? Response.json({ etag: '1' })
          : new Response(null, { status: 502 }),
  );
  const body = {
    path: '/checkout/private?token=private',
    name: 'TypeError',
    message: 'secret content',
  };
  assert.equal((await invoke(clientError, { body })).code, 202);
  process.env.ERROR_MONITORING_INGEST_URL = 'https://monitor.invalid/offline';
  assert.equal(
    (
      await invoke(clientError, {
        body: { ...body, name: 'User private', path: '/private/address' },
      })
    ).code,
    202,
  );
  const writes = calls.filter((call) => call.method === 'PUT');
  assert.deepEqual(
    writes.map((call) => JSON.parse(call.init.body).lastSignal),
    [
      { kind: 'TypeError', area: 'checkout' },
      { kind: 'Error', area: 'other' },
    ],
  );
  for (const call of writes) assert.doesNotMatch(call.init.body, /secret|private|address/);
});
