import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionToken } from '../api/_customer-session.ts';
import { accountPrincipal } from '../api/_store.ts';
import { publicationCategories } from '../api/_catalog-publication.ts';
import { products } from '../api/_store-products.ts';
import { createNativeOrder, legacyHistory, readNativeOrder } from '../api/_native-orders.ts';
import intake from '../api/order-intake.ts';
import verification from '../api/checkout-verification.ts';
import catalog from '../api/store-catalog.ts';
import {
  createOrder,
  getOrderDetails,
  lookupGuestOrder,
  normalizeOrder,
  readLocalOrders,
  writeLocalOrders,
} from '../src/services/orders.ts';
import { savePrivateSession } from '../src/services/privateSession.ts';
import {
  guestContext as browserContext,
  verifyCheckoutDetails,
  outcome,
  consumeReceipt,
  rememberCheckout,
  pendingCheckout,
} from '../src/services/checkoutRecovery.ts';
import {
  guestContext,
  invoke,
  isolate,
  isolatedStore,
  orderNumber,
  requestId,
} from './isolated-api.mjs';

const product = products.find((p) => p.retailAvailable && p.reservationAvailable && p.skus.length);
const email = 'test-buyer@example.invalid';
const item = {
  productId: product.id,
  variantId: product.id + ':' + product.skus[0],
  quantity: 2,
  priceMinor: 5000,
  purchaseMode: 'retail',
};
const shipping = {
  country: 'LY',
  displayCurrency: 'LYD',
  paymentPlan: 'half',
  customer: { email },
};
const request = {
  email,
  guestContext,
  idempotencyKey: requestId,
  channelRevision: 4,
  shipping,
  paymentMethod: 'bank_transfer',
  items: [item],
};
const transfer = {
  bankPending: true,
  bankStatus: 'AWAITING_BANK_INSTRUCTIONS',
  bankReference: orderNumber,
  bankDeadline: '2030-01-01T00:00:00.000Z',
};
const row = {
  order_number: orderNumber,
  customer_email: email,
  order_items: [{ sku: product.skus[0], quantity: 2, unit_price: 50, line_total: 100 }],
  payment_method: 'bank_transfer',
  payment_status: 'unpaid',
  order_status: 'confirmed',
  payment_plan: 'half',
  shipping_quote_required: false,
  currency: 'USD',
  display_currency: 'LYD',
  subtotal: 100,
  total: 100,
  shipping_total: 0,
  amount_due_now: 50,
  remaining_balance: 50,
  display_subtotal: 900,
  display_total: 900,
  display_shipping_total: 0,
  display_amount_due_now: 450,
  display_remaining_balance: 450,
  ...transfer,
};
const proof = { guestContext, orderNumber, requestId };
const reply = (order = row, duplicate = false) => Response.json({ version: 1, order, duplicate });
const guest = { headers: { 'x-vercel-ip-country': 'US' } };

test('checkout strips private destination fields and proof metadata on recovered submissions', async (t) => {
  const bank = {
    currency: 'LYD',
    bank: 'Sample bank',
    account: 'LY' + '0'.repeat(23),
    reference: 'Use the order number',
    instructions: 'Transfer in LYD',
    deadline: '2099-01-01T00:00:00Z',
  };
  isolate(t, isolatedStore, () =>
    reply(
      {
        ...row,
        bankStatus: 'AWAITING_TRANSFER',
        bankPending: false,
        bank: { ...bank, beneficiary: 'Private Holder', staffId: 'private', identifier: 'private' },
        transfer_receipts: [{ minor: 100, privateUrl: 'private', status: 'pending' }],
      },
      true,
    ),
  );
  const result = await invoke(intake, { body: request });
  assert.equal(result.code, 200);
  assert.deepEqual(result.data.order.bank, bank);
  assert.doesNotMatch(JSON.stringify(result.data), /private|beneficiary/i);
});

