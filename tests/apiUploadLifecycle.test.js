import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import upload from '../api/admin-media-upload.ts';
import custom, { customDesignAssetInternals } from '../api/custom-design-asset.ts';
import form from '../api/formspree-files.ts';
import { resolveFormspreeEndpoint } from '../api/_formspree-endpoint.ts';
import {
  useProviderFixtures,
  execute,
  staff,
  customer,
  logo,
  assetRow,
  adminBody,
  mediaWrite,
  admin,
  req,
  insert,
  lookup,
  fileBuffer,
  file,
  pdf,
  sha,
  row,
  post,
  rest,
  store,
  gateway,
  json,
  media,
  invalidOrigin,
  captcha,
  enableCV,
  service,
  idempotencyKey,
  guest,
} from './api-fixtures/provider.mjs';

describe('Upload, retention and quarantine', () => {
  useProviderFixtures();

  const run = (input, status, error, queue = [], headers = staff) =>
    execute(upload, req(input, headers), status, error, queue);
  const asset = (patch = {}) => insert((call) => [{ ...json(call), ...patch }]);
  const link = (status = 200) => post(rest + 'design_assets', {}, status);
  const unlink = (status = 200) =>
    row((url) => url.startsWith(media + '?id=eq.'), {}, status, 'DELETE');
  const drop = (status = 200) => row(store + 'media-quarantine', {}, status, 'DELETE');
  const cases = [
    [[{ ...file, name: 'x.svg' }], 'unsupported_file_type'],
    [[{ ...file, base64: '...' }], 'invalid_file_encoding'],
    [[{ ...file, base64: '' }], 'invalid_file_size'],
    [[{ ...file, name: 'x.png' }], 'file_signature_mismatch'],
    [[{ ...file, mime: 'image/png' }], 'file_mime_mismatch'],
    [
      [{ ...file, base64: Buffer.from('#!synthetic').toString('base64') }],
      'executable_file_rejected',
    ],
    [Array(6).fill(file), 'too_many_files'],
  ];
  test('admin uploads reject missing identity, incorrect role, missing MFA and invalid target data before storage', async () => {
    await execute(upload, { method: 'GET' }, 405, 'method_not_allowed');
    await run(adminBody, 401, 'unauthorized', [], {});
    await run(adminBody, 401, 'invalid_access_token', [], { authorization: 'Bearer invalid' });
    await run(adminBody, 403, 'staff_required', [admin('customer')]);
    await run(adminBody, 403, 'mfa_required', [admin()], customer);
    await run(undefined, 400, 'invalid_media_target', [admin()]);
    for (const patch of [
      { entityType: 'folder/name' },
      { entityId: 'folder/name' },
      { entityId: '' },
      { assetRole: 'unexpected' },
    ])
      await run({ ...adminBody, ...patch }, 400, 'invalid_media_target', [admin()]);
    await run({ ...adminBody, files: [] }, 400, 'file_required', [admin()]);
    for (const [files, reason] of cases) await run({ ...adminBody, files }, 400, reason, [admin()]);
  });
  test('private multi-file staging links exact assets in a single design write with actor, scan and content metadata', async () => {
    const {
      body,
      calls: [who, first, save1, second, save2, linkAssets],
    } = await run({ ...adminBody, files: [file, file] }, 200, undefined, [
      admin(),
      mediaWrite(),
      asset(),
      mediaWrite(),
      asset(),
      link(),
    ]);
    assert.equal(who.init.headers.Authorization, staff.authorization);
    const a = json(save1),
      b = json(save2);
    assert.notEqual(a.id, b.id);
    for (const [write, saved] of [
      [first, a],
      [second, b],
    ]) {
      assert.equal(write.init.redirect, 'error');
      assert.equal(write.init.headers['x-upsert'], 'false');
      assert.equal(saved.scan_status, 'quarantined');
      assert.equal(saved.visibility, 'private');
      assert.equal(saved.owner_user_id, 'fixture-staff');
      assert.equal(saved.sha256, sha(fileBuffer));
      assert.equal(saved.storage_path, 'design/' + adminBody.entityId + '/' + saved.id + '.webp');
      assert.equal(write.url, store + 'media-quarantine/' + saved.storage_path);
      assert.deepEqual(write.init.body, fileBuffer);
    }
    assert.deepEqual(
      json(linkAssets),
      [a, b].map((item) => ({
        design_id: adminBody.entityId,
        media_asset_id: item.id,
        asset_role: 'logo',
      })),
    );
    assert.deepEqual(body, { ok: true, assets: [a, b] });
    const other = await run(
      { ...adminBody, entityType: 'order', assetRole: undefined },
      200,
      undefined,
      [admin(), mediaWrite(200, 'order'), asset()],
    );
    assert.equal(other.body.assets[0].metadata.assetRole, 'proof');
  });
  test('missing or mismatched metadata and link failures compensate only acknowledged objects and conceal upstream details', async () => {
    const unavailable = { ok: false, error: 'media_upload_unavailable' };
    await run(adminBody, 503, unavailable, [admin(), mediaWrite(409)]);
    for (const response of [
      insert({}),
      insert([]),
      insert('private ' + service, 500),
      asset({ id: 'unrelated' }),
      asset({ storage_path: 'unexpected' }),
      asset({ owner_user_id: 'other' }),
      asset({ scan_status: 'clean' }),
    ]) {
      const {
        calls: [, , write, remove, storage],
      } = await run(adminBody, 503, unavailable, [
        admin(),
        mediaWrite(),
        response,
        unlink(),
        drop(),
      ]);
      assert.equal(remove.url, media + '?id=eq.' + json(write).id);
      assert.deepEqual(json(storage), { prefixes: [json(write).storage_path] });
    }
    await run({ ...adminBody, files: [file, file] }, 503, unavailable, [
      admin(),
      mediaWrite(),
      asset(),
      mediaWrite(500),
      unlink(),
      drop(),
    ]);
    await run(adminBody, 503, unavailable, [
      admin(),
      mediaWrite(),
      asset(),
      link(409),
      unlink(409),
      post(rest + 'security_events', {}),
    ]);
    const { calls } = await run({ ...adminBody, files: [file, file] }, 503, unavailable, [
      admin(),
      mediaWrite(),
      asset(),
      mediaWrite(),
      asset(),
      link(500),
      unlink(),
      unlink(),
      drop(),
      drop(),
    ]);
    assert.deepEqual(
      calls
        .slice(-2)
        .map((x) => json(x).prefixes[0])
        .sort(),
      [json(calls[2]).storage_path, json(calls[4]).storage_path].sort(),
    );
    await run(adminBody, 503, unavailable, [{ ...admin(), error: 'private ' + service }]);
  });
  const send = (input, status, error, queue = [], headers = customer) =>
    execute(custom, req(input, headers), status, error, queue);
  const path = (owner) =>
    'custom-design/' +
    sha(JSON.stringify([owner, idempotencyKey])) +
    '/' +
    sha(fileBuffer) +
    '.webp';
  const logoObject = (owner, status) => post(store + 'media-quarantine/' + path(owner), {}, status);
  const member = 'fixture-staff';
  const valid = { ...assetRow, storage_path: path(member), visibility: 'private' };
  const visible = (status) => ({
    ok: true,
    asset: { id: guest, original_name: file.name, scan_status: status },
  });
  test('legacy design upload rejects invalid request keys, CAPTCHA failures, malformed files and invalid accounts', async () => {
    await execute(custom, { method: 'GET' }, 405, 'method_not_allowed');
    await send(logo, 403, 'origin_not_allowed', [], invalidOrigin);
    await send(undefined, 400, 'invalid_idempotency_key');
    await send({ ...logo, idempotencyKey: idempotencyKey + 'x' }, 400, 'invalid_idempotency_key');
    await send({ ...logo, turnstileToken: 'failed' }, 400, 'captcha_failed');
    for (const files of [[], [file, file]])
      await send({ ...logo, files }, 400, 'one_logo_required');
    await send({ ...logo, files: [pdf] }, 400, 'logo_must_be_image');
    for (const [files, reason] of cases) await send({ ...logo, files }, 400, reason);
    await send(logo, 401, 'unauthorized', [admin('customer', 401)]);
  });
  test('scanner availability gates in simulated production reject unconfigured service; synthetic tests may use test scanner', async () => {
    process.env.MALWARE_SCAN_TEST_MODE = 'true';
    assert.equal(customDesignAssetInternals.malwareScannerConfigured(), true);
    process.env.NODE_ENV = 'production';
    await send(logo, 503, 'secure_file_scanning_unavailable');
    process.env.MALWARE_SCAN_API_URL = gateway + '/scan';
    await send(logo, 503, 'secure_file_scanning_unavailable');
    process.env.MALWARE_SCAN_API_KEY = 'synthetic-scanner-key';
    assert.equal(customDesignAssetInternals.malwareScannerConfigured(), true);
    await send(logo, 201, visible('quarantined'), [
      admin('customer'),
      logoObject(member),
      insert([valid]),
    ]);
  });
  test('new or repeated artwork cannot change its account, private path, file hash or scan eligibility', async () => {
    const result = await send(
      logo,
      201,
      visible('quarantined'),
      [admin('customer'), logoObject(member), insert([valid])],
      { authorization: [customer.authorization], 'x-forwarded-for': ['127.0.0.1'] },
    );
    assert.equal(result.calls[1].init.redirect, 'error');
    assert.equal(result.calls[1].init.headers['x-upsert'], 'false');
    assert.equal(json(result.calls[2]).owner_user_id, member);
    assert.equal(json(result.calls[2]).visibility, 'private');
    await send(
      logo,
      201,
      visible('quarantined'),
      [logoObject(null), insert([{ ...valid, storage_path: path(null), owner_user_id: null }])],
      {},
    );
    assert.notEqual(path(null), path(member));
    for (const scan_status of ['scanning', 'clean']) {
      const { calls } = await send(logo, 201, visible(scan_status), [
        admin('customer'),
        logoObject(member, 409),
        insert([]),
        lookup([{ ...valid, scan_status }]),
      ]);
      assert.equal(new URL(calls[3].url).searchParams.get('storage_path'), 'eq.' + path(member));
    }
    for (const patch of [
      { id: null },
      { id: '' },
      { owner_user_id: 'other' },
      { entity_type: 'other' },
      { entity_id: 'other' },
      { storage_path: 'other' },
      { sha256: sha('other') },
      { bucket: 'other' },
      { visibility: 'public' },
      { original_name: 42 },
      { scan_status: null },
      { scan_status: 'infected' },
      { scan_status: 'expired' },
    ]) {
      await send(logo, 503, 'custom_logo_upload_unavailable', [
        admin(),
        logoObject(member, 409),
        insert([]),
        lookup([{ ...valid, ...patch }]),
      ]);
    }
    for (const row of [{}, [], [[]], [null]])
      await send(logo, 503, 'custom_logo_upload_unavailable', [
        admin(),
        logoObject(member, 409),
        insert({}),
        lookup(row),
      ]);
    await send(logo, 503, 'custom_logo_upload_unavailable', [admin(), logoObject(member, 500)]);
    await send(logo, 503, 'custom_logo_upload_unavailable', [
      admin(),
      { ...logoObject(member), error: 'offline' },
    ]);
  });
  const notify = (body, status, error, queue = [], headers = {}) =>
    execute(form, req(body, headers), status, error, queue);
  const forward = (status = 200) => post(resolveFormspreeEndpoint(), 'private ' + service, status);
  const scanner = (data) => post(gateway + '/scan', data);
  test('form submission rejects malformed content and private workflow attachments without scanner or notification calls', async () => {
    await execute(form, { method: 'DELETE' }, 405, 'method_not_allowed');
    await notify(logo, 403, 'origin_not_allowed', [], invalidOrigin);
    await notify(undefined, 400, 'captcha_failed');
    for (const [files, reason] of cases) await notify({ ...logo, files }, 400, reason);
    await notify(logo, 503, 'secure_file_scanning_unavailable');
    enableCV();
    await notify(logo, 409, 'use_private_upload');
  });
  test('only clean files reach the mocked form endpoint; scanner failure, ambiguous verdict or a second infected item blocks all forwarding', async () => {
    process.env.MALWARE_SCAN_API_URL = gateway + '/scan';
    process.env.MALWARE_SCAN_API_KEY = 'mock-scanner';
    const two = {
      ...logo,
      files: [file, pdf],
      payload: { 'Customer name': 'Local', team: { size: 12 }, '': 'ignored' },
    };
    for (const result of [{}, { verdict: ['clean'] }, { clean: true, infected: true }])
      await notify(logo, 503, 'secure_file_scanning_unavailable', [scanner(result)]);
    await notify(two, 400, 'invalid_attachment', [
      scanner({ clean: true }),
      scanner({ infected: true }),
    ]);
    const { calls } = await notify(
      two,
      200,
      { ok: true, provider: 'formspree', filesReceived: 2 },
      [scanner({ clean: true }), scanner({ clean: true }), forward()],
      { 'x-forwarded-for': ['127.0.0.1'] },
    );
    const payload = calls[2].init.body;
    assert.equal(payload.get('Customer_name'), 'Local');
    assert.equal(payload.get('team'), '{"size":12}');
    assert.equal(payload.get('attachment').name, file.name);
    assert.equal(payload.get('attachment_2').name, pdf.name);
    for (const request of calls) assert.equal(request.init.redirect, 'error');
    const empty = { turnstileToken: captcha };
    await notify(empty, 502, { ok: false, error: 'formspree_rejected', status: 429 }, [
      forward(429),
    ]);
    await notify(empty, 502, 'formspree_delivery_failed', [
      { ...forward(), error: 'private ' + service },
    ]);
  });
});
