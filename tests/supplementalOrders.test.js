import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createIdempotencyKey,
  createOrder,
  getMyOrders,
  getOrderDetails,
  lookupGuestOrder,
  normalizeOrder,
  readLocalOrders,
  writeLocalOrders,
} from '../src/services/orders.ts';
import { formatMoney, getAccessibleMoneyLabel, Money } from '../src/services/money.ts';
import { mergeIdLists, mutationId } from '../src/services/sync/protocol.ts';
import { resolveChanges, saveChanges } from '../src/services/sync/resolveChanges.ts';
import * as state from '../src/services/sync/cloudState.ts';
import * as preferences from '../src/services/commercePreferences.ts';
import { fetchPublicShippingRates, fetchUsdToLydRate } from '../src/services/commerceSettings.ts';
import { fetchSiteContent } from '../src/services/siteContent.ts';
import * as db from '../src/services/supabase.ts';
import { requestRetry } from '../src/services/requestRetry.ts';
import { submitPublicQuote } from '../src/services/publicQuotes.ts';
import { browserServices } from './api-fixtures/browser-services.mjs';

const [forms, returns, special] = await browserServices('formspree', 'returns', 'specialRequests');

const number = 'SHB-20261221-0000007';
const email = 'test-buyer@example.invalid';
const owner = 'sample-account';
const key = '860dcc09-adc8-4e40-9b01-04d6f0550b57';
const order = {
  orderNumber: number,
  email,
  idempotencyKey: key,
  paymentMethod: 'bank_transfer',
  items: [{ id: 'kit', sku: 'L', quantity: 2, unitPrice: 25, purchaseMode: '  ' }],
};
function replace(t, name, value) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, name, prior);
    else delete globalThis[name];
  });
}
function memory(t, name) {
  const entries = new Map();
  replace(t, name, {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: (key) => entries.delete(key),
  });
  return entries;
}

// Every expected request is consumed in order. Unexpected calls fail even
// when the service would normally recover from a transport failure.
function exchange(t, ...queue) {
  const requests = [];
  const failures = [];
  t.mock.method(globalThis, 'fetch', async (target, init = {}) => {
    const url = new URL(target instanceof Request ? target.url : target, 'https://shop.invalid');
    const record = {
      url,
      method: init.method || 'GET',
      headers: new Headers(init.headers),
      credentials: init.credentials,
      cache: init.cache,
      signal: init.signal,
      body: init.body ? JSON.parse(String(init.body)) : null,
    };
    requests.push(record);
    const plan = queue.shift();
    try {
      assert.ok(plan, 'unplanned request ' + url.pathname);
      const [method, path, reply] = plan;
      assert.equal(record.method, method);
      assert.equal(url.origin + url.pathname, new URL(path, 'https://shop.invalid').href);
      return reply instanceof Response ? reply : Response.json(reply);
    } catch (e) {
      failures.push(e.message);
      throw e;
    }
  });
  t.after(() => {
    assert.deepEqual(failures, []);
    assert.deepEqual(
      queue.map((r) => r[1]),
      [],
    );
  });
  return requests;
}

test('disabled order storage never consults legacy sessions or persists an offline draft', async (t) => {
  const touched = [];
  replace(t, 'sessionStorage', {
    getItem: (key) => touched.push(key),
    setItem: (key) => touched.push(key),
    removeItem: (key) => touched.push(key),
  });
  exchange(t);
  assert.deepEqual(readLocalOrders(), { orders: [], error: null });
  const write = writeLocalOrders([order]);
  assert.equal(write.ok, false);
  assert.equal(write.error.message, 'local_order_storage_disabled');
  const local = await createOrder(order, { cloud: false });
  assert.equal(local.source, 'local');
  assert.equal(local.warning, 'local_storage_issue');
  assert.equal(local.order.syncState, 'local-only');
  assert.equal(local.order.idempotencyKey, key);
  assert.deepEqual(touched, []);
});
test('clients without UUID support still produce distinct local operation IDs', (t) => {
  replace(t, 'crypto', {});
  const first = createIdempotencyKey();
  assert.match(first, /^local-\d+-/);
  assert.notEqual(createIdempotencyKey(), first);
  assert.match(mutationId(), /^m-\d+-/);
  const empty = normalizeOrder();
  assert.equal(empty.currency, 'USD');
  assert.deepEqual(empty.items, []);
  assert.equal(empty.syncState, 'local-only');
});