test('a guest transfer for delivery in Libya ignores IP region and client-supplied payment assertions', async (t) => {
  const calls = isolate(
    t,
    { ...isolatedStore, GUEST_ORDER_ACCESS_SECRET: crypto.randomUUID() },
    ({ path }) => (path.endsWith('/checkout') ? reply() : undefined),
  );
  const result = await invoke(intake, {
    headers: guest.headers,
    body: {
      ...request,
      email: ' TEST-BUYER@example.invalid ',
      shipping: { ...shipping, country: 'ly' },
      bank: { account: 'ignored' },
      bankPending: false,
      paymentStatus: 'paid',
      bankReference: 'client-value',
      giftCode: 'TEST',
      giftExpectedDebit: 9500,
      giftExpectedDiscount: 500,
    },
  });
  assert.equal(result.code, 201);
  assert.equal(result.data.order.bankReference, orderNumber);
  assert.equal(result.data.order.bankPending, true);
  assert.equal(result.data.order.payment_status, 'unpaid');
  assert.ok(result.data.guestAccessToken);
  assert.equal(calls.length, 1);
  const forwarded = JSON.parse(calls[0].init.body);
  assert.match(forwarded.principal, /^guest:[a-f0-9]{64}$/);
  assert.deepEqual(forwarded, {
    principal: forwarded.principal,
    email,
    requestId,
    policyVersion: 1,
    channelRevision: 4,
    currency: 'LYD',
    method: 'bank_transfer',
    plan: 'half',
    customer: { email },
    shipping,
    giftCode: 'TEST',
    giftExpectedDebit: 9500,
    giftExpectedDiscount: 500,
    items: [
      {
        sku: product.skus[0],
        slug: product.slug,
        productId: product.id,
        mode: 'retail',
        quantity: 2,
        priceMinor: 5000,
        preorder: true,
      },
    ],
  });
});

test('rejects malformed delivery countries and non-Libyan domestic tenders before checkout', async (t) => {
  const calls = isolate(t, isolatedStore);
  for (const country of ['US', 'TN', '', undefined, null, 'LY ', ['LY'], {}]) {
    const body = { ...request, shipping: { ...shipping, country } };
    await assert.rejects(
      createNativeOrder({ headers: { 'x-vercel-ip-country': 'LY' } }, body),
      /invalid_country/,
    );
  }
  for (const paymentMethod of ['cash', 'cash_deposit', 'gift']) {
    await assert.rejects(
      createNativeOrder(guest, {
        ...request,
        paymentMethod,
        shipping: { ...shipping, country: 'IT' },
      }),
      /invalid_country/,
    );
  }
  for (const paymentMethod of [null, ['bank_transfer'], {}])
    await assert.rejects(createNativeOrder(guest, { ...request, paymentMethod }), /invalid_order/);
  for (const changes of [
    { accountId: 'different' },
    { guestContext: '' },
    { items: null },
    { items: [] },
    { items: Array(51).fill(item) },
    { items: [{ ...item, productId: 'missing' }] },
    { items: [{ ...item, variantId: 'unknown' }] },
    { items: [{ ...item, purchaseMode: 'unknown' }] },
    { items: [{ ...item, quantity: 1.1 }] },
    { items: [{ ...item, priceMinor: null }] },
  ])
    await assert.rejects(
      createNativeOrder(guest, { ...request, ...changes }),
      /invalid_(owner|product|items)/,
    );
  assert.equal(calls.length, 0);
});

test('signed wholesale uses the verified account, explicit fulfilment mode, policy, method and plan', async (t) => {
  const calls = isolate(t, { ...isolatedStore, SHABABUNA_AUTH_SECRET: crypto.randomUUID() }, () =>
    reply(row, true),
  );
  const accountId = 'test-account';
  const headers = {
    cookie: 'shababuna_customer_session=' + createSessionToken({ id: accountId, email }),
  };
  const body = {
    ...request,
    accountId,
    policyVersion: 12,
    items: [{ ...item, purchaseMode: 'wholesale', preorder: false }],
  };
  const result = await invoke(intake, { headers, body });
  assert.equal(result.code, 200);
  assert.equal(result.data.duplicate, true);
  assert.equal(result.data.guestAccessToken, null);
  const data = JSON.parse(calls[0].init.body);
  assert.equal(data.principal, accountPrincipal(accountId));
  assert.equal(data.method, 'bank_transfer');
  assert.equal(data.plan, 'half');
  assert.equal(data.items[0].mode, 'wholesale');
  assert.equal(data.items[0].preorder, false);
  assert.equal(data.policyVersion, 12);
  assert.equal(
    (await invoke(intake, { headers, body: { ...body, email: 'different@example.invalid' } })).code,
    400,
  );
  assert.equal(calls.length, 1);
});

