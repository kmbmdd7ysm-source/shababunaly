import test from 'node:test';
import assert from 'node:assert/strict';
import { isolate, invoke, isolatedStore, guestContext } from './isolated-api.mjs';
import catalog from '../api/store-catalog.ts';
import { createNativeOrder } from '../api/_native-orders.ts';
import { products } from '../api/_store-products.ts';
import { pendingYouthSizes } from '../api/_catalog-publication.ts';

import { storefrontOriginFor, SITE } from '../src/config.ts';
import { products as storefront } from '../src/data/products.ts';
import { createProductSchema } from '../scripts/structured-data.mjs';
import { psdReferences } from '../api/_psd-products.ts';
import { compressionReferences } from '../api/_compression-products.ts';

test('invalid publication and grade-school mismatches cannot disable unrelated listings or enter checkout', async (t) => {
  const held = products.filter((p) => pendingYouthSizes(p.slug));
  assert.equal(held.length, 3);
  const good = { sku: 'SAMPLE-S', slug: 'sample', preorder: true, available: null, price: 20 };
  const bad = { ...good, slug: 'invalid-edition', sku: 'REJECT-M', product: { stage: 'DRAFT' } };
  const calls = isolate(t, isolatedStore, ({ path }) =>
    path.endsWith('/catalog')
      ? Response.json({
          version: 1,
          variants: [bad, ...held.map((p) => ({ ...good, slug: p.slug, sku: p.skus[0] })), good],
        })
      : undefined,
  );
  assert.deepEqual((await invoke(catalog, { method: 'GET' })).data.variants, [good]);
  for (const p of held)
    for (const sku of p.skus) {
      await assert.rejects(
        createNativeOrder(
          { headers: {} },
          {
            guestContext,
            items: [
              {
                productId: p.id,
                variantId: p.id + ':' + sku,
                purchaseMode: 'retail',
                quantity: 1,
                priceMinor: 13500,
              },
            ],
            paymentMethod: 'cash',
            shipping: { country: 'LY' },
          },
        ),
        /invalid_items/,
      );
    }
  assert.equal(calls.length, 1);
});

test('held youth editions stay unavailable in a mixed cart even when a client changes the slug, mode or identity', async (t) => {
  const held = products.filter((p) => pendingYouthSizes(p.slug));
  const active = products.find(
    (p) => p.retailAvailable && p.reservationAvailable && !pendingYouthSizes(p.slug),
  );
  const line = (p) => ({
    productId: p.id,
    variantId: p.id + ':' + p.skus[0],
    slug: p.slug,
    purchaseMode: 'retail',
    quantity: 1,
    priceMinor: 13500,
  });
  const calls = isolate(t, isolatedStore, ({ path }) =>
    path.endsWith('/catalog')
      ? Response.json({
          version: 1,
          variants: held.map((p) => ({ slug: p.slug, sku: p.skus[0], preorder: true })),
        })
      : undefined,
  );
  const result = await invoke(catalog, { method: 'GET' });
  assert.equal(result.code, 200);
  assert.equal(result.data.ok, true);
  assert.deepEqual(result.data.variants, []);
  const submit = (item) =>
    createNativeOrder(
      { headers: {} },
      {
        guestContext,
        items: [line(active), item],
        paymentMethod: 'cash',
        shipping: { country: 'LY' },
      },
    );
  for (const p of held) {
    await assert.rejects(
      submit({ ...line(p), slug: active.slug, purchaseMode: 'wholesale', preorder: false }),
      /invalid_items/,
    );
    const dynamic = { ...line(p), productId: 'cv-SHOE', productRevision: 1 };
    await assert.rejects(submit({ ...dynamic, variantId: 'cv-SHOE:OTHER-SKU' }), /invalid_product/);
    await assert.rejects(
      submit({ ...dynamic, slug: 'other-shoe', variantId: 'cv-SHOE:' + p.skus[0] }),
      /invalid_product/,
    );
  }
  assert.equal(calls.length, 1);
});

test('preorder links and social photos use the shop domain without declaring ready stock', () => {
  const origin = 'https://shababunaly.com';
  const reservations = storefront.filter(
    (p) => p.reservationAvailable && !pendingYouthSizes(p.slug) && !p.legacyLha,
  );
  assert.equal(reservations.length, 126);
  for (const p of reservations) {
    const schema = createProductSchema(p);
    assert.equal(schema.offers.url, origin + '/products/' + p.slug);
    assert.equal(schema.offers.availability, 'https://schema.org/PreOrder');
    assert.equal(schema.image, origin + p.image);
  }
  for (const p of [...compressionReferences, ...psdReferences])
    assert.equal(storefrontOriginFor('/products/' + p.slug), origin);
  for (const path of ['/', '/shop', '/products/unrelated', '/account'])
    assert.equal(storefrontOriginFor(path), SITE.storefrontOrigin);
});
