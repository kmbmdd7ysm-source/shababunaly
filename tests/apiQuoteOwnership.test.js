import assert from 'node:assert/strict';
import test from 'node:test';
import quote from '../api/public-quote-request.ts';
import form from '../api/formspree.ts';
import { createSessionToken } from '../api/_customer-session.ts';
import {
  guestContext,
  invoke,
  isolate,
  isolatedDb,
  isolatedStore,
  requestId,
} from './isolated-api.mjs';

const inbox = '/api/v1/public/store/shababuna/inquiry';
const member = { id: 'sample-member', email: 'member@example.invalid' };
const headers = { authorization: ['Bearer sample'] };
const cfg = { ...isolatedDb, ...isolatedStore };
const payload = {
  formType: 'custom_design_quote',
  customerName: 'Sample Member',
  customerEmail: 'MEMBER@example.invalid',
  country: 'ly',
  phone: '+000',
  organization: 'Unit Club',
  productGroup: 'Team shirt',
  quantity: '20',
  language: 'ar',
};
const submission = (extra = {}) => ({
  idempotencyKey: requestId,
  payload: { ...payload, ...extra },
});
const logo = { id: guestContext, owner_user_id: member.id, scan_status: 'clean' };
const artwork = {
  name: 'badge.svg',
  mime: 'image/svg+xml',
  base64: Buffer.from('<svg></svg>').toString('base64'),
};
const createdAt = '2026-01-02T03:04:05Z';
function saved({ path, init }) {
  if (path === inbox)
    return Response.json({
      version: 1,
      publicId: 'SH-INQ-' + JSON.parse(init.body).key,
      createdAt,
    });
}

test('a member can request a quote with their saved design and matching artwork, once per key', async (t) => {
  const calls = isolate(t, cfg, (call) => {
    if (call.path === '/auth/v1/user') return Response.json(member);
    if (call.path === '/rest/v1/custom_designs') return Response.json([{ id: requestId }]);
    if (call.path === '/rest/v1/media_assets') return Response.json([logo]);
    return saved(call);
  });
  const design = { primary: 'navy', trim: 'white' };
  const roster = [{ size: 'L', number: 7 }];
  const body = {
    ...submission({
      designId: requestId,
      logoAssetId: guestContext,
      design,
      roster,
      requirements: 'A'.repeat(5000) + 'Reserve',
    }),
    artwork: [artwork],
  };
  const first = await invoke(quote, { body, headers });
  const replay = await invoke(quote, { body, headers });
  assert.equal(first.code, 201);
  assert.equal(first.data.quarantined, 1);
  assert.equal(first.data.artworkSaved, true);
  assert.equal(first.data.persisted, true);
  assert.equal(first.data.provider, 'center_vision');
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.deepEqual(replay.data, first.data);
  const designQuery = calls.find((c) => c.path === '/rest/v1/custom_designs').url.searchParams;
  assert.equal(designQuery.get('id'), 'eq.' + requestId);
  assert.equal(designQuery.get('user_id'), 'eq.' + member.id);
  const logoQuery = calls.find((c) => c.path === '/rest/v1/media_assets').url.searchParams;
  assert.equal(logoQuery.get('entity_id'), 'eq.' + requestId);
  assert.equal(logoQuery.get('entity_type'), 'eq.custom_design_logo');
  assert.equal(logoQuery.get('id'), 'eq.' + guestContext);
  const messages = calls.filter((c) => c.path === inbox).map((c) => JSON.parse(c.init.body));
  const [row] = messages;
  assert.deepEqual(messages, [row, row]);
  assert.equal(row.locale, 'ar');
  assert.equal(row.email, member.email);
  assert.equal(row.message.length, 5000);
  assert.equal(row.details.notes, 'Reserve');
  assert.equal(row.details.country, 'LY');
  assert.equal(row.details.designId, requestId);
  assert.equal(row.details.artworkReference, guestContext);
  assert.deepEqual(JSON.parse(row.details.design), design);
  assert.deepEqual(JSON.parse(row.details.roster), roster);
  assert.equal(row.privateFiles[0].state, 'QUARANTINED');
  assert.deepEqual(first.data.quote, {
    id: 'SH-INQ-' + row.key,
    quote_number: 'SH-INQ-' + row.key,
    status: 'received',
  });
  assert.doesNotMatch(JSON.stringify(first.data), /base64|owner_user_id|privateFiles|roster/);
});