test('legacy receipts can recover their exchange rate from the original shipping price', () => {
  const receipt = normalizeOrder({
    currency: 'USD',
    display_currency: 'LYD',
    subtotal: 25,
    shipping_total: 5,
    shipping_rate: { original_amount: 45 },
    bankStatus: null,
    amount_due_now: 30,
    total: 30,
    items: [
      {
        productId: 'kit',
        sku: 'L',
        name: { ar: 'قميص' },
        quantity: 1,
        unit_price: 20,
        line_total: 20,
      },
      { product_id: 'sock', sku: 'M', name: {}, quantity: 0, unit_price: 5 },
    ],
  });
  assert.equal(receipt.bankStatus, '');
  assert.equal(receipt.displaySubtotal, 225);
  assert.equal(receipt.displayShippingTotal, 45);
  assert.equal(receipt.displayAmountDueNow, 270);
  assert.equal(receipt.total, 30);
  const [shirt, socks] = receipt.items;
  assert.deepEqual(
    [shirt.variantId, shirt.name, shirt.displayUnitPrice, shirt.displayLineTotal],
    ['kit:L', 'قميص', 180, 180],
  );
  assert.deepEqual(
    [socks.variantId, socks.name, socks.quantity, socks.lineTotal],
    ['sock:M', '', 1, 5],
  );
});

test('confirmed cloud orders use the durable server reference and preserve the original retry key', async (t) => {
  const calls = exchange(t, [
    'POST',
    '/api/order-intake',
    {
      order: {
        order_number: number,
        customer_email: email,
        order_items: [{ product_id: 'kit', sku: 'L', quantity: 2, unit_price: 25, line_total: 50 }],
        payment_status: 'pending',
      },
      duplicate: true,
    },
  ]);
  const result = await createOrder({ ...order, userId: owner });
  assert.equal(result.source, 'cloud');
  assert.equal(result.order.orderNumber, number);
  assert.equal(result.order.idempotencyKey, key);
  assert.equal(result.order.syncState, 'synced');
  assert.equal(result.duplicate, true);
  assert.equal(result.order.paymentStatus, 'pending');
  assert.equal(calls[0].credentials, 'same-origin');
  assert.equal(calls[0].body.accountId, owner);
  assert.deepEqual(calls[0].body.items, [
    {
      productId: 'kit',
      variantId: 'kit:L',
      quantity: 2,
      priceMinor: 2500,
      preorder: false,
      registrationId: null,
      purchaseMode: 'retail',
    },
  ]);
});

const history = {
  user_id: owner,
  customer_email: email,
  order_number: number,
  order_status: 'confirmed',
  payment_status: 'partially_paid',
  fulfillment_status: 'processing',
};
const lookup = '/api/center-vision-order-lookup';
for (const [label, reply] of [
  ['negative verification', { ok: false, status: 'DELIVERED', paymentStatus: 'PAID' }],
  ['empty verification', { ok: true, status: '  ', paymentStatus: null, fulfillmentStatus: '' }],
  ['malformed response', new Response('maintenance')],
]) {
  test('order details retain the existing deposit and fulfillment state on ' + label, async (t) => {
    const calls = exchange(
      t,
      ['GET', '/api/customer-orders', { orders: [history, { ...history, user_id: 'other' }] }],
      ['POST', lookup, reply],
    );
    const result = await getOrderDetails({ userId: owner, orderNumber: number.toLowerCase() });
    assert.equal(result.orders.length, 1);
    assert.equal(result.order.centerVisionSynced, false);
    assert.equal(result.order.orderStatus, 'confirmed');
    assert.equal(result.order.paymentStatus, 'partially_paid');
    assert.equal(result.order.fulfillmentStatus, 'processing');
    assert.equal(calls[0].url.searchParams.get('number'), number);
    assert.equal(calls[0].cache, 'no-store');
    assert.deepEqual(calls[1].body, { orderNumber: number, email });
  });
}