test('international quotes remain payable only after the shipping amount is known', async (t) => {
  const calls = isolate(t, isolatedStore, () =>
    reply({
      ...row,
      payment_method: 'pending',
      payment_plan: 'pending_shipping_quote',
      shipping_quote_required: true,
    }),
  );
  const body = {
    ...request,
    paymentMethod: 'pending',
    shipping: { ...shipping, country: 'tn', paymentPlan: 'pending_shipping_quote' },
  };
  const result = await createNativeOrder(guest, body);
  assert.equal(result.order.shipping_quote_required, true);
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.method, 'pending');
  assert.equal(sent.plan, 'pending_shipping_quote');
  assert.equal(sent.shipping.country, 'TN');
});

test('never confirms an unverifiable order or a mismatched owner', async (t) => {
  const replies = [
    reply({ ...row, customer_email: 'other@example.invalid' }),
    reply(row, 1),
    reply({ ...row, display_total: -1 }),
    reply({ ...row, order_items: [] }),
    reply({ ...row, display_currency: 'EUR' }),
  ];
  const calls = isolate(t, isolatedStore, () => replies.shift());
  for (const emailValue of [undefined, email, email, email, email]) {
    await assert.rejects(
      createNativeOrder(guest, { ...request, email: emailValue }),
      /invalid_store_response/,
    );
  }
  assert.equal(calls.length, 5);
});

test('return verification withholds a historical name even when repeated in the reference', async (t) => {
  isolate(t, isolatedStore, () =>
    reply({
      ...row,
      bank: { beneficiary: 'Private Holder' },
      bankReference: 'PRIVATE  HOLDER',
      transfer_reference: 'For Private Holder',
      bankStatus: 'Private Holder',
    }),
  );
  const current = await invoke(verification, { body: proof });
  assert.equal(current.code, 200);
  assert.equal(current.data.bankReference, orderNumber);
  assert.doesNotMatch(JSON.stringify(current.data), /holder|private|beneficiary/i);
});

test('return verification checks the exact owner and request, exposing only status and reference', async (t) => {
  const replies = [
    reply(),
    reply({
      ...row,
      bank: { account: 'private' },
      bankPending: false,
      bankReference: null,
      transfer_reference: 'LEGACY',
      bankStatus: undefined,
    }),
    reply({ ...row, bankReference: null, transfer_reference: {} }),
    reply({ ...row, payment_method: 'cash' }),
    reply(null),
    reply({ ...row, order_number: 'SHB-20261023-0000012' }),
  ];
  const calls = isolate(t, isolatedStore, ({ path }) =>
    path.endsWith('/order') ? replies.shift() : undefined,
  );
  const verify = (body = proof) => invoke(verification, { body });
  assert.equal((await invoke(verification, { method: 'GET' })).code, 405);
  for (const body of [
    {},
    { ...proof, orderNumber: 'invalid' },
    { ...proof, requestId: 123 },
    { ...proof, requestId: ' ' },
    { ...proof, orderNumber: [orderNumber] },
  ])
    assert.equal((await verify(body)).code, 400);
  assert.equal((await verify({ ...proof, guestContext: 'invalid' })).code, 503);
  assert.equal(calls.length, 0);
  const current = await verify();
  assert.equal(current.headers['cache-control'], 'private, no-store');
  assert.deepEqual(current.data, {
    ok: true,
    orderNumber,
    method: 'bank_transfer',
    orderStatus: 'confirmed',
    paymentStatus: 'unpaid',
    plan: 'half',
    quote: false,
    bankPending: true,
    bankReference: orderNumber,
    bankStatus: transfer.bankStatus,
  });
  const first = JSON.parse(calls[0].init.body);
  assert.deepEqual(first, { number: orderNumber, requestId, principal: first.principal });
  assert.match(first.principal, /^guest:[a-f0-9]{64}$/);
  const legacy = await verify();
  assert.equal(legacy.data.bankReference, 'LEGACY');
  assert.equal(legacy.data.bankPending, false);
  assert.doesNotMatch(JSON.stringify(legacy.data), /private|account/);
  assert.equal((await verify()).data.bankReference, orderNumber);
  assert.equal('bankReference' in (await verify()).data, false);
  assert.equal((await verify()).code, 404);
  assert.equal((await verify()).code, 503);
});

