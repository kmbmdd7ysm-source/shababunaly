import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import submit from '../api/bank-receipt.ts';
import customerOrders from '../api/customer-orders.ts';
import guest from '../api/guest-order-access.ts';
import { setSessionCookie } from '../api/_customer-session.ts';
import { createGuestOrderToken, guestEmailHash } from '../api/_guest-order-token.ts';
import { accountPrincipal } from '../api/_store.ts';
import { invoke } from './isolated-api.mjs';

const number = 'SHB-20261220-0000123';
const email = 'buyer@example.invalid';
const receipt = {
  number,
  minor: 1251,
  currency: 'LYD',
  pixels: Buffer.from([0, 1, 0, 1, 20, 30, 40]).toString('base64'),
};

function storeMock(t, reply = () => Response.json({ version: 1, submitted: true })) {
  const config = {
    GUEST_ORDER_ACCESS_SECRET: randomBytes(32).toString('hex'),
    SHABABUNA_STORE_SECRET: randomBytes(32).toString('hex'),
    SHABABUNA_AUTH_SECRET: randomBytes(32).toString('hex'),
    CENTER_VISION_API_BASE_URL: 'https://example.invalid/api',
    SUPABASE_URL: '',
  };
  for (const [name, value] of Object.entries(config)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }
  return t.mock.method(globalThis, 'fetch', async (...args) => reply(...args)).mock;
}

async function run(body, headers = {}, method = 'POST') {
  const response = {
    status(code) {
      this.code = code;
      return this;
    },
    setHeader(k, v) {
      this[k] = v;
    },
    json(data) {
      this.data = data;
      return this;
    },
  };
  await submit(
    {
      method,
      body,
      headers: { origin: 'https://shababuna.ly', 'user-agent': randomUUID(), ...headers },
    },
    response,
  );
  assert.deepEqual(response['Cache-Control'].split(', ').sort(), ['no-store', 'private']);
  return response;
}

test('rejects unsafe receipt requests before contacting the store', async (t) => {
  const requests = storeMock(t);
  const body = { ...receipt, guestContext: randomUUID() };
  assert.equal((await run(body, {}, 'GET')).code, 405);
  assert.equal((await run(body, { origin: 'https://other.invalid' })).code, 403);
  assert.equal((await run(body, { 'content-length': '3904097' })).code, 413);
  for (const change of [
    { number: 'SHB-1' },
    { number: [number] },
    { minor: 0 },
    { minor: -100 },
    { minor: 1.2 },
    { minor: '100' },
    { minor: Number.MAX_SAFE_INTEGER + 1 },
    { minor: 2147483648 },
    { currency: 'EUR' },
    { currency: ['LYD'] },
    { pixels: [] },
    { pixels: 'a'.repeat(11) },
    { pixels: 'a'.repeat(3900001) },
    { pixels: '!!!!!!!!!!!!' },
    { pixels: 'AAEAAQAAAB==' },
    { pixels: Buffer.from([0, 2, 0, 1, 1, 2, 3]).toString('base64') },
    { pixels: Buffer.from([0, 0, 0, 1, 1, 2, 3]).toString('base64') },
    { pixels: Buffer.from([8, 1, 0, 1, 1, 2, 3]).toString('base64') },
    { pixels: Buffer.from([0, 1, 8, 1, 1, 2, 3]).toString('base64') },
  ])
    assert.equal((await run({ ...body, ...change })).code, 400, Object.keys(change)[0]);
  assert.equal(requests.callCount(), 0);
});

const bank = {
  bank: 'Test bank',
  account: 'Test account',
  identifier: 'Verified test identifier',
  currency: 'LYD',
  reference: 'Use the reference below',
  deadline: '2099-01-01T00:00:00Z',
  instructions: 'Transfer in LYD',
};
const transferOrder = {
  order_number: number,
  customer_email: email,
  payment_method: 'bank_transfer',
  payment_status: 'pending',
  order_status: 'confirmed',
  currency: 'USD',
  display_currency: 'LYD',
  subtotal: 100,
  total: 100,
  shipping_total: 0,
  display_total: 900,
  display_amount_due_now: 450,
  display_shipping_total: 0,
  display_outstanding_balance: 900,
  amount_due_now: 50,
  order_items: [{ sku: 'A', product_name: 'Test', quantity: 1, supplier: 'private' }],
  verifiedAt: '2026-03-01T15:03:21Z',
  transfer_reference: 'test-ref',
  bank: { ...bank, beneficiary: 'Test beneficiary', configuredBy: 'private' },
  bankDeadline: bank.deadline,
  bankPending: true,
  bankStatus: 'AWAITING_BANK_INSTRUCTIONS',
};