test('a shipment-only refresh cannot replace an existing deposit or order decision', async (t) => {
  const calls = exchange(
    t,
    ['POST', '/api/guest-order-access', { order: { ...history, email } }],
    [
      'POST',
      lookup,
      { ok: true, fulfillmentStatus: 'OUT_FOR_DELIVERY', shipment: { trackingNumber: 'S1' } },
    ],
  );
  const result = await lookupGuestOrder(number, '', '', 'sample-token');
  assert.equal(result.order.centerVisionSynced, true);
  assert.equal(result.order.fulfillmentStatus, 'out_for_delivery');
  assert.equal(result.order.paymentStatus, 'partially_paid');
  assert.equal(result.order.orderStatus, 'confirmed');
  assert.equal(result.order.shipment.trackingNumber, 'S1');
  assert.deepEqual(calls[1].body, { orderNumber: number, email });
});

test('missing and mismatched guest references never expose another receipt or trigger a secondary lookup', async (t) => {
  const response = (order) => [
    'POST',
    '/api/guest-order-access',
    { order, accessToken: 'unrelated-token' },
  ];
  const calls = exchange(
    t,
    response({ email }),
    response({ order_number: 'SHB-20261221-0000008', email }),
  );
  for (let i = 0; i < 2; i++) {
    const result = await lookupGuestOrder(number, email);
    assert.equal(result.state, 'not-found');
    assert.equal(result.order, null);
    assert.equal(result.accessToken, '');
  }
  assert.equal(calls.length, 2);
});

test('an authorized guest order retains its normalized number across verification', async (t) => {
  const calls = exchange(
    t,
    [
      'POST',
      '/api/guest-order-access',
      {
        order: { orderNumber: ' ' + number.toLowerCase() + ' ', email },
        accessToken: 'receipt-token',
      },
    ],
    ['POST', lookup, { ok: true, status: 'CONFIRMED' }],
  );
  const result = await lookupGuestOrder(' ' + number.toLowerCase() + ' ', email);
  assert.equal(result.state, 'success');
  assert.equal(result.order.orderNumber, number);
  assert.equal(result.order.centerVisionSynced, true);
  assert.equal(result.accessToken, 'receipt-token');
  assert.equal(calls[1].body.orderNumber, number);
});

test('missing localized item names fall back to the original product label', () => {
  const receipt = normalizeOrder({
    items: [{ name: null, product_name: 'Jersey' }, { name: null }],
  });
  assert.deepEqual(
    receipt.items.map((i) => i.name),
    ['Jersey', ''],
  );
});

test('legacy item and remaining display values come from the same canonical amounts', () => {
  const receipt = normalizeOrder({
    currency: 'USD',
    displayCurrency: 'LYD',
    subtotal: 20,
    displaySubtotal: 180,
    outstandingBalance: 20,
    amountDueNow: 10,
    items: [{ name: 'Kit', quantity: 2, unitPrice: 10 }],
  });
  const [item] = receipt.items;
  assert.deepEqual([item.lineTotal, item.displayLineTotal], [20, 180]);
  assert.deepEqual([receipt.remainingBalance, receipt.displayRemainingBalance], [10, 90]);
  const paid = normalizeOrder({ currency: 'USD', outstanding_balance: 20, amount_due_now: 20 });
  assert.equal(paid.remainingBalance, 0);
  assert.equal(paid.displayRemainingBalance, 0);
});

test('modern gift and discounted line snapshots retain their authoritative display amounts', () => {
  const receipt = normalizeOrder({
    giftExpectedDebit: 120,
    currency: 'USD',
    display_currency: 'LYD',
    subtotal: 100,
    display_subtotal: 900,
    outstanding_balance: 100,
    amount_due_now: 50,
    display_remaining_balance: 100,
    items: [{ quantity: 2, unit_price: 50, line_total: 90, display_line_total: 90 }],
  });
  assert.equal(receipt.items[0].lineTotal, 90);
  assert.equal(receipt.items[0].displayLineTotal, 90);
  assert.equal(receipt.displayRemainingBalance, 100);
});