test('public catalog discloses supported bank options without destination details or arbitrary fields', async (t) => {
  const capabilities = {
    cart: true,
    checkout: true,
    bankTransfer: true,
    bankRequests: true,
    cod: true,
    bankCurrency: 'LYD',
    bankConfiguredKinds: ['ready', 'reservation', 'private', { account: 'private' }],
    bankKinds: ['custom', 'ready', 'wholesale', 'gift', 'private', 'international'],
    bankDepositPercent: 100,
    channelRevision: 12,
    account: 'private',
    beneficiary: 'private',
    bank: { instructions: 'private' },
  };
  const results = [
    { variants: [], capabilities },
    {
      variants: [],
      capabilities: {
        ...capabilities,
        bankDepositPercent: null,
        bankCurrency: 'private',
        bankKinds: { account: 'private' },
        bankConfiguredKinds: undefined,
        channelRevision: 'private',
      },
    },
    { variants: [], capabilities: { bankCurrency: 'USD', bankRequests: true } },
    { variants: null },
  ];
  const calls = isolate(t, isolatedStore, ({ path }) =>
    path.endsWith('/catalog') ? Response.json({ version: 1, ...results.shift() }) : undefined,
  );
  const get = () => invoke(catalog, { method: 'GET' });
  assert.equal((await invoke(catalog)).code, 405);
  const result = await get();
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.doesNotMatch(JSON.stringify(result.data), /private/);
  const flags = result.data.capabilities;
  assert.deepEqual(flags.bankKinds, ['custom', 'ready', 'wholesale', 'gift']);
  assert.deepEqual(flags.bankConfiguredKinds, ['ready', 'reservation']);
  assert.equal(flags.bankTransfer, true);
  assert.equal(flags.bankCurrency, 'LYD');
  assert.equal(flags.bankDepositPercent, 100);
  assert.equal(flags.cod, true);
  assert.equal(flags.onlinePayment, false);
  assert.equal(flags.channelRevision, 12);
  const missing = (await get()).data.capabilities;
  assert.doesNotMatch(JSON.stringify(missing), /private/);
  assert.equal(missing.bankCurrency, null);
  assert.equal(missing.bankDepositPercent, 50);
  assert.deepEqual(missing.bankKinds, []);
  assert.equal((await get()).data.capabilities.bankCurrency, 'USD');
  assert.equal((await get()).code, 503);
  delete process.env.SHABABUNA_STORE_SECRET;
  assert.deepEqual((await get()).data, { ok: false, configured: false });
  assert.equal(calls.length, 4);
});

test('legacy lookup cannot expose a different owner on an absent current order', async (t) => {
  const old = 'SHB-20261023-0000002';
  const token = 'isolated_order_test_store';
  const calls = isolate(t, { ...isolatedStore, BLOB_READ_WRITE_TOKEN: token }, ({ host, path }) => {
    if (host === 'center.invalid') return reply(null);
    if (path === '/users/test-user/orders.json') return Response.json([old, orderNumber]);
    if (path.endsWith('/' + old + '.json'))
      return Response.json({ order_number: old, user_id: 'another-user' });
    if (path.endsWith('/' + orderNumber + '.json')) return new Response(null, { status: 404 });
  });
  assert.equal(await readNativeOrder(null), null);
  assert.equal(calls.length, 0);
  assert.equal(await readNativeOrder(orderNumber), null);
  const history = await legacyHistory('test-user', 1);
  assert.deepEqual(history, { orders: [], snapshot: 2, page: 1, total: 2, unavailable: 2 });
  delete process.env.SHABABUNA_STORE_SECRET;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  assert.equal(await readNativeOrder(orderNumber), null);
});

test('normalization retains only genuine bank state, reference, deadline and amounts including on guest refresh', async (t) => {
  const previous = normalizeOrder({ bankPending: 'true', transfer_reference: ' LEGACY ' });
  assert.equal(previous.bankPending, false);
  assert.equal(previous.bankReference, 'LEGACY');
  const responses = [
    Response.json({ order: { ...transfer, orderNumber, email }, accessToken: 'renewed' }),
    Response.json({ ok: true, status: 'CONFIRMED', paymentStatus: 'PENDING' }),
  ];
  const calls = t.mock.method(globalThis, 'fetch', async () => responses.shift()).mock;
  const result = await getOrderDetails({ orderNumber, accessToken: 'private' });
  assert.equal(result.state, 'success');
  assert.equal(result.accessToken, 'renewed');
  assert.equal(result.order.centerVisionSynced, true);
  for (const [key, value] of Object.entries(transfer)) assert.equal(result.order[key], value);
  assert.deepEqual(
    calls.calls.map((c) => c.arguments[0]),
    ['/api/guest-order-access', '/api/center-vision-order-lookup'],
  );
});

