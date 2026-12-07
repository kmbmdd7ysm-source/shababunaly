import assert from 'node:assert/strict';
import test from 'node:test';
import { lookupGuestOrder } from '../src/services/orders.ts';
import {
  clearGuestHandoff,
  normalizeTrackingEmail,
  normalizeTrackingNumber,
  readGuestHandoff,
  rememberGuestHandoff,
} from '../src/utils/guestTracking.ts';

const number = 'SHB-20261207-0000001';
const email = 'guest@example.invalid';

test('malformed or oversized guest input does not start a request', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('unexpected fetch');
  });
  for (const [id, address] of [
    ['invalid', email],
    [number, 'x'.repeat(260) + '@example.invalid'],
    [number, 'malformed'],
  ])
    assert.equal((await lookupGuestOrder(id, address)).state, 'invalid');
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(normalizeTrackingNumber(' shb-20261207-0000001 '), number);
  assert.equal(normalizeTrackingEmail(' GUEST@example.invalid '), email);
});

test('guest outcomes follow the authority; offline and rejected lookups never consult cached orders', async (t) => {
  let response;
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    if (response === 'offline') throw new TypeError('network disconnected');
    return response;
  });
  let cachedReads = 0;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get: () => {
      cachedReads++;
      throw new Error('private cache is not an access credential');
    },
  });
  try {
    for (const [status, expected] of [
      [200, 'not-found'],
      [400, 'invalid'],
      [401, 'not-found'],
      [403, 'not-found'],
      [404, 'not-found'],
      [429, 'rate-limited'],
      [503, 'error'],
      ['offline', 'error'],
    ]) {
      response =
        status === 'offline'
          ? status
          : new Response(JSON.stringify({ ok: true, order: null }), { status });
      const result = await lookupGuestOrder(number, email);
      assert.deepEqual([result.state, result.order, result.accessToken], [expected, null, '']);
    }
    assert.equal(cachedReads, 0);
    assert.equal(fetch.mock.callCount(), 8);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});

test('transient transfer is bound to a verified reference and can be consumed', () => {
  const order = { orderNumber: number, orderStatus: 'confirmed' };
  rememberGuestHandoff(order);
  assert.equal(readGuestHandoff('SHB-20261207-0000002'), null);
  assert.equal(readGuestHandoff(number), order);
  clearGuestHandoff(number);
  assert.equal(readGuestHandoff(number), null);
});

test('a successful HTTP response alone cannot authorize a mismatched or unverified receipt', async (t) => {
  let body;
  t.mock.method(globalThis, 'fetch', () => new Response(JSON.stringify(body), { status: 200 }));
  for (const value of [
    { order: { order_number: number } },
    { ok: true, order: { order_number: 'SHB-20261207-0000002' } },
  ]) {
    body = value;
    const result = await lookupGuestOrder(number, email);
    assert.deepEqual([result.state, result.order], ['error', null]);
  }
});
