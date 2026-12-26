import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  snapshotCart,
  subtractConfirmed,
  consumeReceipt,
  outcome,
  prepareCheckout,
  checkoutOwner,
} from '../src/services/checkoutRecovery.ts';
import { resolveShipping } from '../src/config/shipping.ts';
import { identity } from '../api/_store.ts';
import { createSessionToken } from '../api/_customer-session.ts';
const line = {
  key: 'A',
  id: 'tee',
  sku: 'A',
  quantity: 2,
  lineId: 'original',
  size: 'L',
  type: 'product',
};
const number = 'SHB-20261219-0123456';
test('a return consumes only original units once, even if a stale draft reappears', () => {
  const snapshot = snapshotCart([line], 'guest', crypto.randomUUID());
  const newer = { ...line, quantity: 3 };
  assert.deepEqual(subtractConfirmed([newer], snapshot, 'user:1'), [newer]);
  assert.equal(
    subtractConfirmed([{ ...newer, lineId: 'readded' }], snapshot, 'guest')[0].quantity,
    3,
  );
  assert.equal(subtractConfirmed([{ ...newer, size: 'M' }], snapshot, 'guest')[0].quantity, 3);
  const left = consumeReceipt([newer], 'guest', snapshot, number);
  assert.equal(left[0].quantity, 1);
  assert.equal(subtractConfirmed(left, snapshot, 'guest')[0].quantity, 1);
  assert.deepEqual(consumeReceipt([newer], 'guest', snapshot, number), [newer]);
});
test('retry keys bind to cart revision, customer and payment details', async () => {
  const start = (q = 2, owner = 'guest', plan = 'full') =>
    prepareCheckout([{ ...line, quantity: q }], owner, [plan]);
  const first = await start();
  assert.equal((await start()).requestId, first.requestId);
  assert.notEqual((await start(2, checkoutOwner('a'))).requestId, first.requestId);
  assert.notEqual((await start(3)).requestId, first.requestId);
  assert.notEqual((await start(2, 'guest', 'half')).requestId, first.requestId);
});
test('stale or invented references cannot imply payment or COD receipt', () => {
  const data = {
    ok: true,
    orderNumber: number,
    orderStatus: 'confirmed',
    method: 'cash',
    paymentStatus: 'unpaid',
  };
  assert.equal(outcome({}, number), 'unknown');
  assert.equal(outcome(data, 'SHB-20261219-0000000'), 'unknown');
  assert.equal(outcome(data, number), 'received');
  assert.equal(outcome({ ...data, method: 'online_card' }, number), 'pending');
  assert.equal(outcome({ ...data, paymentStatus: 'paid' }, number), 'paid');
  assert.equal(
    outcome({ ...data, paymentStatus: 'paid', orderStatus: 'cancelled' }, number),
    'cancelled',
  );
  assert.equal(outcome({ ...data, quote: true }, number), 'quote');
});
test('session owner is checked before handling retries or issuing confirmations', () => {
  const previous = process.env.SHABABUNA_AUTH_SECRET;
  process.env.SHABABUNA_AUTH_SECRET = crypto.randomUUID();
  try {
    const token = createSessionToken({ id: 'alice', email: 'alice@example.invalid' });
    const req = { headers: { cookie: 'shababuna_customer_session=' + token } };
    assert.throws(() => identity(req, { accountId: 'bob' }));
    assert.throws(() => identity(req, { accountId: 'alice', email: 'bob@example.invalid' }));
    assert.throws(() => identity({}, { accountId: 'alice' }));
    assert.throws(() => identity({}, { guestContext: 'invalid' }));
    const guestContext = crypto.randomUUID();
    assert.equal(
      identity({}, { guestContext }).principal,
      identity({}, { guestContext }).principal,
    );
    assert.notEqual(
      identity({}, { guestContext }).principal,
      identity(req, { accountId: 'alice' }).principal,
    );
  } finally {
    if (previous) process.env.SHABABUNA_AUTH_SECRET = previous;
    else delete process.env.SHABABUNA_AUTH_SECRET;
  }
});
test('delivery is converted at settlement precision, without catalog mark-up', () => {
  const quote = resolveShipping('LY', { hasPhysical: true, subtotalUsd: 69.99, usdToLydRate: 9 });
  assert.equal(quote.amount, 20);
  assert.equal(quote.canonicalAmount, 2.22);
  assert.equal(resolveShipping('LY', { hasPhysical: true, subtotalUsd: 70 }).amount, 0);
});