test('reading a delivery without timestamps cannot restart its return window', async (t) => {
  const undated = { user_id: owner, order_number: number, order_status: 'delivered' };
  const timestamp = '2024-04-01T12:00:00Z';
  const dated = {
    ...undated,
    order_number: 'SHB-20240401-0000017',
    created_at: timestamp,
    updated_at: timestamp,
  };
  exchange(t, ['GET', '/api/customer-orders', { orders: [undated, dated] }]);
  const result = await getMyOrders(owner);
  assert.equal(result.state, 'success');
  assert.equal(result.orders[0].orderStatus, 'delivered');
  assert.equal(result.orders[0].deliveredAt, null);
  assert.equal(result.orders[0].updatedAt, null);
  assert.equal(result.orders[0].createdAt, null);
  assert.equal(result.orders[1].updatedAt, timestamp);
  assert.equal(result.orders[1].createdAt, timestamp);
  assert.ok(Number.isFinite(Date.parse(normalizeOrder().createdAt)));
});

test('history rejects responses belonging to other accounts and preserves pagination metadata', async (t) => {
  exchange(t, [
    'GET',
    '/api/customer-orders',
    {
      orders: [{ ...history, user_id: 'other' }],
      total: 3,
      snapshot: 92,
      hasLegacy: true,
      page: 2,
    },
  ]);
  const result = await getMyOrders(owner, { page: 2, snapshot: 92 });
  assert.deepEqual(result.orders, []);
  assert.equal(result.snapshot, 92);
  assert.equal(result.hasLegacy, true);
});

test('default currency labels agree with whole-number storefront rounding after conversion', () => {
  const lyd = Money.fromMajor(23, 'USD').convert('LYD', 9);
  assert.equal(lyd.toMajor(), 207);
  assert.equal(formatMoney(lyd.toMajor(), 'LYD'), '\u2068210 LYD\u2069');
  assert.equal(getAccessibleMoneyLabel(lyd.toMajor(), 'LYD'), '210 Libyan dinars');
  assert.equal(formatMoney(23, 'USD'), '$25');
  assert.equal(getAccessibleMoneyLabel(23, 'USD'), '25 US dollars');
});
test('older local edits cannot replace a newer wishlist update, and local wins a tie', () => {
  const recent = { id: 'kit', updatedAt: '2026-01-03', note: 'newer' };
  const stale = { id: 'kit', updatedAt: '2026-01-01', note: 'older' };
  assert.deepEqual(mergeIdLists([stale], [recent]), [recent]);
  const tied = { ...recent, note: 'local' };
  assert.deepEqual(mergeIdLists([tied], [recent]), [tied]);
});
test('concurrent cart edits keep the latest quantity and ignore entries lacking identifiers', () => {
  const item = { id: 'kit', key: 'kit:M', quantity: 1, updatedAt: '2026-01-01' };
  const remote = { ...item, quantity: 2, updatedAt: '2026-01-02' };
  const local = { ...item, quantity: 3, updatedAt: '2026-01-03' };
  const result = resolveChanges(
    { cart: [item], wishlist: ['lost'] },
    { cart: [local, null, {}], wishlist: ['lost', 'new'] },
    { cart: [remote], wishlist: ['new'], version: 7 },
  );
  assert.equal(result.state.version, 8);
  assert.equal(result.state.cart.length, 1);
  assert.equal(result.state.cart[0].quantity, 3);
  assert.deepEqual(
    result.state.wishlist.map((item) => item.id),
    ['new'],
  );
});

test('initial cloud save reads the latest snapshot before writing and retries only genuine conflicts', async () => {
  const signal = new AbortController().signal;
  const writes = [];
  let reads = 0;
  const saved = await saveChanges(
    null,
    { wishlist: ['new'] },
    null,
    signal,
    async () => ({ version: ++reads, wishlist: ['remote'] }),
    async (row) => {
      writes.push(row);
      if (writes.length === 1) throw new Error('state_conflict');
      return { version: 3 };
    },
  );
  assert.equal(reads, 2);
  assert.deepEqual(
    writes.map((w) => [w.baseVersion, w.version]),
    [
      [1, 2],
      [2, 3],
    ],
  );
  assert.equal(saved.state.version, 3);
  assert.equal(saved.merged, true);
  assert.deepEqual(saved.state.wishlist.map((r) => r.id).sort(), ['new', 'remote']);
});