async function accessGuest(extra, method = 'POST', origin = 'https://shababuna.ly') {
  const result = await invoke(guest, {
    body: { orderNumber: number, ...extra },
    method,
    headers: { origin, 'user-agent': randomUUID() },
  });
  assert.match(result.headers['cache-control'], /no-store/);
  return result;
}

test('only the verified guest sees a transfer reference, then released instructions and public review history', async (t) => {
  const order = { ...transferOrder };
  const requests = storeMock(t, () => Response.json({ version: 1, order }));
  const { data: pending } = await accessGuest({ email: '  BUYER@EXAMPLE.INVALID ' });
  assert.equal(pending.order.bankPending, true);
  assert.equal(pending.order.bankStatus, 'AWAITING_BANK_INSTRUCTIONS');
  assert.equal(pending.order.bank, undefined);
  assert.equal(pending.order.bankReference, 'test-ref');
  assert.equal(pending.order.bankDeadline, bank.deadline);
  assert.equal(pending.order.display_outstanding_balance, 900);
  assert.deepEqual(pending.order.transfer_receipts, []);
  assert.equal(pending.order.items[0].supplier, undefined);
  assert.equal(pending.order.customer_email, undefined);
  assert.ok(pending.accessToken);
  assert.ok(pending.expiresAt);

  const accessToken = ' ' + pending.accessToken + ' ';
  order.bankPending = false;
  assert.equal((await accessGuest({ accessToken })).data.order.bank, undefined);
  const review = {
    status: 'rejected',
    minor: 45000,
    createdAt: '2026-03-01T16:30:00Z',
    reviewedAt: '2026-03-01T16:42:00Z',
    note: 'Please replace the blurred photo',
  };
  Object.assign(order, {
    bankReference: 'released-ref',
    bankStatus: 'PAYMENT_REJECTED',
    transfer_receipts: [
      { ...review, privateUrl: 'private', staffId: 'private', digest: 'private' },
    ],
    shipments: [{ status: 'READY', staffId: 'private' }, null],
  });
  const { data: released } = await accessGuest({ accessToken });
  assert.equal(released.accessToken, pending.accessToken);
  assert.equal(released.expiresAt, pending.expiresAt);
  assert.equal(released.order.bankPending, false);
  assert.equal(released.order.bankReference, 'released-ref');
  assert.deepEqual(released.order.bank, bank);
  assert.deepEqual(released.order.transfer_receipts, [review]);
  assert.deepEqual(released.order.shipments, [{ status: 'READY' }]);
  assert.doesNotMatch(JSON.stringify(released), /private|beneficiary/i);
  order.bankStatus = 'PAYMENT_EXPIRED';
  assert.equal((await accessGuest({ accessToken })).data.order.bank, undefined);
  order.bankStatus = 'AWAITING_TRANSFER';
  order.bank = null;
  assert.equal((await accessGuest({ accessToken })).data.order.bank, undefined);
  order.payment_method = 'cash';
  const { data: cash } = await accessGuest({ accessToken });
  assert.equal('bankPending' in cash.order, false);
  assert.equal('transfer_receipts' in cash.order, false);
  assert.equal(requests.callCount(), 6);
  for (const call of requests.calls) {
    assert.equal(call.arguments[0], 'https://example.invalid/api/v1/public/store/shababuna/order');
    assert.deepEqual(JSON.parse(call.arguments[1].body), { number });
  }
});