test('raw bank instructions are never persisted by the disabled local order path', async () => {
  const data = { ...row, orderNumber, email, bank: { account: 'private' }, items: row.order_items };
  assert.deepEqual(readLocalOrders(), { orders: [], error: null });
  assert.equal(writeLocalOrders([data]).error.message, 'local_order_storage_disabled');
  const draft = await createOrder(data, { cloud: false });
  assert.equal(draft.source, 'local');
  assert.equal(draft.order.syncState, 'local-only');
  assert.equal(draft.warning, 'local_storage_issue');
  assert.equal(sessionStorage.length, 0);
  assert.equal(localStorage.length, 0);
});

test('unavailable or malformed checkout and guest responses preserve a retry without a local success', async (t) => {
  const input = {
    orderNumber,
    email,
    items: [{ type: 'product', id: 'unit', quantity: 1, price: 10 }],
  };
  const responses = [
    Response.json({ order: { ...row, order_items: [] } }),
    Response.json({}),
    new Response(null, { status: 409 }),
    new Response(null, { status: 400 }),
    new Response(null, { status: 500 }),
  ];
  const calls = t.mock.method(globalThis, 'fetch', async () => responses.shift()).mock;
  await assert.rejects(createOrder(null), /invalid_order/);
  for (let i = 0; i < 3; i++)
    await assert.rejects(createOrder(input), /cloud_order_creation_failed/);
  assert.equal((await lookupGuestOrder(orderNumber, email)).state, 'invalid');
  assert.equal((await lookupGuestOrder(orderNumber, email)).state, 'error');
  assert.equal((await lookupGuestOrder(orderNumber)).state, 'invalid');
  assert.equal(calls.callCount(), 5);
  assert.equal(sessionStorage.length, 0);
});

test('aborted or unverified returns never pass bank instructions to checkout', async (t) => {
  const pending = { owner: 'user:test', requestId, number: orderNumber };
  const replies = [
    Promise.reject(new Error('offline')),
    Response.json({
      ok: true,
      orderNumber,
      method: 'bank_transfer',
      orderStatus: 'confirmed',
      paymentStatus: 'pending',
      bankPending: true,
    }),
  ];
  t.mock.method(globalThis, 'fetch', async () => replies.shift());
  assert.deepEqual(await verifyCheckoutDetails(pending, 'test'), { state: 'unknown' });
  assert.deepEqual(await verifyCheckoutDetails(pending, 'test'), {
    state: 'received',
    bank: { bankPending: true, bankReference: orderNumber, bankStatus: '' },
  });
});

test('legacy conversion still repairs stale USD labels but respects an explicit mixed tender allocation', () => {
  const historical = {
    display_currency: 'LYD',
    currency: 'USD',
    subtotal: 100,
    display_subtotal: 900,
    amount_due_now: 100,
    display_amount_due_now: 100,
  };
  assert.equal(normalizeOrder(historical).displayAmountDueNow, 900);
  assert.equal(
    normalizeOrder({ ...historical, giftExpectedDebit: 80000 }).displayAmountDueNow,
    100,
  );
  assert.equal(normalizeOrder({ ...historical, gift: { debit: 80000 } }).displayAmountDueNow, 100);
});

test('recovery distinguishes a pending deposit from a refunded, cancelled or unknown transfer', () => {
  const basis = {
    ok: true,
    orderNumber,
    orderStatus: 'awaiting_payment',
    paymentStatus: 'unpaid',
    method: 'bank_transfer',
    plan: 'half',
  };
  for (const [fields, expected] of [
    [{}, 'deposit'],
    [{ orderStatus: 'confirmed' }, 'received'],
    [{ orderStatus: 'pending' }, 'unknown'],
    [{ orderStatus: 'confirmed', paymentStatus: 'partially_paid' }, 'received'],
    [{ paymentStatus: 'processing' }, 'processing'],
    [{ paymentStatus: 'cancelled' }, 'cancelled'],
    [{ paymentStatus: 'refunded' }, 'unknown'],
    [{ paymentStatus: 'partially_refunded' }, 'unknown'],
    [{ paymentStatus: 'unrecognized' }, 'unknown'],
    [{ paymentStatus: 'paid' }, 'paid'],
  ])
    assert.equal(outcome({ ...basis, ...fields }, orderNumber), expected);
  assert.equal(normalizeOrder({ bankStatus: 'AWAITING_BANK_INSTRUCTIONS' }).bankPending, true);
});