test('customer state transport treats an unreadable body as unavailable and denies cross-account writes', async (t) => {
  const path = '/api/customer-state';
  const calls = exchange(
    t,
    ['GET', path, new Response('temporarily unavailable', { status: 502 })],
    ['POST', path, { state: { user_id: 'other' } }],
    ['GET', path, { state: { user_id: owner } }],
    ['POST', path, { state: { user_id: owner } }],
    ['POST', path, { state: { user_id: owner } }],
  );
  await assert.rejects(state.fetchCloudState(owner), /customer_state_502/);
  await assert.rejects(state.upsertCloudState(owner, { version: 4 }), /customer_session_changed/);
  assert.equal(await state.fetchCommercePreferences(owner), null);
  assert.equal(await state.upsertProfile(owner, { name: 'Sample' }), null);
  assert.deepEqual(await state.updateCommercePreferences(owner, { preferredCurrency: 'USD' }), {
    preferred_country: 'LY',
    preferred_currency: 'USD',
    updated_at: null,
  });
  for (const call of calls) {
    assert.equal(call.headers.get('X-Shababuna-Account'), owner);
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.cache, 'no-store');
  }
  assert.equal(calls[1].body.action, 'state');
  assert.equal(calls[3].body.action, 'profile');
  assert.equal(calls[4].body.action, 'preferences');
});

test('pending country and currency changes stay scoped and validate each field independently', (t) => {
  const entries = memory(t, 'localStorage');
  assert.equal(preferences.writePendingCommercePreference(null, {}), false);
  assert.equal(preferences.clearPendingCommercePreference(null), false);
  assert.equal(entries.size, 0);
  assert.equal(preferences.writeCountryPreference(owner, 'not-a-country'), true);
  assert.equal(preferences.readCountryPreference(owner), 'US');
  assert.equal(preferences.writeCurrencyPreference(owner, 'not-a-currency'), true);
  assert.equal(preferences.readCurrencyPreference(owner), 'USD');
  assert.equal(
    preferences.writePendingCommercePreference(owner, {
      preferredCountry: 'ly',
      preferredCurrency: 'LYD',
    }),
    true,
  );
  const pending = preferences.readPendingCommercePreference(owner);
  assert.equal(pending.preferredCurrency, 'LYD');
  assert.equal(pending.preferredCountry, 'LY');
  assert.ok(pending.updatedAt > 0);
  assert.equal(preferences.readPendingCommercePreference('other'), null);
  const key = [...entries.keys()].find((k) => k.includes('pending'));
  entries.set(key, JSON.stringify({ preferredCountry: 'XX' }));
  assert.deepEqual(preferences.readPendingCommercePreference(owner), { updatedAt: 0 });
  assert.equal(preferences.clearPendingCommercePreference(owner), true);
  assert.equal(preferences.readPendingCommercePreference(owner), null);
});

test('shipping destination resolves from the first supported address before the account default', () => {
  const current = {
    sessionCountry: 'gb',
    selectedAddressCountry: 'ly',
    defaultAddressCountry: 'it',
    profileCountry: 'tn',
  };
  assert.equal(preferences.resolveCountryPreference(current), 'GB');
  assert.equal(
    preferences.resolveCountryPreference({ ...current, sessionCountry: 'unknown' }),
    'LY',
  );
  assert.equal(
    preferences.resolveCountryPreference({
      ...current,
      sessionCountry: null,
      selectedAddressCountry: null,
    }),
    'IT',
  );
  assert.equal(preferences.resolveCountryPreference({ profileCountry: 'tn' }), 'TN');
  assert.equal(preferences.resolveCountryPreference({}), 'US');
});