test('a saved design needs a matching owner lookup before a quote can be forwarded', async (t) => {
  let rows;
  const calls = isolate(t, cfg, ({ path }) => {
    if (path === '/auth/v1/user') return Response.json(member);
    if (path === '/rest/v1/custom_designs') return Response.json(rows);
  });
  for (const [id, auth, reply] of [
    ['invalid', headers],
    [requestId, {}],
    [requestId, headers, null],
    [requestId, headers, []],
    ['design-' + requestId, { authorization: 'Bearer sample' }, [{ id: guestContext }]],
  ]) {
    rows = reply;
    const response = await invoke(quote, { body: submission({ designId: id }), headers: auth });
    assert.equal(response.code, 403);
    assert.deepEqual(response.data, { ok: false, error: 'invalid_design_owner' });
  }
  assert.equal(calls.filter((c) => c.path === '/rest/v1/custom_designs').length, 3);
  assert.ok(!calls.some((c) => c.path === inbox));
});

test('a native design must belong to the current session and be stored under its private path', async (t) => {
  const designId = 'native-' + requestId;
  let rows = null;
  const calls = isolate(
    t,
    {
      ...cfg,
      BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_unit_sample',
      SHABABUNA_AUTH_SECRET: 'sample-session'.repeat(3),
    },
    (call) => {
      if (call.path === '/users/sample-member/designs.json') return Response.json(rows);
      return saved(call);
    },
  );
  const cookie = ['lang=ar', 'shababuna_customer_session=' + createSessionToken(member)];
  const body = submission({ designId });
  for (const reply of [
    null,
    [{ id: designId, user_id: 'other' }],
    [{ id: 'native-' + guestContext, user_id: member.id }],
  ]) {
    rows = reply;
    assert.equal((await invoke(quote, { body, headers: { cookie } })).code, 403);
  }
  rows = [{ id: designId, user_id: member.id }];
  assert.equal((await invoke(quote, { body, headers: { cookie } })).code, 201);
  const writes = calls.filter((c) => c.path === inbox);
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].init.body).details.designId, designId);
});

test('a guest can attach a pending logo for the same request, without claiming a private asset', async (t) => {
  let row = logo;
  const calls = isolate(t, cfg, (call) => {
    if (call.path === '/rest/v1/media_assets') return Response.json([row]);
    return saved(call);
  });
  const body = submission({ logoAssetId: guestContext });
  const refused = await invoke(quote, { body });
  assert.equal(refused.code, 503);
  assert.deepEqual(refused.data, { ok: false, error: 'quote_request_unavailable' });
  row = { ...logo, owner_user_id: null, scan_status: 'scanning' };
  const accepted = await invoke(quote, { body });
  assert.equal(accepted.code, 201);
  assert.equal(accepted.data.quarantined, 0);
  assert.equal(accepted.data.artworkSaved, false);
  const writes = calls.filter((c) => c.path === inbox);
  assert.equal(writes.length, 1);
  const inquiry = JSON.parse(writes[0].init.body);
  assert.equal(inquiry.details.artworkReference, guestContext);
  assert.ok(!('designId' in inquiry.details));
  assert.ok(!('privateFiles' in inquiry));
});

