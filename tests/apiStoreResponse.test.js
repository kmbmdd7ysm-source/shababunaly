import test from 'node:test';
import assert from 'node:assert/strict';
import lookup from '../api/center-vision-order-lookup.ts';
import intake from '../api/order-intake.ts';
import shipping from '../api/shipping-quote.ts';
import { products } from '../api/_store-products.ts';
import {
  guestContext,
  invoke,
  isolate,
  isolatedDb,
  isolatedStore,
  orderNumber,
  requestId,
} from './isolated-api.mjs';

const email = 'member@example.invalid';
const env = { ...isolatedStore, ...isolatedDb };
const lookupBody = { orderNumber, email };
const state = {
  externalOrderNumber: orderNumber,
  status: 'CONFIRMED',
  fulfillmentStatus: 'UNFULFILLED',
  paymentStatus: 'UNPAID',
};
const customer = { number: orderNumber, action: 'read', guestContext };

test('invalid public tracking requests stop before the upstream order lookup', async (t) => {
  const calls = isolate(t, env);
  const method = await invoke(lookup, { method: 'GET' });
  assert.equal(method.code, 405);
  assert.equal(method.headers.allow, 'POST');
  for (const body of [
    null,
    [],
    { email },
    { orderNumber },
    { orderNumber, email: 'missing-domain' },
  ]) {
    const response = await invoke(lookup, { body });
    assert.equal(response.code, 400);
    assert.deepEqual(response.data, { ok: false, error: 'invalid_lookup' });
  }
  assert.equal(calls.length, 0);
});

test('the tracking response must belong to the requested order and have supported public states', async (t) => {
  let row;
  const calls = isolate(t, env, ({ path }) =>
    path.endsWith('/order-lookup') ? Response.json(row) : undefined,
  );
  for (row of [
    null,
    { ...state, externalOrderNumber: 'SHB-20261023-0000064' },
    { ...state, status: 'UNKNOWN' },
    { ...state, paymentStatus: 'FAILED' },
    { ...state, fulfillmentStatus: 'INTERNAL' },
  ]) {
    const result = await invoke(lookup, { body: lookupBody });
    assert.equal(result.code, 502);
    assert.deepEqual(result.data, { ok: false, error: 'invalid_center_vision_response' });
  }
  assert.equal(calls.length, 5);
  for (const call of calls) {
    assert.equal(call.init.redirect, 'error');
    assert.equal(call.init.cache, 'no-store');
    assert.equal(new Headers(call.init.headers).has('authorization'), false);
  }
});

test('tracking normalizes the buyer identity and returns only safe shipment details', async (t) => {
  const calls = isolate(t, env, ({ path }) =>
    path.endsWith('/order-lookup')
      ? Response.json({
          ...state,
          staffNote: 'private ledger',
          customerEmail: email,
          shipment: { status: 'IN_TRANSIT', carrier: 'Sample', cost: 9, contact: 'private' },
          shipments: { unexpected: [{ status: 'DELIVERED' }] },
        })
      : undefined,
  );
  const result = await invoke(lookup, {
    body: { orderNumber: ' ' + orderNumber.toLowerCase() + ' ', email: email.toUpperCase() },
  });
  assert.equal(result.code, 200);
  assert.deepEqual(JSON.parse(calls[0].init.body), lookupBody);
  assert.deepEqual(result.data.shipment, { status: 'IN_TRANSIT', carrier: 'Sample' });
  assert.deepEqual(result.data.shipments, []);
  assert.equal(result.data.fulfillmentStatus, state.fulfillmentStatus);
  assert.doesNotMatch(
    JSON.stringify(result.data),
    /private|staffNote|cost|customerEmail|example\.invalid/,
  );
  assert.match(result.headers['cache-control'], /no-store/);
});

test('order intake preserves the idempotency key and reports uncertain upstream outcomes without a local confirmation', async (t) => {
  const calls = isolate(t, env, ({ path }) => {
    if (path.endsWith('/checkout')) return Promise.reject('private gateway disconnect');
  });
  const missing = await invoke(intake, { body: null });
  assert.equal(missing.code, 400);
  assert.equal(missing.data.error, 'invalid_owner');
  const product = products.find((p) => p.retailAvailable && p.skus.length);
  const body = {
    guestContext,
    email,
    idempotencyKey: requestId,
    paymentMethod: 'cash',
    shipping: { country: 'LY', displayCurrency: 'LYD' },
    items: [
      {
        productId: product.id,
        variantId: product.id + ':' + product.skus[0],
        quantity: 1,
        priceMinor: 5000,
        purchaseMode: 'retail',
      },
    ],
  };
  const result = await invoke(intake, { body });
  assert.equal(result.code, 503);
  assert.deepEqual(result.data, { ok: false, error: 'order_service_unavailable' });
  const attempts = calls.filter((c) => c.path.endsWith('/checkout'));
  assert.equal(attempts.length, 1);
  assert.equal(JSON.parse(attempts[0].init.body).requestId, requestId);
});

test('quote reads reject oversized requests and unknown ownership before contacting staff services', async (t) => {
  const calls = isolate(t, env);
  const large = await invoke(shipping, { headers: { 'content-length': '12001' }, body: customer });
  assert.equal(large.code, 413);
  assert.equal(calls.length, 0);
  const stale = await invoke(shipping, { body: { ...customer, accountId: 'another' } });
  assert.equal(stale.code, 401);
  assert.ok(!calls.some((c) => c.host === 'center.invalid'));
});

test('shipping rejects stale or malformed quotes and distinguishes conflicts from outages', async (t) => {
  const replies = [
    [503, () => Response.json({ version: 1, number: 'SHB-20261023-0000064', history: [] })],
    [503, () => Response.json({ version: 1, number: orderNumber, history: null })],
    [400, () => new Response('private', { status: 400 })],
    [409, () => new Response('conflicting revision', { status: 409 })],
    [503, () => Promise.reject('internal diagnostics')],
  ];
  let reply;
  const calls = isolate(t, env, ({ path }) =>
    path.endsWith('/shipping-quote') ? reply() : undefined,
  );
  for (const [status, get] of replies) {
    reply = get;
    const result = await invoke(shipping, {
      body: { ...customer, principal: 'private', email, reference: 'fake', total: 0 },
    });
    assert.equal(result.code, status);
    assert.deepEqual(result.data, { ok: false });
  }
  const reads = calls.filter((c) => c.path.endsWith('/shipping-quote'));
  assert.equal(reads.length, replies.length);
  for (const read of reads) {
    const sent = JSON.parse(read.init.body);
    assert.deepEqual(Object.keys(sent).sort(), ['action', 'credential', 'number']);
    assert.match(sent.credential.principal, /^guest:[a-f0-9]{64}$/);
    assert.doesNotMatch(read.init.body, /private|example\.invalid|fake/);
  }
});