const localOrigin = 'http://127.0.0.1:54329';
function commerce(t, configured = true) {
  db.__resetSupabaseForTests();
  db.__setSupabaseBuildEnvForTests(
    configured
      ? {
          VITE_ALLOW_LOCAL_SUPABASE: 'true',
          VITE_SUPABASE_URL: localOrigin,
          VITE_SUPABASE_ANON_KEY: 'isolated-public-catalog-fixture',
        }
      : {},
  );
  t.after(() => db.__resetSupabaseForTests());
}
const denied = () => Response.json({ code: '42501', message: 'denied' }, { status: 403 });
test('exchange and shipping settings propagate denied reads and ignore malformed rate tables', async (t) => {
  commerce(t);
  const rates = localOrigin + '/rest/v1/rpc/get_public_shipping_rates';
  const calls = exchange(
    t,
    ['GET', localOrigin + '/rest/v1/rpc/get_public_commerce_settings', denied()],
    ['GET', rates, denied()],
    ['GET', rates, null],
    ['GET', rates, { ly: 0, it: '18.5', GB: -5, USA: 9, tn: 'unavailable' }],
  );
  await assert.rejects(fetchUsdToLydRate(), { code: '42501' });
  await assert.rejects(fetchPublicShippingRates(), { code: '42501' });
  assert.deepEqual(await fetchPublicShippingRates(), {});
  assert.deepEqual(await fetchPublicShippingRates(), { LY: 0, IT: 18.5 });
  assert.equal(calls.length, 4);
});

test('public checkout content is keyed and limited to public rows, even for absent or malformed responses', async (t) => {
  commerce(t);
  const path = localOrigin + '/rest/v1/site_content';
  const content = { ar: 'سياسة', en: 'Terms' };
  const calls = exchange(
    t,
    ['GET', path, [{ content_value: content }]],
    ['GET', path, []],
    ['GET', path, [{ content_value: 'draft' }]],
    ['GET', path, denied()],
  );
  assert.deepEqual(await fetchSiteContent('checkout'), content);
  assert.equal(await fetchSiteContent('checkout'), null);
  assert.equal(await fetchSiteContent('checkout'), null);
  await assert.rejects(fetchSiteContent('checkout'), { code: '42501' });
  for (const call of calls) {
    assert.equal(call.url.searchParams.get('public_read'), 'eq.true');
    assert.equal(call.url.searchParams.get('content_key'), 'eq.checkout');
    assert.equal(call.url.searchParams.get('select'), 'content_value,updated_at');
  }
});
test('unconfigured checkout content stays empty and return requests need a selected line', async (t) => {
  commerce(t, false);
  exchange(t, ['GET', '/api/public-config', {}]);
  assert.equal(await fetchSiteContent('checkout'), null);
  await assert.rejects(
    returns.createReturnRequest({ orderNumber: number, reason: 'Size' }),
    /invalid_return_request/,
  );
});

test('retry cleanup leaves a newer operation untouched and tolerates storage failure', async (t) => {
  const entries = memory(t, 'sessionStorage');
  const retry = await requestRetry({ email });
  const [stored] = entries.keys();
  assert.ok(!stored.includes(email));
  assert.equal(entries.get(stored), retry.id);
  entries.set(stored, 'newer-operation');
  retry.complete();
  assert.equal(entries.get(stored), 'newer-operation');
  sessionStorage.getItem = () => {
    throw new Error('blocked');
  };
  assert.doesNotThrow(() => retry.complete());
});
test('the unavailable settings service never returns a guessed exchange rate', async (t) => {
  commerce(t, false);
  exchange(t, ['GET', '/api/public-config', {}]);
  await assert.rejects(fetchUsdToLydRate(), /commerce_settings_unavailable/);
  assert.deepEqual(await fetchPublicShippingRates(), {});
});

test('empty and negative public exchange rates cannot be used for checkout', async (t) => {
  commerce(t);
  const route = localOrigin + '/rest/v1/rpc/get_public_commerce_settings';
  exchange(
    t,
    ['GET', route, {}],
    ['GET', route, { usd_to_lyd_rate: -1 }],
    ['GET', route, { usd_to_lyd_rate: '9.20' }],
  );
  await assert.rejects(fetchUsdToLydRate(), /invalid_exchange_rate/);
  await assert.rejects(fetchUsdToLydRate(), /invalid_exchange_rate/);
  assert.equal(await fetchUsdToLydRate(), 9.2);
});