test('malformed receipt recovery cannot clear an intact bag or cross user scopes', async () => {
  const lines = [item],
    snap = { owner: 'guest', requestId, lines: [] };
  assert.throws(() => rememberCheckout(snap, 'bad'), /invalid_receipt_reference/);
  for (const [owner, data, reference] of [
    ['user:other', snap, orderNumber],
    ['guest', { ...snap, requestId: '' }, orderNumber],
    ['guest', snap, 'bad'],
  ])
    assert.equal(consumeReceipt(lines, owner, data, reference), lines);
  assert.equal(await pendingCheckout('guest'), null);
  assert.equal(await pendingCheckout('user:other'), null);
  assert.equal(localStorage.length, 0);
});

test('bank availability stays independent of card configuration and provider readiness', async (t) => {
  isolate(t, isolatedStore, () =>
    Response.json({
      version: 1,
      variants: [],
      capabilities: {
        cart: true,
        checkout: true,
        onlinePayment: true,
        bankTransfer: true,
        bankRequests: true,
        bankKinds: ['ready'],
      },
    }),
  );
  const inspect = async (expected) => {
    const reply = await invoke(catalog, { method: 'GET' });
    assert.equal(reply.code, 200);
    assert.equal(reply.data.capabilities.bankTransfer, true);
    assert.equal(reply.data.capabilities.bankRequests, true);
    assert.deepEqual(reply.data.capabilities.onlineMethods, expected);
    assert.equal(reply.data.capabilities.onlinePayment, expected.length > 0);
  };
  await inspect([]);
  process.env.SHABABUNA_PROVIDER_READY = 'true';
  await inspect([]);
  process.env.SHABABUNA_PAYMENT_CALLBACKS_ENABLED = 'true';
  await inspect([]);
  Object.assign(process.env, {
    PAYMENTS_SESSION_URL: 'https://payments.invalid/session',
    PAYMENTS_SECRET_KEY: crypto.randomUUID(),
    PAYMENTS_WEBHOOK_SECRET: crypto.randomUUID(),
    PAYMENTS_RETRIEVE_URL: 'https://payments.invalid/status',
  });
  await inspect([]);
  process.env.PAYMENTS_REFUND_URL = 'https://payments.invalid/refunds';
  await inspect(['online_card']);
});

test('a guest lookup outage does not upgrade stale order information into a verified payment', async (t) => {
  const results = [
    () =>
      Response.json({
        order: {
          ...transfer,
          orderNumber,
          email,
          paymentMethod: 'bank_transfer',
          paymentStatus: 'pending',
        },
      }),
    () => {
      throw Error('status offline');
    },
    () => {
      throw Error('guest lookup offline');
    },
  ];
  t.mock.method(globalThis, 'fetch', async () => results.shift()());
  const stale = await lookupGuestOrder(orderNumber, email);
  assert.equal(stale.order.centerVisionSynced, false);
  assert.equal(stale.order.paymentStatus, 'pending');
  assert.equal(stale.order.bankPending, true);
  const unavailable = await lookupGuestOrder(orderNumber, email);
  assert.equal(unavailable.state, 'error');
  assert.equal(unavailable.order, null);
  assert.equal(unavailable.accessToken, '');
});

test('only the original tab and scope can restore a valid checkout snapshot', async (t) => {
  t.after(() => sessionStorage.clear());
  const guest = browserContext();
  assert.ok(guest);
  assert.equal(browserContext(), guest);
  const snapshot = { owner: 'guest', requestId, lines: [] };
  await rememberCheckout(snapshot, orderNumber);
  assert.deepEqual(await pendingCheckout('guest'), { ...snapshot, number: orderNumber });
  assert.equal(await pendingCheckout('user:account'), null);
  const key = 'shababuna-return:guest';
  assert.doesNotMatch(sessionStorage.getItem(key), /SHB-|requestId/);
  for (const invalid of [
    'not-json',
    JSON.stringify({ ...snapshot, number: 'bad' }),
    JSON.stringify({ ...snapshot, number: orderNumber, lines: null }),
    JSON.stringify({ ...snapshot, owner: 'user:account', number: orderNumber }),
  ]) {
    await savePrivateSession(key, invalid);
    assert.equal(await pendingCheckout('guest'), null);
  }
  sessionStorage.clear();
  assert.notEqual(browserContext(), guest);
});

const currentPublication = {
  slug: 'court-shirt',
  sku: 'SH-COURT-L',
  product: {
    id: 'cv-SH-PRD-2026',
    revision: 11,
    name: { en: 'Court shirt', ar: 'قميص الملعب' },
    description: { en: 'Training jersey', ar: 'قميص التمرين' },
    category: 'clothing',
    subcategory: 'practice-jerseys',
    brand: 'Shababuna',
    image: '/images/products/court.webp',
  },
  size: 'L',
  color: 'Black',
  colorHex: '#000000',
  colorName: { en: 'Black', ar: 'أسود' },
  available: 4,
  preorder: false,
  price: 69.99,
  minimum: null,
  wholesale: null,
};