test('unreadable quote fields never forward a partial request or expose conversion errors', async (t) => {
  const calls = isolate(t, cfg, saved);
  // The quantity must be a scalar. Object fields from another client can
  // survive the JSON round trip without supporting numeric conversion.
  const body = submission({ quantity: { value: 20, toString: '20' } });
  const failed = await invoke(quote, { body });
  assert.equal(failed.code, 503);
  assert.deepEqual(failed.data, { ok: false, error: 'quote_request_unavailable' });
  assert.deepEqual(
    calls.map((call) => call.path),
    ['/rest/v1/rpc/consume_edge_rate_limit'],
  );

  const retry = await invoke(quote, { body: submission() });
  assert.equal(retry.code, 201);
  const forwarded = calls.filter((call) => call.path === inbox);
  assert.equal(forwarded.length, 1);
  assert.equal(JSON.parse(forwarded[0].init.body).details.desiredQuantity, payload.quantity);
});

test('malformed attachments, conflicts and failed acknowledgements never become successful quotes', async (t) => {
  const replies = [
    () => new Response('duplicate', { status: 409 }),
    () => Response.json({ version: 1, publicId: 'unrelated', createdAt }),
    (call) => Response.json({ version: 1, publicId: 'SH-INQ-' + JSON.parse(call.init.body).key }),
    () => Promise.reject('disconnected'),
  ];
  const calls = isolate(t, cfg, (call) =>
    call.path === inbox ? replies.shift()(call) : undefined,
  );
  const bad = await invoke(quote, {
    body: { ...submission(), artwork: [{ ...artwork, mime: 'image/png' }] },
  });
  assert.equal(bad.code, 400);
  assert.equal(bad.data.error, 'invalid_artwork');
  for (const code of [409, 503, 503, 503]) {
    const response = await invoke(quote, { body: submission() });
    assert.equal(response.code, code);
    assert.deepEqual(response.data, {
      ok: false,
      error: code === 409 ? 'quote_conflict' : 'quote_request_unavailable',
    });
  }
  assert.equal(calls.filter((c) => c.path === inbox).length, 4);
  assert.ok(!calls.some((c) => c.host === 'formspree.io'));
});

test('legacy quote storage never relinks missing, blocked or unowned logos', async (t) => {
  let assets;
  const calls = isolate(t, isolatedDb, ({ path, method }) => {
    if (path === '/auth/v1/user') return Response.json(member);
    if (path === '/rest/v1/quote_requests' && method === 'GET') return Response.json([]);
    if (path === '/rest/v1/media_assets' && method === 'GET') return Response.json(assets);
  });
  const body = submission({ logoAssetId: guestContext });
  for (const [reply, auth, error] of [
    [null, {}, 'invalid_logo_asset'],
    [[], {}, 'invalid_logo_asset'],
    [[logo], {}, 'invalid_logo_asset_owner'],
    [[{ ...logo, owner_user_id: 'other' }], headers, 'invalid_logo_asset_owner'],
    [[{ ...logo, scan_status: 'infected' }], headers, 'logo_asset_blocked'],
    [[{ ...logo, scan_status: null }], headers, 'logo_asset_blocked'],
  ]) {
    assets = reply;
    const denied = await invoke(quote, { body, headers: auth });
    assert.equal(denied.code, 400);
    assert.deepEqual(denied.data, { ok: false, error });
  }
  assert.ok(calls.every((c) => c.method === 'GET' || c.path.endsWith('consume_edge_rate_limit')));
});

