import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { saveArtwork } from '../api/_store-artwork.ts';
import { discardUnlinked } from '../api/_quarantine.ts';
import privateFile from '../api/private-file.ts';
import specialRequest from '../api/special-request.ts';
import {
  guestContext,
  invoke,
  isolate,
  isolatedDb,
  isolatedStore,
  requestId,
} from './isolated-api.mjs';

const csv = { name: 'team.csv', base64: Buffer.from('size,count\nM,4\n').toString('base64') };
const headers = { authorization: ['Bearer sample'] };
const body = {
  idempotencyKey: requestId,
  productUrl: 'https://product.invalid/a',
  customerName: 'Unit Club',
  email: 'sample@club.invalid',
  country: 'ly',
  desiredQuantity: 4,
  description: 'Team shorts for club',
  preferredContactMethod: 'email',
  consent: true,
  files: [csv],
};

test('invalid names, MIME mismatches and missing bytes cannot enter artwork quarantine', async (t) => {
  const calls = isolate(t, isolatedStore);
  const vector = { name: 'badge.svg', base64: Buffer.from('<svg></svg>').toString('base64') };
  for (const file of [
    null,
    { name: 'badge.svg' },
    { ...vector, name: 'badge..svg' },
    { ...vector, mime: 'image/jpeg' },
    { ...vector, base64: vector.base64 + ' ' },
    { ...vector, originalName: 'folder/name' },
    { ...vector, base64: Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64') },
  ])
    await assert.rejects(saveArtwork([csv, file], requestId), /invalid_artwork/);
  assert.equal(calls.length, 0);
});

test('artwork dimensions are checked even for small valid PNGs', async (t) => {
  isolate(t, isolatedStore);
  const bytes = await sharp({ create: { width: 12001, height: 1, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  await assert.rejects(
    saveArtwork([{ name: 'wide.png', base64: bytes.toString('base64') }], requestId),
    /invalid_artwork/,
  );
});

// Fill the private request up to its documented byte budget. The bounded WebP
// must fit first. A source copy is optional and must not overflow the budget.
function fullRequest(png) {
  const padding = 2_900_000 - png.length;
  return [
    { name: 'logo.png', base64: png.toString('base64') },
    { name: 'front.csv', base64: Buffer.alloc(1_500_000, 65).toString('base64') },
    { name: 'back.csv', base64: Buffer.alloc(padding - 1_500_000, 66).toString('base64') },
  ];
}
test('a full request drops optional originals while keeping a decodable private image', async (t) => {
  isolate(t, isolatedStore);
  const png = await sharp({ create: { width: 384, height: 384, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  const files = await saveArtwork(fullRequest(png), requestId);
  assert.equal(files.length, 3);
  const [image] = files;
  assert.equal(image.state, 'RASTERIZED');
  assert.equal(image.name, 'logo.webp');
  assert.ok(!('source' in image || 'sourceSha256' in image));
  assert.equal((await sharp(Buffer.from(image.base64, 'base64')).metadata()).format, 'webp');
  assert.ok(
    files.reduce((total, file) => total + Buffer.byteLength(file.base64, 'base64'), 0) <= 2_900_000,
  );
});

test('a full request is refused if even reduced quality would exceed the attachment limit', async (t) => {
  isolate(t, isolatedStore);
  // This two-colour fabric pattern compresses tightly as an indexed PNG.
  const width = 256;
  const pattern = Buffer.from(
    Array.from({ length: width * width }, (_, i) =>
      Math.floor(((i % width) + Math.floor(i / width)) / 4) % 2 ? 0 : 255,
    ),
  );
  const png = await sharp(pattern, { raw: { width, height: width, channels: 1 } })
    .png({ palette: true, colours: 2 })
    .toBuffer();
  await assert.rejects(saveArtwork(fullRequest(png), requestId), /invalid_artwork/);
});

test('a scanner without a configured key leaves attached documents private and quarantined', async (t) => {
  const calls = isolate(
    t,
    { ...isolatedDb, ...isolatedStore, MALWARE_SCAN_API_URL: 'https://scanner.invalid/scan' },
    ({ path, init }) => {
      if (path === '/api/v1/public/store/shababuna/inquiry')
        return Response.json({
          version: 1,
          publicId: 'SH-INQ-' + JSON.parse(init.body).key,
          createdAt: '2026-01-02T03:04:05Z',
        });
    },
  );
  const response = await invoke(specialRequest, { body });
  assert.equal(response.code, 201);
  assert.equal(response.data.notification, 'queued');
  assert.equal(response.data.filesReceived, 1);
  const row = JSON.parse(calls.find((c) => c.host === 'center.invalid').init.body);
  assert.equal(row.inquiryType, 'special_request');
  assert.equal(row.details.desiredQuantity, '4');
  assert.equal(row.details.consent, 'true');
  assert.equal(row.privateFiles[0].state, 'QUARANTINED');
  assert.equal(row.privateFiles[0].base64, csv.base64);
  assert.equal(response.data.request.id, 'SH-INQ-' + row.key);
  assert.ok(!JSON.stringify(response.data).includes(csv.base64));
  assert.ok(!calls.some((c) => c.host === 'scanner.invalid'));
});

test('a non-object file is rejected before any special-request operation', async (t) => {
  const calls = isolate(t, { ...isolatedStore, ...isolatedDb });
  const response = await invoke(specialRequest, { body: { ...body, files: [null] } });
  assert.equal(response.code, 400);
  assert.equal(response.data.error, 'unsupported_file_type');
  assert.ok(calls.every((c) => c.path.endsWith('consume_edge_rate_limit')));
});

test('a legacy special request may recover by email, without forwarding an unscanned attachment', async (t) => {
  let online = false;
  const calls = isolate(t, isolatedDb, ({ host, path }) => {
    if (path === '/auth/v1/user') return Response.json({ id: 'member' });
    if (path === '/rest/v1/rpc/create_special_request_api')
      return Response.json([{ id: 'sample', request_number: 'REQ-1', status: 'received' }]);
    if (path.startsWith('/storage/v1/object/special-request-quarantine/')) {
      if (!online) throw new TypeError('storage unavailable');
      return Response.json({ ok: true });
    }
    if (path === '/rest/v1/special_request_files') return Response.json([{ id: 'row' }]);
    if (host === 'formspree.io') return Response.json({ ok: true });
  });
  const failure = await invoke(specialRequest, { body, headers });
  assert.equal(failure.code, 202);
  assert.equal(failure.data.request.persisted, false);
  assert.equal(failure.data.request.attachmentStatus, 'not_stored');
  assert.equal(failure.data.filesReceived, 0);
  online = true;
  const success = await invoke(specialRequest, { body, headers });
  assert.equal(success.code, 201);
  assert.equal(success.data.request.persisted, true);
  assert.equal(success.data.filesReceived, 1);
  assert.equal(success.data.notification, 'delivered');
  const creates = calls
    .filter((c) => c.path.endsWith('/create_special_request_api'))
    .map((c) => JSON.parse(c.init.body));
  assert.ok(
    creates.every((row) => row.p_user_id === 'member' && row.p_idempotency_key === requestId),
  );
  const [metadata] = calls.filter((c) => c.path === '/rest/v1/special_request_files');
  assert.equal(JSON.parse(metadata.init.body).quarantine_status, 'quarantined');
  const messages = calls
    .filter((c) => c.host === 'formspree.io')
    .map((c) => new URLSearchParams(c.init.body));
  assert.equal(messages.length, 2);
  assert.equal(messages[0].get('attachment_status'), 'not_stored_backend_unavailable');
  assert.equal(messages[1].get('files_received'), '1');
  for (const msg of messages)
    assert.ok(![...msg.values()].some((value) => value.includes(csv.base64)));
});

test('an unavailable special request service reports failure without disclosing provider details', async (t) => {
  isolate(t, { ...isolatedStore, ...isolatedDb }, ({ host }) => {
    if (host === 'center.invalid') return Promise.reject('private provider response');
  });
  const result = await invoke(specialRequest, { body });
  assert.equal(result.code, 503);
  assert.deepEqual(result.data, { ok: false, error: 'special_request_unavailable' });
});

test('an ambiguous metadata delete preserves private bytes even if the alert also fails', async (t) => {
  const calls = isolate(t, isolatedDb, ({ path }) => {
    if (path === '/rest/v1/media_assets') return new Response('linked', { status: 409 });
    if (path === '/rest/v1/security_events') return new Response('down', { status: 503 });
  });
  await discardUnlinked({ id: requestId, bucket: 'restricted', path: 'personal-name.pdf' });
  assert.deepEqual(
    calls.map((c) => c.method),
    ['DELETE', 'POST'],
  );
  assert.equal(calls[0].url.searchParams.get('id'), 'eq.' + requestId);
  const alert = JSON.parse(calls[1].init.body);
  assert.deepEqual(alert.context, { assetId: requestId });
  assert.equal(alert.event_type, 'quarantine_cleanup_pending');
  assert.doesNotMatch(calls[1].init.body, /restricted|personal-name/);
});

test('failed and malformed private-file lookups never mint a temporary download link', async (t) => {
  let mode;
  const calls = isolate(t, isolatedDb, ({ path }) => {
    if (path === '/auth/v1/user') return Response.json({ id: 'member' });
    if (path === '/rest/v1/special_request_files' || path === '/rest/v1/media_assets') {
      if (mode === 'outage') return new Response('service unavailable', { status: 503 });
      if (mode === 'export' && path === '/rest/v1/media_assets')
        return Response.json([
          {
            owner_user_id: 'member',
            entity_type: 'privacy_export',
            entity_id: guestContext,
            scan_status: 'clean',
          },
        ]);
      return Response.json({ unexpected: true });
    }
    if (path === '/rest/v1/privacy_export_requests') return Response.json({ status: 'ready' });
  });
  const read = (query) => invoke(privateFile, { method: 'GET', headers, query });
  assert.equal((await read({})).code, 400);
  for (mode of ['outage', 'malformed']) {
    const response = await read({ assetId: requestId });
    assert.equal(response.code, 404);
    assert.deepEqual(response.data, { ok: false, error: 'file_not_found' });
  }
  mode = 'export';
  const expired = await read({ id: requestId });
  assert.equal(expired.code, 410);
  assert.deepEqual(expired.data, { ok: false, error: 'export_unavailable' });
  const filters = calls.find((c) => c.path === '/rest/v1/privacy_export_requests').url.searchParams;
  assert.equal(filters.get('user_id'), 'eq.member');
  assert.equal(filters.get('id'), 'eq.' + guestContext);
  assert.equal(filters.get('export_asset_id'), 'eq.' + requestId);
  assert.ok(!calls.some((c) => c.path.startsWith('/storage/')));
});