test('a malformed size hides its entire edition regardless of order, then a corrected feed restores it', async (t) => {
  const sibling = { ...currentPublication, size: 'M', sku: 'SH-COURT-M' };
  const other = {
    ...currentPublication,
    slug: 'practice-top',
    sku: 'SH-PRACTICE-L',
    product: { ...currentPublication.product, id: 'cv-PRACTICE' },
  };
  const malformed = [
    { size: '' },
    { color: 'White' },
    { colorName: null },
    { colorHex: '#xyzxyz' },
    { sku: 'SH COURT-M' },
    { price: '69.99' },
    { price: 69.999 },
    { price: Number.MAX_SAFE_INTEGER },
    { sharedStock: true },
    { displayOnly: true },
    ...[
      { revision: 0 },
      { revision: 1.5 },
      { id: 'missing-prefix' },
      { subcategory: 'in-court' },
      { image: '/images/products/../private.webp' },
      { name: { en: '123', ar: 'قميص' } },
      { description: { en: 'Training jersey', ar: 'قميص'.repeat(301) } },
    ].map((patch) => ({ product: { ...sibling.product, ...patch } })),
  ];
  let variants;
  isolate(t, isolatedStore, ({ path }) =>
    path.endsWith('/catalog') ? Response.json({ version: 1, variants }) : undefined,
  );
  const get = () => invoke(catalog, { method: 'GET' });
  for (const patch of malformed) {
    const bad = { ...sibling, ...patch };
    for (const edition of [
      [bad, currentPublication],
      [currentPublication, bad],
    ]) {
      variants = [...edition, other];
      const result = await get();
      assert.equal(result.code, 200);
      assert.deepEqual(result.data.variants, [other]);
    }
  }
  variants = [currentPublication, { ...sibling, price: 69.999 }];
  const rejected = await get();
  assert.equal(rejected.code, 503);
  assert.deepEqual(rejected.data, { ok: false });
  variants = [currentPublication, sibling];
  assert.deepEqual((await get()).data.variants, [currentPublication, sibling]);
});

test('an unexpected category lookup failure cannot publish a partial catalog revision', async (t) => {
  const preview = { slug: 'other-shirt', sku: 'OTHER-M', price: 18, available: 2 };
  isolate(t, isolatedStore, () =>
    Response.json({
      version: 1,
      revision: 'd'.repeat(64),
      variants: [preview, currentPublication],
    }),
  );
  const lookup = t.mock.method(publicationCategories, 'get', () => {
    throw new Error('category_lookup_unavailable');
  });
  const failed = await invoke(catalog, { method: 'GET' });
  assert.equal(failed.code, 503);
  assert.deepEqual(failed.data, { ok: false });
  assert.equal(failed.headers['cache-control'], 'no-store');
  lookup.mock.restore();
  const recovered = await invoke(catalog, { method: 'GET' });
  assert.equal(recovered.code, 200);
  assert.deepEqual(recovered.data.variants, [preview, currentPublication]);
  assert.equal(recovered.data.revision, 'd'.repeat(64));
});

test('signed catalog lookup only returns approved merchandising fields and lightweight committed revisions', async (t) => {
  const revision = 'a'.repeat(64);
  const bad = {
    ...currentPublication,
    product: { ...currentPublication.product, image: '/private/account.webp' },
  };
  const revisions = [revision, 123, 'bad'];
  const rows = [
    {
      revision,
      variants: [
        {
          ...currentPublication,
          cost: 25,
          attributes: { bank: 'private' },
          warehouse: 'internal',
          colorName: { ...currentPublication.colorName, private: true },
          product: {
            ...currentPublication.product,
            cost: 25,
            orders: ['private'],
            name: { ...currentPublication.product.name, private: true },
          },
        },
      ],
    },
    { revision: 'wrong', variants: [] },
    ...[
      bad,
      { ...currentPublication, product: { ...currentPublication.product, category: 'unknown' } },
      { ...currentPublication, product: { ...currentPublication.product, stage: 'DRAFT' } },
      {
        ...currentPublication,
        product: { ...currentPublication.product, name: { en: 'Shoe', ar: 'English' } },
      },
      { ...currentPublication, product: { ...currentPublication.product, brand: null } },
    ].map((variant) => ({ revision, variants: [variant] })),
  ];
  const calls = isolate(t, isolatedStore, ({ path }) =>
    path.endsWith('/catalog-revision')
      ? Response.json({ version: 1, revision: revisions.shift(), variants: [bad] })
      : Response.json({ version: 1, ...rows.shift() }),
  );
  const get = (query = {}) => invoke(catalog, { method: 'GET', query });
  const live = await get();
  assert.equal(live.code, 200);
  assert.deepEqual(live.data.variants, [currentPublication]);
  assert.equal(live.data.revision, revision);
  const probe = await get({ revision: '1' });
  assert.equal(probe.headers['cache-control'], 'no-store');
  assert.deepEqual(probe.data, { ok: true, revision });
  assert.equal(calls[1].init.body, '{}');
  for (let i = 0; i < 2; i++) assert.equal((await get({ revision: '1' })).code, 503);
  assert.equal((await get()).data.revision, undefined);
  for (let i = 0; i < 5; i++) assert.equal((await get()).code, 503);
});

