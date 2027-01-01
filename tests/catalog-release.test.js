import test from 'node:test';
import assert from 'node:assert/strict';
import { isolate, invoke, isolatedStore, guestContext } from './isolated-api.mjs';
import catalog from '../api/store-catalog.ts';
import { createNativeOrder } from '../api/_native-orders.ts';
import { products } from '../api/_store-products.ts';
import { pendingYouthSizes } from '../api/_catalog-publication.ts';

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