test('a tab with a changed session cannot read or overwrite the new account through a stale sync', async () => {
  const previous = process.env.SHABABUNA_AUTH_SECRET;
  process.env.SHABABUNA_AUTH_SECRET = crypto.randomUUID();
  try {
    const { default: handler } = await import('../api/customer-state.ts');
    const token = createSessionToken({ id: 'alice', email: 'alice@example.invalid' });
    for (const method of ['GET', 'POST']) {
      const req = {
        method,
        headers: { cookie: 'shababuna_customer_session=' + token, 'x-shababuna-account': 'bob' },
        body: { action: 'state', state: { wishlist: ['wrong'] } },
      };
      let result;
      await handler(req, {
        setHeader() {},
        status(code) {
          return {
            json(body) {
              result = { code, body };
            },
          };
        },
      });
      assert.deepEqual(result, {
        code: 409,
        body: { ok: false, error: 'customer_session_changed' },
      });
    }
  } finally {
    if (previous) process.env.SHABABUNA_AUTH_SECRET = previous;
    else delete process.env.SHABABUNA_AUTH_SECRET;
  }
});
test('repeat cart synchronization preserves the line identity and latest quantity', async () => {
  const { mergeCart } = await import('../src/services/sync/protocol.ts');
  const old = { ...line, quantity: 3, updatedAt: '2026-01-01T10:15:00Z' };
  const latest = { ...line, quantity: 1, lineId: 'readded', updatedAt: '2026-01-01T10:16:00Z' };
  for (const pair of [
    [old, latest],
    [latest, old],
    [latest, latest],
  ]) {
    const restored = mergeCart([pair[0]], [pair[1]]).items;
    assert.equal(restored.length, 1);
    assert.equal(restored[0].quantity, 1);
    assert.equal(restored[0].lineId, 'readded');
    assert.deepEqual(mergeCart(restored, restored).items, restored);
  }
});

test('a late intake response requires fresh proof for this request and active account', async (t) => {
  const { verifyCheckout } = await import('../src/services/checkoutRecovery.ts');
  const pending = { owner: checkoutOwner('alice'), number, requestId: crypto.randomUUID() };
  const controller = new AbortController();
  const receipt = {
    ok: true,
    orderNumber: number,
    orderStatus: 'confirmed',
    method: 'cash',
    paymentStatus: 'unpaid',
  };
  const calls = [];
  const responses = [
    new Response(null, { status: 409 }),
    Response.json({ ...receipt, orderNumber: 'SHB-20261219-0000000' }),
    Response.json(receipt),
    Response.json(receipt),
  ];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, init.credentials, init.cache, JSON.parse(init.body)]);
    return responses.shift();
  });
  assert.equal(await verifyCheckout(pending, 'bob'), 'unknown');
  assert.equal(await verifyCheckout(pending, null), 'unknown');
  assert.equal(calls.length, 0);
  assert.equal(await verifyCheckout(pending, 'alice'), 'unknown');
  assert.equal(await verifyCheckout(pending, 'alice'), 'unknown');
  assert.equal(await verifyCheckout(pending, 'alice'), 'received');
  const stale = verifyCheckout(pending, 'alice', controller.signal);
  controller.abort();
  assert.equal(await stale, 'unknown');
  assert.equal(calls.length, 4);
  for (const call of calls)
    assert.deepEqual(call, [
      '/api/checkout-verification',
      'same-origin',
      'no-store',
      { orderNumber: number, requestId: pending.requestId, accountId: 'alice' },
    ]);
});

test('address edits fail safely on account change, stale target or a full address book', async (t) => {
  const { default: handler } = await import('../api/customer-addresses.ts');
  const tokenBefore = process.env.BLOB_READ_WRITE_TOKEN;
  const secretBefore = process.env.SHABABUNA_AUTH_SECRET;
  process.env.BLOB_READ_WRITE_TOKEN = 'isolated_address_test_fixture';
  process.env.SHABABUNA_AUTH_SECRET = crypto.randomUUID();
  try {
    const cookie =
      'shababuna_customer_session=' +
      createSessionToken({ id: 'alice', email: 'alice@example.invalid' });
    const access = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      access.push([url.pathname, init.method]);
      return Response.json(
        Array.from({ length: 30 }, (_, i) => ({
          id: String(i),
          user_id: 'alice',
          is_default: i === 0,
        })),
      );
    });
    const invoke = async (user, method, id) => {
      const request = {
        method,
        headers: { cookie, 'x-shababuna-account': user },
        body: {
          action: 'save',
          id,
          address: {
            firstName: 'A',
            lastName: 'B',
            addressLine1: 'Test street',
            city: 'Tripoli',
            country: 'LY',
          },
        },
      };
      let result;
      await handler(request, {
        setHeader() {},
        status(code) {
          return {
            json(body) {
              result = [code, body.error];
            },
          };
        },
      });
      return result;
    };
    for (const method of ['POST', 'GET']) {
      assert.deepEqual(await invoke('bob', method, '0'), [409, 'customer_session_changed']);
    }
    assert.equal(access.length, 0);
    assert.deepEqual(await invoke('alice', 'POST', 'missing'), [409, 'address_not_found']);
    assert.deepEqual(await invoke('alice', 'POST', ''), [409, 'address_limit']);
    assert.deepEqual(access, Array(2).fill(['/users/alice/addresses.json', 'GET']));
  } finally {
    if (tokenBefore === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = tokenBefore;
    if (secretBefore === undefined) delete process.env.SHABABUNA_AUTH_SECRET;
    else process.env.SHABABUNA_AUTH_SECRET = secretBefore;
  }
});

test('an older receipt cannot settle an item accepted from a newer publication', async () => {
  const original = { ...line, id: 'cv-SH-PRD-1', productRevision: 7 };
  const first = await prepareCheckout([original], 'guest', ['full']);
  const revised = { ...original, productRevision: 8 };
  const next = await prepareCheckout([revised], 'guest', ['full']);
  assert.notEqual(first.requestId, next.requestId);
  assert.deepEqual(subtractConfirmed([revised], first, 'guest'), [revised]);
  assert.deepEqual(subtractConfirmed([revised], next, 'guest'), []);
});