test('account history and detail return only payable fields and public receipt events, including on older snapshots', async (t) => {
  const accountId = randomUUID();
  const order = {
    ...transferOrder,
    bankPending: false,
    bankStatus: 'AWAITING_TRANSFER',
    beneficiary: 'private',
    transfer_receipts: [
      { minor: 1000, status: 'pending', objectKey: 'private', digest: 'private' },
    ],
  };
  storeMock(t, (url) =>
    Response.json(
      url.endsWith('/history')
        ? { version: 1, orders: [order], page: 1, total: 1, snapshot: 1 }
        : { version: 1, order },
    ),
  );
  const session = {
    setHeader(key, value) {
      this[key] = value;
    },
  };
  setSessionCookie(session, { id: accountId, email });
  const headers = { cookie: session['Set-Cookie'].split(';')[0] };
  const read = async (query = { number }) => {
    const reply = await invoke(customerOrders, { method: 'GET', headers, query });
    assert.equal(reply.code, 200);
    assert.match(reply.headers['cache-control'], /private, no-store/);
    assert.doesNotMatch(
      JSON.stringify(reply.data),
      /beneficiary|configuredBy|objectKey|digest|private/i,
    );
    return reply.data.orders[0];
  };
  assert.equal((await invoke(customerOrders, { method: 'GET', query: { number } })).code, 401);
  for (const query of [{}, { number }]) {
    const detail = await read(query);
    assert.deepEqual(detail.bank, bank);
    assert.deepEqual(detail.transfer_receipts, [{ minor: 1000, status: 'pending' }]);
  }
  order.transfer_receipts[0].note = 'Contact Test beneficiary';
  order.bankReference = { beneficiary: 'private' };
  const history = await read();
  assert.equal(history.transfer_receipts[0].note, undefined);
  assert.equal(history.bankReference, undefined);
  delete order.transfer_receipts[0].note;
  const account = 'LY' + '0'.repeat(23);
  order.bank = { ...bank, account, identifier: 'private' };
  assert.equal((await read()).bank.account, account);
  for (const extra of [
    { beneficiary: 'Private Holder', instructions: 'For PRIVATE  HOLDER' },
    { account: { name: 'private' } },
    { beneficiary: [] },
    { currency: 'USD' },
    { deadline: 'not-a-date' },
    { deadline: '2001-01-01T00:00:00Z' },
  ]) {
    order.bank = { ...bank, ...extra };
    assert.equal((await read()).bank, undefined);
  }
  // A paid deposit may still be topped up after its original deposit deadline.
  order.display_amount_due_now = 0;
  order.payment_status = 'partially_paid';
  order.bankStatus = 'DEPOSIT_RECEIVED';
  assert.equal((await read()).bank.account, bank.account);
  order.payment_status = 'paid';
  assert.equal((await read()).bank, undefined);
});

test('guest lookup never reveals transfer data for another owner, mismatched number or damaged upstream response', async (t) => {
  let order = { ...transferOrder };
  const requests = storeMock(t, () => Response.json({ version: 1, order }));
  assert.equal((await accessGuest({ email }, 'GET')).code, 405);
  assert.equal((await accessGuest({ email }, 'POST', 'https://other.invalid')).code, 403);
  assert.equal((await accessGuest({ orderNumber: 'invalid', email })).data.order, null);
  assert.equal(requests.callCount(), 0);
  for (const input of [
    {},
    { email: 'other@example.invalid' },
    { accessToken: createGuestOrderToken({ orderNumber: number, email: 'other@example.invalid' }) },
    { accessToken: [createGuestOrderToken({ orderNumber: number, email })] },
  ])
    assert.deepEqual((await accessGuest(input)).data, { ok: true, order: null });
  for (const changes of [
    { user_id: randomUUID() },
    { owner_kind: 'account' },
    { customer_email: '' },
  ]) {
    order = { ...transferOrder, ...changes };
    assert.deepEqual((await accessGuest({ email })).data, { ok: true, order: null });
  }
  order = { ...transferOrder, order_number: 'SHB-20261220-0000124' };
  const invalid = await accessGuest({ email });
  assert.equal(invalid.code, 503);
  assert.deepEqual(invalid.data, { ok: false, error: 'guest_order_access_unavailable' });
  order = {
    ...transferOrder,
    customer_email: '',
    customer_summary: { email },
    shipping_summary: { email: 'different@example.invalid' },
    order_items: [null],
  };
  assert.equal((await accessGuest({ email })).data.order.bankPending, true);
  delete order.customer_summary;
  order.shipping_summary = { email };
  assert.equal((await accessGuest({ email })).data.order.bankPending, true);
});

