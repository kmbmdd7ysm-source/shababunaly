import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useIsolatedEnvironment } from './api-fixtures/environment.mjs';
import { randomUUID } from 'node:crypto';
import * as analytics from '../api/_business-events.ts';
import { createGuestOrderToken } from '../api/_guest-order-token.ts';
import * as client from '../src/services/privacy.ts';
import * as db from '../src/services/supabase.ts';
import privacyWorkerHandler from '../api/privacy-worker.ts';
import retentionWorkerHandler from '../api/retention-worker.ts';
import privateFileHandler from '../api/private-file.ts';
import commerceEventHandler from '../api/commerce-event.ts';
import centerVisionOrderExportHandler from '../api/center-vision-order-export.ts';
const handlers = {
  'privacy-worker': privacyWorkerHandler,
  'retention-worker': retentionWorkerHandler,
  'private-file': privateFileHandler,
  'commerce-event': commerceEventHandler,
  'center-vision-order-export': centerVisionOrderExportHandler,
};

describe('Privacy exports, retention and analytics', () => {
  useIsolatedEnvironment();
  const cron = randomUUID(),
    key = randomUUID(),
    blobKey = 'sandbox_customer_blob_fixture',
    token = randomUUID(),
    publicKey = randomUUID(),
    guestSecret = randomUUID();
  const site = 'https://storefront.invalid',
    base = 'https://database.invalid',
    clientBase = 'http://127.0.0.1:54321';
  const customer = {
    id: randomUUID(),
    email: 'customer@example.invalid',
    app_metadata: { role: 'customer' },
  };
  const request = { id: randomUUID(), user_id: customer.id, status: 'requested' };
  const asset = {
    id: randomUUID(),
    owner_user_id: customer.id,
    bucket: 'privacy-exports',
    entity_type: 'privacy_export',
    entity_id: request.id,
    scan_status: 'clean',
    visibility: 'private',
    storage_path: customer.id + '/' + request.id + '.json',
    original_name: 'my-data.json',
    mime_type: 'application/json',
  };
  const authorized = { authorization: 'Bearer ' + cron };
  const signedIn = { authorization: 'Bearer ' + token };
  const calls = [],
    issues = [],
    localCalls = [],
    opens = [];
  let route,
    authUser,
    durableAllowed,
    run = 0;
  const json = (value, status = 200) => Response.json(value, { status });
  const status = (code) => new Response(null, { status: code });
  const requests = (table, method) =>
    calls.filter((c) => c.table === table && (!method || method === c.method));
  const patches = () => requests('privacy_export_requests', 'PATCH').map((c) => c.body);
  const day = 86_400_000;
  function configure(enabled) {
    db.__resetSupabaseForTests();
    db.__setSupabaseBuildEnvForTests(
      enabled
        ? {
            VITE_ALLOW_LOCAL_SUPABASE: 'true',
            VITE_SUPABASE_URL: clientBase,
            VITE_SUPABASE_ANON_KEY: publicKey,
          }
        : {},
    );
  }
  beforeEach(() => {
    globalThis.fetch = fetchFixture;

    run++;
    for (const a of [calls, issues, localCalls, opens]) a.length = 0;
    for (const key of [
      'TELEMETRY_RETENTION_DAYS',
      'SECURITY_EVENT_RETENTION_DAYS',
      'PRIVACY_EXPORT_BUCKET',
      'SHABABUNA_AUTH_SECRET',
      'ANALYTICS_HASH_SALT',
    ])
      delete process.env[key];
    Object.assign(process.env, {
      CRON_SECRET: cron,
      SUPABASE_URL: base,
      SUPABASE_SERVICE_ROLE_KEY: key,
      GUEST_ORDER_ACCESS_SECRET: guestSecret,
      BLOB_READ_WRITE_TOKEN: blobKey,
      NODE_ENV: 'test',
    });
    route = null;
    authUser = structuredClone(customer);
    durableAllowed = true;
    configure(true);
  });
  afterEach(() => {
    db.__resetSupabaseForTests();
    assert.deepEqual(issues, []);
  });
  async function invoke(name, { method = 'GET', body, query = {}, headers = {} } = {}) {
    const output = { headers: new Headers() };
    const req = {
      method,
      body,
      query,
      headers: {
        host: 'storefront.invalid',
        origin: site,
        'user-agent': 'fixture-' + run,
        ...headers,
      },
    };
    const res = {
      setHeader(k, v) {
        output.headers.set(k, v);
      },
      status(code) {
        output.status = code;
        return {
          json(value) {
            output.body = value;
          },
        };
      },
    };
    await handlers[name](req, res);
    if (name !== 'commerce-event' || method === 'POST') {
      assert.match(output.headers.get('cache-control'), /no-store/);
      assert.equal(output.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(output.headers.get('referrer-policy'), 'no-referrer');
    }
    assert.equal(output.body.ok, output.status < 400);
    return output;
  }
  async function expect(name, options, code = 200, error) {
    const output = await invoke(name, options);
    assert.equal(output.status, code, name + ' ' + (output.body.error || output.status));
    if (error) assert.equal(output.body.error, error);
    return output.body;
  }
  const worker = (method = 'GET', code = 200) =>
    expect('privacy-worker', { method, headers: authorized }, code);
  const retention = (method = 'GET', code = 200) =>
    expect('retention-worker', { method, headers: authorized }, code);
  const download = (code = 200, error, query = { assetId: asset.id }) =>
    expect('private-file', { query, headers: signedIn }, code, error);
  async function serve(input, opts = {}) {
    const url = new URL(input instanceof Request ? input.url : input, site);
    const headers = new Headers(opts.headers || {}),
      method = opts.method || 'GET',
      path = url.pathname,
      query = Object.fromEntries(url.searchParams);
    if (url.origin === site) {
      localCalls.push(path);
      if (path === '/api/public-config') return json({});
      assert.equal(path, '/api/private-file');
      assert.equal(opts.cache, 'no-store');
      const out = await invoke('private-file', {
        method,
        headers: Object.fromEntries(headers),
        query,
      });
      return json(out.body, out.status);
    }
    let body;
    if (opts.body instanceof Uint8Array) body = JSON.parse(Buffer.from(opts.body).toString('utf8'));
    else if (opts.body) body = JSON.parse(opts.body);
    if (url.origin === base) {
      assert.equal(headers.get('apikey'), key);
      if (path === '/auth/v1/user') {
        assert.equal(headers.get('authorization'), 'Bearer ' + token);
        return authUser ? json(authUser) : status(401);
      }
      assert.equal(headers.get('authorization'), 'Bearer ' + key);
      if (path === '/rest/v1/rpc/consume_edge_rate_limit') return json(durableAllowed);
      assert.equal(opts.cache, 'no-store');
      assert.equal(opts.redirect, 'error');
      assert.ok(opts.signal instanceof AbortSignal);
    } else if (url.origin === clientBase) {
      assert.equal(headers.get('apikey'), publicKey);
    } else if (url.origin === 'https://fixture.private.blob.vercel-storage.com') {
      assert.equal(headers.get('authorization'), 'Bearer ' + blobKey);
      assert.equal(method, 'GET');
      assert.equal(opts.cache, 'no-store');
    } else if (url.origin === 'https://vercel.com') {
      assert.equal(path, '/api/blob/');
      assert.equal(method, 'PUT');
      assert.equal(headers.get('authorization'), 'Bearer ' + blobKey);
      assert.equal(headers.get('x-vercel-blob-access'), 'private');
      assert.equal(headers.get('x-allow-overwrite'), '0');
    } else throw new Error('Unplanned fixture call');
    const request = {
      method,
      path,
      table: path.split('/').at(-1),
      query,
      body,
      headers,
      bytes: opts.body?.length,
      origin: url.origin,
    };
    calls.push(request);
    assert.ok(route, 'Unexpected local provider call: ' + path);
    return route(request);
  }
  const fetchFixture = async (...args) => {
    try {
      return await serve(...args);
    } catch (e) {
      issues.push(e.message);
      throw e;
    }
  };
  function updateFixture(c) {
    if (c.body.status === 'failed') return status(204);
    return json([{ id: c.query.id.slice(3) }]);
  }
  function exportProvider({
    batch = [request],
    rows = () => json([]),
    storage = () => status(200),
    assets = (c) => json([c.body]),
    update = updateFixture,
  } = {}) {
    return (c) => {
      if (
        c.table === 'privacy_export_requests' &&
        c.method === 'GET' &&
        c.query.status === 'eq.requested'
      )
        return json(batch);
      if (c.table === 'privacy_export_requests' && c.method === 'PATCH') return update(c);
      if (c.table === 'media_assets') return assets(c);
      if (c.path.startsWith('/storage/v1/object/')) return storage(c);
      if (c.method === 'GET') return rows(c);
      throw new Error('unexpected fixture step');
    };
  }
  function signProvider({
    special = [],
    assets = [asset],
    signed = () => json({ signedURL: '/object/synthetic' }),
    privacy = [
      {
        ...request,
        status: 'ready',
        expires_at: new Date(Date.now() + day).toISOString(),
        export_asset_id: asset.id,
      },
    ],
  } = {}) {
    return (c) => {
      if (c.table === 'special_request_files') return json(special);
      if (c.table === 'media_assets') return json(assets);
      if (c.table === 'privacy_export_requests') return json(privacy);
      if (c.path.startsWith('/storage/v1/object/sign/')) return signed(c);
      throw new Error('Unexpected signing fixture request');
    };
  }
  for (const name of ['privacy-worker', 'retention-worker']) {
    test(name + ' requires the configured worker credential before database access', async () => {
      await expect(name, { method: 'DELETE' }, 405, 'method_not_allowed');
      await expect(name, {}, 401, 'unauthorized');
      await expect(name, { headers: { authorization: 'Bearer incorrect' } }, 401, 'unauthorized');
      delete process.env.CRON_SECRET;
      await expect(name, { headers: authorized }, 401, 'unauthorized');
      assert.equal(calls.length, 0);
    });
  }
  test('ready exports require all owner-scoped data, a non-overwriting private upload and a seven-day expiration', async () => {
    const fields = {
      profiles: 'profiles',
      user_state: 'userState',
      addresses: 'addresses',
      orders: 'orders',
      quote_requests: 'quotes',
      custom_designs: 'designs',
      team_rosters: 'rosters',
      return_requests: 'returns',
      special_requests: 'specialRequests',
      organizations: 'organizations',
      organization_members: 'organizationMemberships',
      privacy_export_requests: 'privacyRequests',
    };
    route = exportProvider({ rows: (c) => json([{ id: 'synthetic-' + c.table }]) });
    const start = Date.now(),
      report = await worker('POST');
    assert.deepEqual(report, { ok: true, processed: 1, ready: 1, failed: 0 });
    assert.equal(calls[0].query.status, 'eq.requested');
    assert.equal(calls[0].query.limit, '5');
    const [claim, ready] = requests('privacy_export_requests', 'PATCH');
    for (const c of [claim, ready]) {
      assert.equal(c.query.id, 'eq.' + request.id);
      assert.equal(c.query.user_id, 'eq.' + customer.id);
      assert.equal(c.query.select, 'id');
      assert.equal(c.headers.get('prefer'), 'return=representation');
    }
    assert.equal(claim.query.status, 'eq.requested');
    assert.equal(ready.query.status, 'eq.processing');
    assert.deepEqual(
      patches().map((p) => p.status),
      ['processing', 'ready'],
    );
    const storage = calls.find((c) => c.path.startsWith('/storage/'));
    assert.equal(
      storage.path,
      '/storage/v1/object/privacy-exports/' + customer.id + '/' + request.id + '.json',
    );
    assert.equal(storage.headers.get('x-upsert'), 'false');
    assert.equal(storage.body.userId, customer.id);
    assert.equal(storage.body.schemaVersion, 1);
    for (const [table, field] of Object.entries(fields)) {
      const col =
        table === 'profiles' ? 'id' : table === 'organizations' ? 'created_by' : 'user_id';
      const req = requests(table, 'GET').find((c) => c.query[col] === 'eq.' + customer.id);
      assert.ok(req, 'missing scoped lookup ' + table);
      assert.equal(
        req.query.order,
        table === 'organization_members'
          ? 'organization_id.asc'
          : table === 'user_state'
            ? 'user_id.asc'
            : 'id.asc',
      );
      assert.deepEqual(storage.body[field], [{ id: 'synthetic-' + table }]);
    }
    const meta = requests('media_assets', 'POST')[0].body;
    assert.equal(meta.visibility, 'private');
    assert.equal(meta.owner_user_id, customer.id);
    assert.equal(meta.entity_type, 'privacy_export');
    assert.equal(meta.entity_id, request.id);
    assert.equal(meta.storage_path, customer.id + '/' + request.id + '.json');
    assert.equal(meta.byte_size, storage.bytes);
    assert.equal(meta.id, patches().at(-1).export_asset_id);
    const expires = Date.parse(patches().at(-1).expires_at);
    assert.ok(expires >= start + 7 * day && expires <= Date.now() + 7 * day);
  });
  test('an empty privacy queue produces no storage or modification requests', async () => {
    route = exportProvider({ batch: [] });
    assert.deepEqual(await worker(), { ok: true, processed: 0, ready: 0, failed: 0 });
    assert.equal(calls.length, 1);
  });
  test('one failed upload cannot keep another owner from receiving a separate private export', async () => {
    const second = { ...request, id: randomUUID(), user_id: randomUUID() };
    const bucket = 'isolated-export-bucket';
    process.env.PRIVACY_EXPORT_BUCKET = bucket;
    route = exportProvider({
      batch: [request, second],
      storage: ({ body }) => status(body.userId === customer.id ? 500 : 200),
    });
    assert.deepEqual(await worker(), { ok: true, processed: 2, ready: 1, failed: 1 });
    assert.deepEqual(
      patches().map((p) => p.status),
      ['processing', 'failed', 'processing', 'ready'],
    );
    assert.equal(patches()[1].error_message, 'privacy_export_failed');
    assert.equal(requests('media_assets').length, 1);
    assert.equal(requests('media_assets')[0].body.owner_user_id, second.user_id);
    assert.equal(requests('media_assets')[0].body.bucket, bucket);
  });
  test('failed worker queue or asset registration is reported as failed instead of ready', async () => {
    route = () => status(503);
    const out = await worker('GET', 503);
    assert.ok(out.error);
    route = exportProvider({ assets: () => status(503) });
    const report = await worker();
    assert.equal(report.failed, 1);
    assert.equal(report.ready, 0);
    assert.deepEqual(
      patches().map((p) => p.status),
      ['processing', 'failed'],
    );
  });
  test('retention expires ready exports, and only queues deletion of stale design links and old event partitions', async () => {
    route = () => status(204);
    const start = Date.now(),
      report = await retention('POST');
    assert.deepEqual(report, { ok: true, completed: 4, failed: 0 });
    assert.equal(calls.length, 4);
    const expired = requests('privacy_export_requests', 'PATCH')[0];
    assert.equal(expired.query.status, 'eq.ready');
    assert.equal(expired.body.status, 'expired');
    assert.equal(expired.query.expires_at, 'lt.' + expired.body.updated_at);
    assert.equal(
      requests('design_share_links', 'DELETE')[0].query.expires_at,
      expired.query.expires_at,
    );
    for (const [filter, days] of [
      ['neq.browser', 180],
      ['eq.browser', 90],
    ]) {
      const event = requests('security_events', 'DELETE').find((c) => c.query.source === filter);
      assert.equal(event.query.created_at.slice(0, 3), 'lt.');
      const issued = Date.parse(event.query.created_at.slice(3)) + days * day;
      assert.ok(issued >= start && issued <= Date.now());
    }
    for (const req of calls) assert.equal(req.headers.get('prefer'), 'return=minimal');
  });
  test('retention respects separate custom horizons, counts failures independently, and recognizes the alternate header form', async () => {
    process.env.SECURITY_EVENT_RETENTION_DAYS = '14';
    process.env.TELEMETRY_RETENTION_DAYS = '7';
    route = ({ query }) => (query.source === 'eq.browser' ? status(500) : status(204));
    const out = await expect(
      'retention-worker',
      { headers: { Authorization: [authorized.authorization] } },
      503,
    );
    assert.equal(out.ok, false);
    assert.equal(out.completed, 3);
    assert.equal(out.failed, 1);
    for (const c of requests('security_events'))
      assert.ok(
        Math.abs(
          Date.now() -
            Date.parse(c.query.created_at.slice(3)) -
            (c.query.source === 'eq.browser' ? 7 : 14) * day,
        ) < 5000,
      );
  });
  test('nonnumeric retention configuration cannot schedule an unbounded provider operation', async () => {
    process.env.TELEMETRY_RETENTION_DAYS = 'not-a-duration';
    await retention('GET', 503);
    assert.equal(calls.length, 0);
  });

  const number = 'SHB-20261221-1234567';
  const orderBody = (fields = {}) => ({
    orderNumber: number,
    ticket: createGuestOrderToken({ orderNumber: number, email: customer.email }),
    ...fields,
  });
  const legacy = (row, code = 200, error) => {
    route = (c) => {
      assert.equal(c.path, '/orders/' + number + '.json');
      assert.equal(c.query.cache, '0');
      return row instanceof Response ? row : json(row);
    };
    return expect('center-vision-order-export', { method: 'POST', body: orderBody() }, code, error);
  };
  test('legacy order reads require a signed matching ticket, current expiration and POST', async (t) => {
    const name = 'center-vision-order-export';
    await expect(name, {}, 405, 'method_not_allowed');
    for (const body of [
      null,
      [],
      { orderNumber: number },
      { orderNumber: 'unknown', ticket: 'test' },
    ]) {
      await expect(name, { method: 'POST', body }, 400, 'invalid_request');
    }
    for (const body of [
      orderBody({ ticket: 'invalid' }),
      orderBody({ orderNumber: 'SHB-20261221-0001234' }),
    ]) {
      await expect(name, { method: 'POST', body }, 401, 'invalid_sync_ticket');
    }
    const expired = orderBody();
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 3_600_000);
    await expect(name, { method: 'POST', body: expired }, 401, 'invalid_sync_ticket');
    assert.equal(calls.length, 0);
  });
  test('legacy missing or inaccessible orders fail safely, and mismatch responses omit personal data', async () => {
    await legacy(status(404), 404, 'order_not_found');
    await legacy(status(503), 503, 'order_export_unavailable');
    for (const row of [
      {},
      { customer_email: 'someone@example.invalid' },
      { shipping_summary: { email: 'other@example.invalid' } },
    ]) {
      const result = await legacy(row, 401, 'ticket_order_mismatch');
      assert.deepEqual(Object.keys(result).sort(), ['error', 'ok']);
    }
    delete process.env.BLOB_READ_WRITE_TOKEN;
    await expect(
      'center-vision-order-export',
      { method: 'POST', body: orderBody() },
      404,
      'order_not_found',
    );
  });
  test('legacy monetary data and item snapshots are normalized and unknown top-level fields are omitted', async () => {
    const item = {
      product_name: '  Test shoe ',
      product_id: 'sku-product',
      sku: 'sku1',
      variant_id: 'sku-42',
      variant_snapshot: { color: 'navy', size: '42' },
      purchase_mode: 'retail',
      quantity: '2',
      unit_price: '25.75',
      line_total: '51.50',
      privateNote: 'internal',
    };
    const raw = {
      customer_email: '  Customer@Example.invalid ',
      customer_name: '  Customer\0 Name ',
      customer_phone: '123',
      locale: 'en',
      subtotal: '51.50',
      total: 58.5,
      shipping_total: 5,
      tax_total: '3',
      discount_total: 1,
      amount_due_now: '29.25',
      remaining_balance: '29.25',
      payment_method: 'cash',
      payment_status: 'pending',
      payment_plan: 'deposit',
      order_status: 'accepted',
      fulfillment_status: 'unfulfilled',
      currency: 'usd',
      shipping_summary: { locale: 'ar', city: 'Tripoli' },
      billing_summary: { country: 'LY' },
      created_at: '2026-01-01',
      order_items: [item],
      privateNote: 'internal',
    };
    const { order } = await legacy(raw);
    assert.equal(order.orderNumber, number);
    assert.equal(order.email, customer.email);
    assert.equal(order.fullName, 'Customer Name');
    assert.equal(order.phone, '123');
    assert.equal(order.locale, 'ar');
    assert.equal(order.currency, 'USD');
    assert.equal(order.amountDueNow, 29.25);
    assert.equal(order.remainingBalance, 29.25);
    assert.equal(
      order.total,
      order.subtotal + order.taxTotal + order.shippingTotal - order.discountTotal,
    );
    assert.deepEqual(order.items, [
      {
        productName: 'Test shoe',
        productId: 'sku-product',
        sku: 'sku1',
        variantId: 'sku-42',
        color: 'navy',
        size: '42',
        purchaseMode: 'retail',
        quantity: 2,
        unitPrice: 25.75,
        lineTotal: 51.5,
      },
    ]);
    assert.equal(JSON.stringify(order).includes('internal'), false);
  });
  test('legacy customer and shipping fallbacks produce safe defaults and bound item collections', async () => {
    const empty = (
      await legacy({
        customer_summary: { email: customer.email },
        shipping_summary: [],
        billing_summary: [],
        order_items: {},
      })
    ).order;
    assert.equal(empty.fullName, 'Shababuna customer');
    assert.equal(empty.locale, 'en');
    assert.equal(empty.currency, 'USD');
    assert.equal(empty.total, 0);
    assert.equal(empty.amountDueNow, null);
    assert.deepEqual(empty.items, []);
    const items = Array.from({ length: 105 }, () => ({}));
    items[0] = {
      product_id: 'model-1',
      color: 'Black',
      size: 'L',
      quantity: '3',
      unit_price: '11.5',
    };
    items[1] = { unit_price: 'bad', quantity: 'not-a-number', variant_snapshot: null };
    const server = (
      await legacy({
        shipping_summary: {
          firstName: 'Sample',
          lastName: 'Customer',
          email: customer.email,
          language: 'ar',
          phone: '456',
        },
        order_items: items,
      })
    ).order;
    assert.equal(server.fullName, 'Sample Customer');
    assert.equal(server.phone, '456');
    assert.equal(server.locale, 'ar');
    assert.equal(server.items.length, 100);
    assert.equal(server.items[0].productName, 'model-1');
    assert.equal(server.items[0].lineTotal, 34.5);
    assert.equal(server.items[1].quantity, 1);
    assert.equal(server.items[1].sku, null);
    assert.equal(server.items[1].lineTotal, 0);
    const profile = (
      await legacy({
        customer_summary: { name: 'From profile', email: customer.email, phone: '789' },
      })
    ).order;
    assert.equal(profile.fullName, 'From profile');
    assert.equal(profile.phone, '789');
    assert.equal(
      (
        await legacy({
          shipping_summary: { customerName: 'Shipping contact', email: customer.email },
        })
      ).order.fullName,
      'Shipping contact',
    );
  });
  const track = (body, code = 202, error, headers = {}) =>
    expect('commerce-event', { method: 'POST', body, headers }, code, error);
  test('public telemetry rejects internal-only business events, oversized requests, unknown origins and rate-limited clients', async () => {
    await expect('commerce-event', {}, 405, 'method_not_allowed');
    for (const body of [
      null,
      { eventName: 'refund_completed' },
      { eventName: 'purchase_completed' },
      { eventName: 'order_created' },
    ]) {
      await track(body, 400, 'unsupported_public_event');
    }
    await track({ eventName: 'checkout_started' }, 413, 'request_too_large', {
      'content-length': '16001',
    });
    await track({ eventName: 'checkout_started' }, 403, 'origin_not_allowed', {
      origin: 'https://elsewhere.invalid',
    });
    durableAllowed = false;
    await track({ eventName: 'checkout_started' }, 429, 'rate_limited');
    assert.equal(calls.length, 0);
  });
  test('public checkout events keep an allowlisted payload and cannot set trusted actor or organization fields', async () => {
    route = () => json({ etag: 'a' });
    const body = {
      eventName: ' Checkout_Started ',
      sourceEventId: 'checkout-1',
      checkoutReference: '  sample\r\nref ',
      currency: 'lyd',
      valueUsd: '19.50',
      paymentMethod: 'cash',
      stage: 'review',
      itemCount: 2,
      shippingQuoteRequired: false,
      customerEmail: 'private',
      token: 'private',
      giftCode: 'private',
      actorUserId: 'private',
      organizationId: 'private',
      properties: { custom: 'private' },
    };
    const out = await track(body);
    assert.equal(out.sourceEventId, 'checkout-1');
    const event = calls[0];
    assert.equal(event.query.pathname, 'analytics/commerce/checkout_started/checkout-1.json');
    assert.equal(event.body.currency, 'LYD');
    assert.equal(event.body.entity_type, 'checkout');
    assert.equal(event.body.entity_reference, 'sample  ref');
    assert.equal(event.body.value_usd, 19.5);
    assert.equal(event.body.actor_user_id, null);
    assert.equal(event.body.organization_id, null);
    assert.equal(event.body.customer_hash, null);
    assert.deepEqual(event.body.properties, {
      payment_method: 'cash',
      stage: 'review',
      item_count: 2,
      shipping_quote_required: false,
    });
    assert.equal(JSON.stringify(event.body).includes('private'), false);
  });
  test('abandoned checkout and payment failures get independent event IDs and nonfinite amounts become null', async () => {
    route = () => status(201);
    const a = await track({ eventName: 'checkout_abandoned', valueUsd: 'NaN' });
    const b = await track({ eventName: 'payment_failed', valueUsd: 'Infinity' });
    assert.match(a.sourceEventId, /^[\da-f-]{36}$/i);
    assert.notEqual(a.sourceEventId, b.sourceEventId);
    for (const { body } of calls) {
      assert.equal(body.value_usd, null);
      assert.equal(body.currency, 'USD');
      assert.deepEqual(body.properties, {});
      assert.equal(body.entity_reference, null);
    }
  });
  test('event replay acknowledgements accept duplicate writes only, and provider errors remain failures', async () => {
    const event = { eventName: 'checkout_started', sourceEventId: 'retry' };
    for (const code of [201, 409, 412, 503]) {
      route = () => status(code);
      const result =
        code === 503 ? await track(event, 503, 'analytics_store_unavailable') : await track(event);
      assert.equal(result.sourceEventId, event.sourceEventId);
    }
    assert.equal(new Set(calls.map((c) => c.query.pathname)).size, 1);
    delete process.env.BLOB_READ_WRITE_TOKEN;
    await track(event, 503, 'analytics_store_unavailable');
  });
  test('private analytics remove sensitive properties and hash customer identifiers before persistence', async () => {
    route = () => status(201);
    const values = {
      email: 'private',
      address: 'private',
      phone: 'private',
      apiToken: 'private',
      authorization: 'private',
      password: 'private',
      secret: 'private',
      cookie: 'private',
      fullName: 'private',
      nested: { unsafe: 'private' },
      empty: null,
      ' ': 'skip',
      items: 5,
      verified: false,
      channel: ' direct\ncheckout ',
      long: 'x'.repeat(300),
    };
    const out = analytics.sanitizeProperties(values);
    assert.deepEqual(out, {
      items: 5,
      verified: false,
      channel: 'direct checkout',
      long: 'x'.repeat(240),
    });
    const detail = {
      sourceEventId: 'event-one',
      customerIdentifier: '  Customer@Example.invalid ',
      properties: values,
    };
    assert.equal(await analytics.recordBusinessEvent('deposit_paid', detail), true);
    assert.equal(
      await analytics.recordBusinessEvent('deposit_paid', {
        ...detail,
        sourceEventId: 'event-two',
        customerIdentifier: customer.email,
      }),
      true,
    );
    assert.match(calls[0].body.customer_hash, /^[a-f0-9]{64}$/);
    assert.equal(calls[0].body.customer_hash, calls[1].body.customer_hash);
    assert.equal(JSON.stringify(calls[0].body).toLowerCase().includes(customer.email), false);
    process.env.ANALYTICS_HASH_SALT = randomUUID();
    await analytics.recordBusinessEvent('deposit_paid', {
      ...detail,
      sourceEventId: 'event-three',
    });
    assert.notEqual(calls[0].body.customer_hash, calls.at(-1).body.customer_hash);
  });
  test('internal analytics demand supported names, stable identifiers and production salt for customer hashes', async () => {
    await assert.rejects(analytics.recordBusinessEvent('made_up'), /unsupported_business_event/);
    await assert.rejects(
      analytics.recordBusinessEvent('payment_failed'),
      /business_event_source_id_required/,
    );
    assert.equal(
      await analytics.recordBusinessEvent('payment_failed', { sourceEventId: '!!!' }),
      false,
    );
    delete process.env.GUEST_ORDER_ACCESS_SECRET;
    process.env.NODE_ENV = 'production';
    try {
      await assert.rejects(
        analytics.recordBusinessEvent('payment_failed', {
          sourceEventId: 'event',
          customerIdentifier: customer.email,
        }),
        /analytics_hash_salt_not_configured/,
      );
    } finally {
      process.env.NODE_ENV = 'test';
    }
    assert.equal(calls.length, 0);
  });

  test('private downloads require authenticated GET and a valid file identifier', async () => {
    await expect('private-file', { method: 'POST' }, 405, 'method_not_allowed');
    await expect('private-file', {}, 401, 'authentication_required');
    await download(400, 'invalid_file_id', { id: 'unknown' });
    authUser = null;
    await download(401, 'authentication_required');
    assert.equal(calls.length, 0);
  });
  test('private asset access refuses other owners, missing records and pending scans without issuing a URL', async () => {
    for (const [assets, code, error] of [
      [[], 404, 'file_not_found'],
      [[{ ...asset, owner_user_id: randomUUID() }], 403, 'forbidden'],
      [[{ ...asset, scan_status: 'quarantined' }], 423, 'file_not_cleared'],
      [[{ ...asset, scan_status: 'rejected' }], 423, 'file_not_cleared'],
    ]) {
      route = signProvider({ assets });
      const data = await download(code, error);
      assert.equal(data.url, undefined);
    }
    assert.equal(
      calls.some((c) => c.path.startsWith('/storage/')),
      false,
    );
  });
  test('a cleared private asset is signed for five minutes only, without exposing storage metadata', async () => {
    route = signProvider();
    const ready = await download();
    assert.equal(ready.url, base + '/storage/v1/object/synthetic');
    assert.equal(ready.expiresIn, 300);
    assert.equal(ready.name, asset.original_name);
    assert.equal(ready.mime, 'application/json');
    assert.equal(ready.owner_user_id, undefined);
    assert.equal(ready.storage_path, undefined);
    const request = calls.at(-1);
    assert.equal(request.method, 'POST');
    assert.equal(
      request.path,
      '/storage/v1/object/sign/' + asset.bucket + '/' + asset.storage_path,
    );
    assert.equal(request.body.expiresIn, 300);
  });
  test('clearance is mandatory for special request files even if an operations user views them', async () => {
    const special = {
      special_requests: { user_id: randomUUID() },
      quarantine_status: 'quarantined',
      storage_bucket: 'quarantine',
      storage_path: 'private folder/proof.png',
      original_name: 'proof.png',
      detected_mime: 'image/png',
    };
    route = signProvider({ special: [special] });
    await download(403, 'forbidden', { id: asset.id });
    authUser.app_metadata.role = 'operations';
    await download(423, 'file_not_cleared', { id: asset.id });
    assert.equal(
      calls.some((c) => c.path.startsWith('/storage/')),
      false,
    );
    special.quarantine_status = 'clean';
    const out = await download(200, undefined, { id: asset.id });
    assert.equal(out.name, 'proof.png');
    assert.equal(out.mime, 'image/png');
    assert.equal(
      calls.at(-1).path,
      '/storage/v1/object/sign/quarantine/private%20folder/proof.png',
    );
    assert.equal(requests('media_assets').length, 0);
  });
  test('a signing outage or malformed storage response never produces a download URL', async () => {
    for (const signed of [() => status(503), () => json({}), () => new Response('unparseable')]) {
      route = signProvider({ signed });
      const data = await download(503, 'file_unavailable');
      assert.equal(data.url, undefined);
    }
  });
  test('customer privacy services fail closed without cloud configuration or a signed in session', async () => {
    configure(false);
    for (const fn of [
      client.requestPrivacyExport,
      client.listPrivacyExports,
      client.downloadPrivacyExport,
    ]) {
      await assert.rejects(fn(asset.id), { code: 'CLOUD_REQUIRED' });
    }
    assert.deepEqual(localCalls, ['/api/public-config']);
    configure(true);
    await assert.rejects(client.downloadPrivacyExport(asset.id), { code: 'AUTH_REQUIRED' });
    assert.equal(calls.length, 0);
    assert.equal(localCalls.includes('/api/private-file'), false);
  });
  test('the real customer client requests only its own export RPC and asks for the newest 20 results', async () => {
    route = ({ table }) =>
      table === 'request_my_privacy_export' ? json(request) : json([request]);
    assert.deepEqual(await client.requestPrivacyExport(), request);
    assert.deepEqual(await client.listPrivacyExports(), [request]);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].path, '/rest/v1/rpc/request_my_privacy_export');
    assert.equal(calls[0].origin, clientBase);
    assert.equal(calls[0].body?.user_id, undefined);
    assert.equal(calls[1].path, '/rest/v1/privacy_export_requests');
    assert.deepEqual(calls[1].query, { select: '*', order: 'created_at.desc', limit: '20' });
    route = () => status(204);
    assert.deepEqual(await client.listPrivacyExports(), []);
  });
  test('privacy client reports read and submission failures to the caller', async () => {
    route = () => json({ message: 'customer session unavailable' }, 403);
    await assert.rejects(client.requestPrivacyExport(), {
      message: 'customer session unavailable',
    });
    await assert.rejects(client.listPrivacyExports(), { message: 'customer session unavailable' });
  });
  test('privacy download uses the private-file boundary, and an intercepted anchor never navigates the browser', async () => {
    db.__setSupabaseClientFactoryForTests(async () => ({
      createClient: () => ({
        auth: { getSession: async () => ({ data: { session: { access_token: token } } }) },
      }),
    }));
    const anchors = [];
    globalThis.document = {
      body: {
        appendChild(anchor) {
          anchors.push(anchor);
        },
      },
      createElement(name) {
        assert.equal(name, 'a');
        return {
          click() {
            opens.push(this.href);
          },
          remove() {
            this.removed = true;
          },
        };
      },
    };
    try {
      route = signProvider({ assets: [] });
      await assert.rejects(client.downloadPrivacyExport(asset.id), /file_not_found/);
      assert.equal(anchors.length, 0);
      route = signProvider();
      await client.downloadPrivacyExport(asset.id);
      assert.deepEqual(opens, [base + '/storage/v1/object/synthetic']);
      assert.equal(anchors[0].download, asset.original_name);
      assert.equal(anchors[0].rel, 'noopener');
      assert.equal(anchors[0].removed, true);
      route = signProvider({ assets: [{ ...asset, original_name: '' }] });
      await client.downloadPrivacyExport(asset.id);
      assert.equal(anchors[1].download, 'shababuna-privacy-export.json');
    } finally {
      delete globalThis.document;
    }
  });

  test('a competing worker that already claimed the request prevents duplicate processing', async () => {
    route = exportProvider({ update: () => json([]) });
    const result = await worker();
    assert.equal(result.ready, 0);
    assert.equal(result.failed, 0);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].query.status, 'eq.requested');
    assert.equal(requests('media_assets').length, 0);
  });
  test('pagination continues past the first 1000 owner rows and preserves exactly one occurrence per record', async () => {
    route = exportProvider({
      rows: (c) => {
        if (c.table !== 'orders') return json([]);
        const offset = Number(c.query.offset || 0),
          limit = Number(c.query.limit);
        assert.equal(c.query.user_id, 'eq.' + customer.id);
        assert.ok(Number.isSafeInteger(limit) && limit > 0 && limit <= 1000);
        return json(
          Array.from({ length: Math.min(limit, 1001 - offset) }, (_, i) => ({ id: offset + i })),
        );
      },
    });
    const summary = await worker();
    assert.equal(summary.ready, 1);
    assert.ok(requests('orders').length > 1);
    const orders = calls.find((c) => c.path.startsWith('/storage/')).body.orders;
    assert.equal(orders.length, 1001);
    assert.equal(new Set(orders.map((order) => order.id)).size, 1001);
    assert.equal(orders[1000].id, 1000);
  });
  test('an order read outage or invalid table response cannot become a ready partial export', async () => {
    for (const fail of [() => status(503), () => json({ invalid: true })]) {
      calls.length = 0;
      route = exportProvider({ rows: (c) => (c.table === 'orders' ? fail() : json([])) });
      const result = await invoke('privacy-worker', { headers: authorized });
      assert.equal(result.body.ready, 0);
      assert.equal(result.body.failed, 1);
      assert.deepEqual(
        patches().map((p) => p.status),
        ['processing', 'failed'],
      );
      assert.equal(patches().at(-1).error_message, 'privacy_export_failed');
      assert.equal(
        requests('privacy_export_requests', 'PATCH').at(-1).query.status,
        'eq.processing',
      );
      assert.equal(
        calls.some((c) => c.path.startsWith('/storage/')),
        false,
      );
    }
  });
  test('missing media registration confirmation prevents a false ready result', async () => {
    route = exportProvider({ assets: () => json([]) });
    const result = await invoke('privacy-worker', { headers: authorized });
    assert.equal(result.body.ready, 0);
    assert.equal(result.body.failed, 1);
    assert.equal(patches().at(-1).status, 'failed');
    assert.equal(patches().at(-1).error_message, 'privacy_export_failed');
  });
  test('lost finalization confirmation does not count as a ready export', async () => {
    route = exportProvider({
      update: (c) => (c.body.status === 'ready' ? json([]) : updateFixture(c)),
    });
    const result = await invoke('privacy-worker', { headers: authorized });
    assert.equal(result.body.ready, 0);
    assert.ok(result.body.failed > 0 || result.status >= 400);
    assert.equal(
      requests('privacy_export_requests', 'PATCH').find((c) => c.body.status === 'ready').query
        .status,
      'eq.processing',
    );
  });
  test('negative, zero and fractional retention windows cannot queue any mutations', async () => {
    route = () => status(204);
    for (const key of ['SECURITY_EVENT_RETENTION_DAYS', 'TELEMETRY_RETENTION_DAYS']) {
      for (const days of ['-1', '0', '0.5', 'Infinity']) {
        process.env[key] = days;
        await retention('POST', 503);
        assert.equal(calls.length, 0);
      }
      delete process.env[key];
    }
  });
  test('privacy downloads require owner identity even for staff', async () => {
    authUser = { id: randomUUID(), app_metadata: { role: 'super_admin' } };
    route = signProvider();
    const data = await download(403, 'forbidden');
    assert.equal(data.url, undefined);
    assert.equal(
      calls.some((c) => c.path.startsWith('/storage/')),
      false,
    );
  });
  test('expired, mismatched or absent requests cannot mint a privacy download link', async () => {
    const ready = {
      ...request,
      status: 'ready',
      expires_at: new Date(Date.now() + day).toISOString(),
      export_asset_id: asset.id,
    };
    for (const patch of [
      null,
      { status: 'expired' },
      { status: 'processing' },
      { expires_at: new Date(Date.now() - day).toISOString() },
      { expires_at: 'invalid' },
      { expires_at: new Date(Date.now() + 500).toISOString() },
      { id: randomUUID() },
      { user_id: randomUUID() },
      { export_asset_id: randomUUID() },
    ]) {
      route = signProvider({ privacy: patch ? [{ ...ready, ...patch }] : [] });
      const result = await download(410, 'export_unavailable');
      assert.equal(result.url, undefined);
    }
    assert.equal(
      calls.some((c) => c.path.startsWith('/storage/')),
      false,
    );
  });
  test('short-lived download links cannot outlive the privacy export', async () => {
    const cutoff = new Date(Date.now() + 60500).toISOString();
    route = signProvider({
      privacy: [{ ...request, status: 'ready', expires_at: cutoff, export_asset_id: asset.id }],
    });
    const result = await download();
    const signed = calls.at(-1);
    assert.ok(result.expiresIn > 0 && result.expiresIn <= 60);
    assert.equal(signed.body.expiresIn, result.expiresIn);
  });

  test('a malformed queue or mismatched claim cannot read another customer or prepare an asset', async () => {
    for (const provider of [
      exportProvider({ batch: { unexpected: true } }),
      exportProvider({ update: () => json([{ id: randomUUID() }]) }),
      exportProvider({ update: () => status(204) }),
    ]) {
      route = provider;
      const response = await worker('GET', 503);
      assert.equal(response.error, 'privacy_queue_unavailable');
      assert.equal(
        calls.some((c) => c.table !== 'privacy_export_requests'),
        false,
      );
    }
  });
  test('privacy-only buckets require request confirmation even when legacy metadata omits entity type', async () => {
    route = signProvider({ assets: [{ ...asset, entity_type: undefined }], privacy: [] });
    await download(410, 'export_unavailable');
    assert.equal(
      calls.some((c) => c.path.startsWith('/storage/')),
      false,
    );
  });
  test('a privacy request metadata outage yields a service error without producing a link', async () => {
    const fallback = signProvider();
    route = (c) => (c.table === 'privacy_export_requests' ? status(500) : fallback(c));
    await download(503, 'file_unavailable');
    assert.equal(
      calls.some((c) => c.path.startsWith('/storage/')),
      false,
    );
  });
  test('ordinary cleared media remain accessible to their owner without a privacy export record', async () => {
    const ordinary = {
      ...asset,
      bucket: 'customer-assets',
      entity_type: 'design',
      original_name: 'preview.png',
      mime_type: 'image/png',
    };
    route = signProvider({ assets: [ordinary] });
    const result = await download();
    assert.equal(result.name, 'preview.png');
    assert.equal(requests('privacy_export_requests').length, 0);
    assert.equal(calls.at(-1).body.expiresIn, 300);
  });
});