test('legacy storage links a verified logo only after creation and delivers an internal receipt', async (t) => {
  const created = { id: 'quote-unit', quote_number: 'QT-unit', status: 'under_review' };
  const calls = isolate(t, isolatedDb, ({ path, method, host }) => {
    if (path === '/auth/v1/user') return Response.json(member);
    if (path === '/rest/v1/quote_requests') return Response.json(method === 'GET' ? [] : [created]);
    if (path === '/rest/v1/media_assets')
      return method === 'GET' ? Response.json([logo]) : new Response(null, { status: 204 });
    if (host === 'formspree.io') return Response.json({ ok: true });
  });
  const response = await invoke(quote, {
    body: submission({ logoAssetId: guestContext }),
    headers,
  });
  assert.equal(response.code, 201);
  assert.deepEqual(response.data, {
    ok: true,
    duplicate: false,
    persisted: true,
    quote: created,
    notification: 'delivered',
  });
  const writes = calls.filter(
    (c) => c.method !== 'GET' && !c.path.endsWith('consume_edge_rate_limit'),
  );
  assert.deepEqual(
    writes.map((c) => c.method),
    ['POST', 'PATCH', 'POST'],
  );
  const insert = JSON.parse(writes[0].init.body);
  assert.equal(insert.user_id, member.id);
  assert.equal(insert.idempotency_key, requestId);
  assert.equal(writes[1].url.searchParams.get('id'), 'eq.' + guestContext);
  const link = JSON.parse(writes[1].init.body);
  assert.equal(link.entity_type, 'quote_logo');
  assert.equal(link.entity_id, created.id);
  const receipt = new URLSearchParams(writes[2].init.body);
  assert.equal(receipt.get('quote_id'), created.id);
  assert.equal(receipt.get('_replyto'), member.email);
});

test('the inbox receives only supported contact fields and retains its reference when retrying', async (t) => {
  const calls = isolate(t, cfg, saved);
  const body = {
    reference_id: 'UNIT-100',
    turnstileToken: 'private-challenge',
    locale: 'ar-LY',
    subject: 'Team',
  };
  const response = await invoke(form, { body });
  assert.equal(response.code, 201);
  const retry = await invoke(form, { body: { ...body, subject: 'Team enquiry' } });
  assert.deepEqual(response.data, retry.data);
  assert.equal(response.data.request.createdAt, createdAt);
  const msg = JSON.parse(calls.find((c) => c.path === inbox).init.body);
  assert.equal(msg.fullName, 'Website visitor');
  assert.equal(msg.inquiryType, 'website');
  assert.equal(msg.locale, 'ar');
  assert.equal(msg.message, 'Team');
  assert.equal(msg.details.reference, 'UNIT-100');
  assert.doesNotMatch(JSON.stringify(msg), /private-challenge|turnstile|email/);
  assert.equal(response.data.request.id, 'SH-INQ-' + msg.key);
});

test('contact forms cannot acknowledge a mismatched inbox response or fall back to external mail', async (t) => {
  const calls = isolate(t, cfg, ({ path }) =>
    path === inbox ? Response.json({ version: 1, publicId: 'other', createdAt }) : undefined,
  );
  const response = await invoke(form, { body: { reference: 'UNIT-200' } });
  assert.equal(response.code, 503);
  assert.deepEqual(response.data, { ok: false, error: 'inquiry_unavailable' });
  const msg = JSON.parse(calls.find((c) => c.path === inbox).init.body);
  assert.equal(msg.message, 'Website inquiry');
  assert.equal(msg.details.reference, 'UNIT-200');
});

test('the legacy contact channel distinguishes accepted mail from delayed inbox synchronization', async (t) => {
  const states = [503, 204];
  const calls = isolate(
    t,
    { ...isolatedDb, CENTER_VISION_API_BASE_URL: cfg.CENTER_VISION_API_BASE_URL },
    ({ host, path }) => {
      if (host === 'formspree.io') return Response.json({ ok: true });
      if (path === '/api/v1/public/inquiries')
        return new Response(null, { status: states.shift() });
    },
  );
  const body = {
    reference: 'UNIT-300',
    message: 'Team',
    locale: 'ar',
    countryCode: 'LY',
    turnstileToken: 'private-challenge',
  };
  for (const status of ['pending', 'synced']) {
    const response = await invoke(form, { body });
    assert.equal(response.code, 200);
    assert.deepEqual(response.data, { ok: true, provider: 'formspree', centerVision: status });
  }
  const sync = calls.filter((c) => c.host === 'center.invalid');
  assert.equal(sync.length, 2);
  const msg = JSON.parse(sync[0].init.body);
  assert.equal(msg.metadata.referenceId, body.reference);
  assert.equal(msg.metadata.country, 'LY');
  assert.ok(!calls.some((c) => String(c.init.body).includes('private-challenge')));
});