test('verified guest gets session-only details when link signing is unavailable or issuance crosses expiry', async (t) => {
  storeMock(t, () => Response.json({ version: 1, order: transferOrder }));
  process.env.GUEST_ORDER_ACCESS_SECRET = 'too-short';
  const first = await accessGuest({ email });
  process.env.GUEST_ORDER_ACCESS_SECRET = randomBytes(32).toString('hex');
  const now = Date.now();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => now + (elapsed += 31 * 60 * 1000));
  const second = await accessGuest({ email });
  for (const { data } of [first, second]) {
    assert.equal(data.order.order_number, number);
    assert.equal(data.sessionOnly, true);
    assert.equal(data.accessToken, '');
    assert.equal(data.expiresAt, null);
  }
});

test('receipt attempts are limited even for invalid requests', async (t) => {
  const requests = storeMock(t);
  const headers = { 'user-agent': randomUUID() };
  for (let i = 0; i < 8; i++) assert.equal((await run(null, headers)).code, 400);
  const limited = await run({ ...receipt, guestContext: randomUUID() }, headers);
  assert.equal(limited.code, 429);
  assert.ok(Number(limited['Retry-After']) > 0);
  assert.equal(requests.callCount(), 0);
});

test('order-bound guest link sends only verified identity and receipt fields, hiding staff data', async (t) => {
  const requests = storeMock(t, () =>
    Response.json({ version: 1, submitted: true, duplicate: true, staffNote: 'internal' }),
  );
  const accessToken = createGuestOrderToken({ orderNumber: number, email });
  const body = {
    ...receipt,
    accessToken,
    credential: { principal: 'forged' },
    email: 'other@example.invalid',
    approved: true,
  };
  assert.equal((await run({ ...body, number: 'SHB-20261220-0000124' })).code, 401);
  assert.equal((await run({ ...body, accessToken: 'forged' })).code, 401);
  const result = await run({ ...body, guestContext: randomUUID() });
  assert.equal(result.code, 200);
  assert.deepEqual(result.data, { ok: true, duplicate: true });
  assert.equal(requests.callCount(), 1);
  const [url, options] = requests.calls[0].arguments;
  assert.equal(url, 'https://example.invalid/api/v1/public/store/shababuna/bank-receipt');
  assert.equal(options.method, 'POST');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, 'Bearer ' + process.env.SHABABUNA_STORE_SECRET);
  assert.deepEqual(JSON.parse(options.body), {
    ...receipt,
    credential: { guestEmailHash: guestEmailHash(email) },
  });
});

test('signed in users cannot change account or bypass ownership via guest credentials', async (t) => {
  const requests = storeMock(t);
  const accountId = randomUUID();
  const session = {
    setHeader(k, v) {
      this[k] = v;
    },
  };
  setSessionCookie(session, { id: accountId, email });
  const headers = { cookie: session['Set-Cookie'].split(';')[0] };
  const body = {
    ...receipt,
    accessToken: createGuestOrderToken({ orderNumber: number, email }),
    guestContext: randomUUID(),
    accountId,
  };
  assert.equal((await run(body)).code, 401);
  for (const change of [
    { accountId: null },
    { accountId: randomUUID() },
    { email: 'other@example.invalid' },
  ]) {
    assert.equal((await run({ ...body, ...change }, headers)).code, 401);
  }
  assert.deepEqual((await run(body, headers)).data, { ok: true, duplicate: false });
  assert.equal(requests.callCount(), 1);
  assert.deepEqual(JSON.parse(requests.calls[0].arguments[1].body), {
    ...receipt,
    credential: { principal: accountPrincipal(accountId) },
  });
});

test('guest checkout uses a hashed context and distinguishes conflicts from uncertain delivery', async (t) => {
  const replies = [
    () => Response.json({ staffNote: 'private' }, { status: 409 }),
    () => Response.json({ version: 1, submitted: false }),
    () => Response.json({ version: 2, submitted: true }),
    () => {
      throw new Error('offline');
    },
  ];
  const requests = storeMock(t, () => replies.shift()());
  const guestContext = randomUUID();
  const body = { ...receipt, currency: 'USD', guestContext, principal: 'forged' };
  for (const status of [409, 503, 503, 503]) {
    const result = await run(body);
    assert.equal(result.code, status);
    assert.deepEqual(result.data, { ok: false });
  }
  assert.equal(requests.callCount(), 4);
  assert.deepEqual(JSON.parse(requests.calls[0].arguments[1].body), {
    ...receipt,
    currency: 'USD',
    credential: { principal: 'guest:' + createHash('sha256').update(guestContext).digest('hex') },
  });
});