test('multipart inquiries post only to the storefront and preserve file content across encoding chunks', async (t) => {
  const file = new File(['A'.repeat(33000) + ' end'], 'sample.csv', { type: 'text/csv' });
  const path = '/api/formspree-files';
  const calls = exchange(
    t,
    ['POST', path, { ok: true }],
    ['POST', path, new Response('unavailable', { status: 502 })],
  );
  const data = await forms.sendFormspreeWithFiles({ requestType: 'team', customerEmail: email }, [
    null,
    file,
  ]);
  assert.equal(data.ok, true);
  assert.equal(calls[0].body.request_type, 'team');
  assert.equal(calls[0].body.files.length, 1);
  const [part] = calls[0].body.files;
  assert.equal(part.role, 'additional_file');
  assert.equal(Buffer.from(part.base64, 'base64').toString(), await file.text());
  assert.equal(calls[0].credentials, 'same-origin');
  await assert.rejects(forms.sendFormspreeWithFiles({}), /formspree_files_502/);
});

test('plain inquiries get a stable local reference on retry, without leaving a copy of customer data', async (t) => {
  const entries = memory(t, 'sessionStorage');
  const normalized = forms.normalizeFormspreePayload();
  assert.equal(normalized.request_type, 'website');
  assert.equal(normalized.subject, 'Shababuna website message');
  const path = '/api/formspree';
  const calls = exchange(
    t,
    ['POST', path, Response.json({ error: 'temporary' }, { status: 503 })],
    ['POST', path, { ok: true }],
  );
  const input = { customerName: 'Member', customerEmail: email };
  await assert.rejects(forms.sendFormspree(input), /temporary/);
  assert.ok(!JSON.stringify([...entries]).includes(email));
  await forms.sendFormspree(input);
  assert.equal(calls[0].body.idempotencyKey, calls[1].body.idempotencyKey);
  assert.equal(entries.size, 0);
});

test('quotes need a reusable submission key when random IDs are unavailable', async (t) => {
  replace(t, 'crypto', {});
  exchange(t);
  await assert.rejects(submitPublicQuote({ payload: {} }), /idempotency_unavailable/);
});

const csv = () => new File(['size,quantity\nM,5'], 'sizes.csv', { type: 'text/csv' });
test('a failed attachment read stops either submission before transport', async (t) => {
  exchange(t);
  replace(
    t,
    'FileReader',
    class {
      readAsDataURL() {
        this.onerror();
      }
    },
  );
  await assert.rejects(submitPublicQuote({ payload: {}, files: [csv()] }), /artwork_read_error/);
  await assert.rejects(
    special.submitSpecialRequest({ payload: {}, additionalFiles: [csv()] }),
    /file_read_failed/,
  );
  for (const name of ['', 'sizes.']) {
    const selected = new File(['M,5'], name, { type: 'text/csv' });
    assert.throws(
      () => special.validateSpecialRequestFiles(null, [selected]),
      /unsupported_file_type/,
    );
  }
});

test('quote submissions surface unreadable service replies and keep the key for a safe retry', async (t) => {
  commerce(t, false);
  replace(
    t,
    'FileReader',
    class {
      readAsDataURL() {
        this.result = 'data:text/csv;base64,';
        this.onload();
      }
    },
  );
  const route = '/api/public-quote-request';
  const calls = exchange(
    t,
    ['GET', '/api/public-config', {}],
    ['POST', route, new Response('maintenance', { status: 502 })],
    [
      'POST',
      route,
      Response.json({ ok: true, persisted: false, quote: { id: 'email-quote' } }, { status: 202 }),
    ],
  );
  await assert.rejects(submitPublicQuote({ payload: {}, files: [csv()], idempotencyKey: key }), {
    message: 'quote_request_failed:502',
    status: 502,
  });
  assert.equal(calls[1].body.artwork[0].base64, '');
  const result = await submitPublicQuote({ payload: {}, idempotencyKey: key });
  assert.equal(result.persisted, false);
  assert.equal(result.idempotencyKey, key);
  assert.equal(calls[2].body.idempotencyKey, key);
});