test('a dynamic checkout sends identity, exact expected cents and revision to the locked pricing operation and allows replay without pre-fetching a new listing', async (t) => {
  const { sku, slug, product: published } = currentPublication;
  const dynamic = {
    ...item,
    productId: published.id,
    productRevision: published.revision,
    slug,
    variantId: published.id + ':' + sku,
    quantity: 1,
    priceMinor: 6999,
    preorder: false,
  };
  const body = {
    ...request,
    items: [dynamic],
    paymentMethod: 'cash',
    shipping: { ...shipping, paymentPlan: 'full' },
  };
  const posted = {
    ...row,
    order_items: [{ sku, quantity: 1, unit_price: 69.99, line_total: 69.99 }],
    payment_method: 'cash',
    order_status: 'received',
  };
  const responses = [
    reply(posted),
    reply(posted, true),
    new Response(null, { status: 409 }),
    new Response(null, { status: 503 }),
  ];
  const calls = isolate(t, isolatedStore, ({ path }) =>
    path.endsWith('/checkout') ? responses.shift() : undefined,
  );
  for (const patch of [
    { productId: 1 },
    { productId: 'cv-..:' },
    { slug: null },
    { slug: 'x'.repeat(161) },
    { slug: '../secret' },
    { variantId: null },
    { variantId: 'cv-other:' + sku },
    { productRevision: 0 },
    { productRevision: '1' },
    { variantId: published.id + ':BAD SKU' },
    { slug: product.slug },
    { variantId: published.id + ':' + product.skus[0] },
  ]) {
    await assert.rejects(
      createNativeOrder(guest, { ...body, items: [{ ...dynamic, ...patch }] }),
      /invalid_product/,
    );
  }
  assert.equal(calls.length, 0);
  const post = (items) => createNativeOrder(guest, { ...body, items });
  assert.equal((await post(body.items)).duplicate, false);
  assert.equal((await post(body.items)).duplicate, true);
  assert.equal(calls[0].init.body, calls[1].init.body);
  assert.deepEqual(JSON.parse(calls[0].init.body).items, [
    {
      sku,
      slug,
      productId: published.id,
      productRevision: 11,
      quantity: 1,
      mode: 'retail',
      priceMinor: 6999,
      preorder: false,
    },
  ]);
  await assert.rejects(post([{ ...dynamic, priceMinor: 1 }]), /order_conflict/);
  await assert.rejects(post(body.items), /store_unavailable/);
});

test('managed catalog echoes only complete and matching readback identities from the signed channel', async (t) => {
  const source = currentPublication.product;
  const linked = {
    ...currentPublication,
    productId: source.id,
    variantId: source.id + ':' + currentPublication.sku,
    productRevision: source.revision,
  };
  const other = { slug: 'active', sku: 'ITEM-M', price: 15, preorder: true, available: null };
  let row = linked;
  isolate(t, isolatedStore, () => Response.json({ version: 1, variants: [other, row] }));
  const fetchRows = async () => (await invoke(catalog, { method: 'GET' })).data.variants;
  assert.deepEqual(await fetchRows(), [other, linked]);
  for (const patch of [
    { productId: 'cv-other' },
    { variantId: 'cv-other:S' },
    { productRevision: 0 },
    { productRevision: undefined },
  ]) {
    row = { ...linked, ...patch };
    assert.deepEqual(await fetchRows(), [other]);
  }
  row = currentPublication;
  assert.deepEqual(await fetchRows(), [other, currentPublication]);
});
