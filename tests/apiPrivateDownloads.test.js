import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import read from '../api/private-file.ts';
import artwork from '../api/store-artwork.ts';
import {
  useProviderFixtures,
  execute,
  customer,
  staff,
  req,
  query,
  row,
  post,
  admin,
  lookup,
  file,
  fileBuffer,
  sha,
  secret,
  service,
  store,
  db,
  rest,
  guest,
  assetRow,
  enableCV,
  enableAnalytics,
  json,
} from './api-fixtures/provider.mjs';

describe('Private media access', () => {
  useProviderFixtures();

  const id = guest;
  const special = {
    id,
    original_name: file.name,
    storage_bucket: 'special-request-quarantine',
    storage_path: 'folder A/logo.webp',
    special_requests: { user_id: 'fixture-staff' },
    quarantine_status: 'clean',
    detected_mime: file.mime,
  };
  const clean = { ...assetRow, scan_status: 'clean' };
  const specialRow = (data, status) => row(query(rest + 'special_request_files'), data, status);
  const noSpecial = () => specialRow([]);
  const signedURL = '/object/sign/private/fake?token=mock-token';
  const signed = (item, data = { signedURL }, status = 200) =>
    post(
      store +
        'sign/' +
        (item.storage_bucket || item.bucket) +
        '/' +
        item.storage_path.split('/').map(encodeURIComponent).join('/'),
      data,
      status,
    );
  const get = (headers = customer, query = { id }) => ({ method: 'GET', headers, query });
  const expectAccess = (req, status, error, queue = []) => execute(read, req, status, error, queue);
  const expected = {
    ok: true,
    url: db + '/storage/v1' + signedURL,
    expiresIn: 300,
    name: file.name,
    mime: file.mime,
  };
  test('private-file GET authenticates before lookup and rejects unknown asset identifiers', async () => {
    const wrong = await expectAccess(req({ id }), 405, 'method_not_allowed');
    assert.equal(wrong.headers.allow, 'GET');
    await expectAccess(get({}), 401, 'authentication_required');
    await expectAccess(get(), 401, 'authentication_required', [admin('customer', 401)]);
    for (const q of [{}, { id: 'not-a-reference' }, { assetId: 'short' }])
      await expectAccess(get(customer, q), 400, 'invalid_file_id', [admin('customer')]);
    for (const missing of [[], {}, null])
      await expectAccess(get(), 404, 'file_not_found', [
        admin('customer'),
        specialRow(missing),
        lookup(missing),
      ]);
    await expectAccess(get(), 404, 'file_not_found', [
      admin('customer'),
      specialRow({}, 503),
      lookup({}, 503),
    ]);
  });
  test('owner checks on special requests and media exclude unrelated or unassigned customer records before signing', async () => {
    for (const user_id of ['other-account', null]) {
      await expectAccess(get(), 403, 'forbidden', [
        admin('customer'),
        specialRow([{ ...special, special_requests: { user_id } }]),
      ]);
      await expectAccess(get(), 403, 'forbidden', [
        admin('customer'),
        noSpecial(),
        lookup([{ ...clean, owner_user_id: user_id }]),
      ]);
    }
    await expectAccess(get(), 403, 'forbidden', [
      admin('customer'),
      specialRow([{ ...special, special_requests: null }]),
    ]);
  });
  test('quarantined, scanning, failed, expired and rejected files yield no URL for either owner or elevated staff', async () => {
    for (const role of ['customer', 'admin']) {
      for (const state of [
        'quarantined',
        'scanning',
        'failed',
        'scan_failed',
        'rejected',
        'infected',
        'expired',
        '',
        null,
      ]) {
        await expectAccess(get(role === 'customer' ? customer : staff), 423, 'file_not_cleared', [
          admin(role),
          specialRow([{ ...special, quarantine_status: state }]),
        ]);
        await expectAccess(get(role === 'customer' ? customer : staff), 423, 'file_not_cleared', [
          admin(role),
          noSpecial(),
          lookup([{ ...clean, scan_status: state }]),
        ]);
      }
    }
  });
  test('filtered ID lookup and trusted object path generate private five-minute URL only for clean files and eligible principals', async () => {
    for (const role of ['customer', 'admin', 'operations', 'super_admin', 'sales']) {
      const headers = role === 'customer' ? customer : staff;
      const owner = role === 'customer' ? 'fixture-staff' : 'another-account';
      const a = await expectAccess(get(headers), 200, expected, [
        admin(role),
        specialRow([{ ...special, special_requests: { user_id: owner } }]),
        signed(special),
      ]);
      const b = await expectAccess(get(headers, { assetId: id }), 200, expected, [
        admin(role),
        noSpecial(),
        lookup([{ ...clean, owner_user_id: owner }]),
        signed(clean),
      ]);
      for (const { calls, headers: responseHeaders } of [a, b]) {
        assert.equal(calls[0].init.headers.Authorization, headers.authorization);
        assert.equal(new URL(calls.at(-2).url).searchParams.get('id'), 'eq.' + id);
        assert.equal(calls.at(-1).init.headers.Authorization, 'Bearer ' + service);
        assert.equal(calls.at(-1).init.cache, 'no-store');
        assert.deepEqual(json(calls.at(-1)), { expiresIn: 300 });
        assert.match(responseHeaders['cache-control'], /private/);
      }
    }
  });
  test('refused, missing or malformed storage replies never expose the object', async () => {
    for (const result of [signed(clean, {}, 403), signed(clean, {}), signed(clean, 'invalid')])
      await expectAccess(get(), 503, { ok: false, error: 'file_unavailable' }, [
        admin('customer'),
        noSpecial(),
        lookup([clean]),
        result,
      ]);
    const unavailable = await expectAccess(get(), 503, undefined, [
      { ...admin(), error: 'connection failed' },
    ]);
    assert.equal(unavailable.body.ok, false);
  });
  const hash = sha('fixture-file');
  const legacy = {
    id: hash,
    name: file.name,
    mime: file.mime,
    sha256: sha(fileBuffer),
    base64: file.base64,
  };
  const legacyStorage = (data, status = 200) =>
    row(
      'https://fixture.private.blob.vercel-storage.com/store-artwork/' + hash + '.json?cache=0',
      data,
      status,
    );
  const fetchFile = (request, status, expected = { ok: false }, queue = []) =>
    execute(artwork, request, status, expected, queue);
  test('historical private artwork requires an exact service credential and never grants a user session direct access', async () => {
    await fetchFile(get(), 405);
    await fetchFile(req({ id: hash }, staff), 401);
    process.env.SHABABUNA_STORE_SECRET = 'short';
    await fetchFile(req({ id: hash }, { authorization: 'Bearer short' }), 401);
    enableCV();
    for (const headers of [
      {},
      staff,
      customer,
      { authorization: 'Bearer ' + 'x'.repeat(secret.length) },
      { authorization: 'wrong' },
    ])
      await fetchFile(req({ id: hash }, headers), 401);
  });
  test('historical private artwork rechecks object identity, content digest and storage availability', async () => {
    enableCV();
    const auth = { authorization: 'Bearer ' + secret };
    for (const body of [{}, null, { id: 'unrecognized' }]) await fetchFile(req(body, auth), 404);
    await fetchFile(req({ id: hash }, auth), 503);
    enableAnalytics();
    for (const response of [
      legacyStorage({}, 404),
      legacyStorage({ ...legacy, id: sha('other') }),
      legacyStorage({ ...legacy, sha256: sha('other') }),
    ])
      await fetchFile(req({ id: hash }, auth), 404, { ok: false }, [response]);
    await fetchFile(req({ id: hash }, auth), 503, { ok: false }, [legacyStorage({}, 503)]);
    const result = await fetchFile(req({ id: hash }, auth), 200, { ok: true, file: legacy }, [
      legacyStorage(legacy),
    ]);
    assert.equal(result.calls[0].init.cache, 'no-store');
    assert.equal(result.calls[0].init.headers.Authorization, 'Bearer fake_local_token_fixture');
  });
});