test('progress-enabled special requests keep the abort signal when browser upload events are unsupported', async (t) => {
  replace(t, 'XMLHttpRequest', undefined);
  replace(
    t,
    'FileReader',
    class {
      readAsDataURL() {
        this.result = null;
        this.onload();
      }
    },
  );
  memory(t, 'sessionStorage');
  const controller = new AbortController();
  const calls = exchange(t, [
    'POST',
    '/api/special-request',
    Response.json({ error: 'invalid_file_size' }, { status: 400 }),
  ]);
  await assert.rejects(
    special.submitSpecialRequest({
      payload: {},
      additionalFiles: [csv()],
      upload: { signal: controller.signal, report: () => {} },
    }),
    /invalid_file_size/,
  );
  assert.equal(calls[0].signal, controller.signal);
  assert.equal(calls[0].body.files[0].base64, '');
});
test('special request payments navigate exactly once after the session service supplies a destination', async (t) => {
  const redirects = [];
  replace(t, 'window', { location: { assign: (u) => redirects.push(u) } });
  const route = '/api/create-special-request-session';
  const destination = 'https://checkout.invalid/session/test';
  const calls = exchange(
    t,
    ['POST', route, new Response('maintenance', { status: 503 })],
    ['POST', route, { url: destination }],
  );
  const input = {
    requestNumber: 'SR-20261221-1234567',
    customerEmail: email,
    paymentMethod: 'online_card',
  };
  await assert.rejects(special.startSpecialRequestPayment(input), /special_request_payment_failed/);
  assert.deepEqual(redirects, []);
  assert.equal((await special.startSpecialRequestPayment(input)).url, destination);
  assert.deepEqual(redirects, [destination]);
  assert.deepEqual(calls[1].body, input);
  assert.equal(calls[1].credentials, 'same-origin');
});
test('confirmed guest checkout stays unowned and does not write to local order storage', async (t) => {
  const local = memory(t, 'sessionStorage');
  exchange(t, [
    'POST',
    '/api/order-intake',
    {
      order: {
        order_number: number,
        customer_email: email,
        order_items: [{ product_id: 'kit', sku: 'L', quantity: 2, unit_price: 25, line_total: 50 }],
        payment_status: 'pending',
      },
      guestAccessToken: 'guest-receipt',
    },
  ]);
  const result = await createOrder(order);
  assert.equal(result.order.userId, null);
  assert.equal(result.source, 'cloud');
  assert.equal(result.accessToken, 'guest-receipt');
  assert.equal(local.size, 0);
});
test('missing account receipt never falls back to guest lookup or secondary verification', async (t) => {
  const calls = exchange(t, [
    'GET',
    '/api/customer-orders',
    { orders: [{ ...history, order_number: 'SHB-20261221-0000008' }] },
  ]);
  const result = await getOrderDetails({ orderNumber: number, userId: owner, email });
  assert.equal(result.state, 'not-found');
  assert.equal(result.order, null);
  assert.equal(result.accessToken, '');
  assert.equal(calls.length, 1);
});
test('quote upload keeps its abort signal and stable operation key on browsers without progress events', async (t) => {
  commerce(t, false);
  replace(t, 'XMLHttpRequest', undefined);
  const signal = new AbortController().signal;
  const calls = exchange(
    t,
    ['GET', '/api/public-config', {}],
    ['POST', '/api/public-quote-request', { quote: { id: 'quote-1' }, persisted: true }],
  );
  const result = await submitPublicQuote({
    payload: { quantity: 10 },
    idempotencyKey: key,
    upload: { signal, report: () => {} },
  });
  assert.equal(result.quote.id, 'quote-1');
  assert.equal(result.persisted, true);
  assert.equal(calls[1].signal, signal);
  assert.equal(calls[1].body.idempotencyKey, key);
});
