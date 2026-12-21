import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { syncUntrackedRequestedCatalog } from '../api/_trusted-static-catalog.ts';
import { products } from '../src/data/products.ts';
import { useProviderFixtures, rest, service } from './api-fixtures/provider.mjs';

describe('Untracked catalogue refresh', () => {
  useProviderFixtures();

  const rateURL =
    rest + 'commerce_settings?setting_key=eq.usd_to_lyd_rate&select=numeric_value&limit=1';
  const saveURL = rest + 'product_catalog?on_conflict=variant_id';
  const synthetic = (tag, props = {}, variant = {}) => ({
    id: 'isolated-fixture-' + tag,
    slug: 'fixture-' + tag,
    name: { en: 'Local synthetic jersey' },
    price: 35,
    available: true,
    variants: [{ sku: 'local-variant', ...variant }],
    ...props,
  });
  const cart = (p, sku = 'local-variant') => ({
    productId: p.id,
    variantId: p.id + ':' + sku,
    quantity: 1,
    purchaseMode: 'retail',
    unitPrice: 0.01,
    stock: 100000,
  });
  function fixtures(t, list) {
    for (const candidate of list)
      assert.equal(
        products.some((p) => p.id === candidate.id),
        false,
      );
    products.push(...list);
    t.after(() => {
      for (const candidate of list) {
        const index = products.indexOf(candidate);
        if (index >= 0) products.splice(index, 1);
      }
    });
  }
  async function synchronize(lines, expected, rate = '9', status = 200) {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url === rateURL) return Response.json([{ numeric_value: rate }], { status });
      if (url === saveURL) return Response.json({});
      throw new Error('Unexpected mocked catalog request');
    };
    const count = await syncUntrackedRequestedCatalog(lines);
    assert.equal(count, expected);
    assert.deepEqual(
      calls.map((c) => c.url),
      expected ? [rateURL, saveURL] : [rateURL],
    );
    assert.equal(calls[0].init.method, 'GET');
    if (!expected) return [];
    const write = calls[1].init;
    assert.equal(write.method, 'POST');
    assert.equal(write.headers.Authorization, 'Bearer ' + service);
    assert.equal(write.headers.Prefer, 'resolution=merge-duplicates,return=minimal');
    const rows = JSON.parse(write.body);
    assert.equal(rows.length, expected);
    return rows;
  }
  test('static refresh cannot overwrite tracked inventory, unknown products, inactive variants or coming-soon listings', async (t) => {
    const list = [
      synthetic('tracked', { inventoryTracking: true }),
      synthetic('tracked-variant', { inventoryTracking: false }, { inventoryTracking: true }),
      synthetic('blocked', { available: false }),
      synthetic('coming', { comingSoon: true }),
      synthetic('inactive', {}, { active: false }),
      synthetic('missing', { variants: undefined }),
    ];
    fixtures(t, list);
    await synchronize(
      [
        ...list.map((p) => cart(p)),
        cart({ id: 'missing-local-fixture' }),
        cart(list[0], 'missing-sku'),
      ],
      0,
    );
  });
  test('price from authoritative rate ignores fallback and caller price and rounds only to configured storefront increments', async (t) => {
    const local = synthetic(
      'rate',
      { priceLydSource: 1180, pricingRateSource: 'site_exchange_rate', price: 1 },
      { unitPrice: 2 },
    );
    fixtures(t, [local]);
    const [p] = await synchronize([cart(local)], 1, 9);
    assert.equal(p.unit_price, 135);
    assert.equal(p.currency, 'USD');
    assert.equal(p.inventory_quantity, null);
    assert.equal(p.variant_data.priceLydSource, 1180);
    for (const rate of [0, null, 'malformed', -1]) await synchronize([cart(local)], 0, rate);
    await synchronize([cart(local)], 0, 9, 503);
  });
  test('rate outage permits only independent untracked products; prices, statuses and constraints stay attached to selected SKU', async (t) => {
    const list = [
      synthetic('site', { priceLydSource: 98, pricingRateSource: 'site_exchange_rate' }),
      synthetic(
        'retail',
        {
          name: 'Jersey',
          currency: 'LYD',
          price: 65,
          readyToShip: true,
          inventoryTracking: true,
          storefronts: ['shop'],
          wholesaleAvailable: true,
        },
        {
          inventoryTracking: false,
          unitPrice: 50,
          sku: 'local-variant',
          size: 'XL',
          color: 'orange',
          inventoryVerified: true,
        },
      ),
      synthetic('custom', {
        quoteOnly: true,
        customizable: true,
        wholesaleAvailable: true,
        minimumOrder: 10,
        price: 125,
      }),
      synthetic(
        'unavailable',
        { name: undefined, status: 'inactive', price: undefined },
        { availabilityState: 'out_of_stock' },
      ),
      synthetic('preorder', {
        name: { en: 'Cap' },
        reservationAvailable: true,
        inventoryLocation: 'fixture location',
        mediaStatus: 'supplied',
      }),
    ];
    fixtures(t, list);
    const [retail, custom, unavailable, preorder] = await synchronize(
      list.map((p) => cart(p)),
      4,
      'unreadable',
      503,
    );
    assert.deepEqual(
      [
        retail.product_name,
        retail.currency,
        retail.unit_price,
        retail.size,
        retail.color,
        retail.availability_state,
      ],
      ['Jersey', 'LYD', 50, 'XL', 'orange', 'in_stock'],
    );
    assert.equal(retail.variant_data.deliveryProfile, 'ready');
    assert.equal(retail.variant_data.wholesaleAvailable, true);
    assert.equal(retail.variant_data.inventoryVerified, true);
    assert.equal(custom.availability_state, 'preorder');
    assert.equal(custom.variant_data.retailAvailable, false);
    assert.equal(custom.variant_data.wholesaleAvailable, false);
    assert.equal(custom.variant_data.minimumOrder, 10);
    assert.equal(custom.unit_price, 125);
    assert.equal(unavailable.availability_state, 'unavailable');
    assert.equal(unavailable.product_name, '');
    assert.equal(unavailable.unit_price, 0);
    assert.equal(preorder.variant_data.inventoryLocation, 'fixture location');
    assert.equal(preorder.availability_state, 'preorder');
  });
});
