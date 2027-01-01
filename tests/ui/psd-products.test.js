import { expect, it } from 'vitest';
import { psdProducts } from '../../src/data/psdProducts';
import { psdReferences } from '../../api/_psd-products';
import { products } from '../../api/_store-products';
import { storeProducts } from '../../src/context/CatalogContext';
import { getPurchasableVariants } from '../../src/utils/productOptions';

it('keeps one listing per PSD design with explicit prices and sizes', () => {
  const all = [...products, ...psdReferences];
  const skus = all.flatMap((p) => p.skus);
  expect(new Set(skus).size).toBe(skus.length);
  expect(new Set(all.map((p) => p.slug)).size).toBe(all.length);
  expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
  expect(storeProducts(psdProducts, [])).toHaveLength(0);
  const offers = psdReferences.flatMap((p) =>
    p.skus.map((sku) => ({ sku, slug: p.slug, price: 10, preorder: true, available: null })),
  );
  const live = storeProducts(psdProducts, offers);
  expect(live).toHaveLength(241);
  expect(live.flatMap((p) => p.colors)).toHaveLength(246);
  expect(live.flatMap(getPurchasableVariants)).toHaveLength(1230);
  for (const p of live) {
    expect(p.sizes).toEqual(['S', 'M', 'L', 'XL', 'XXL']);
    expect(p.readyToShip).toBe(false);
    expect(p.reservationAvailable).toBe(true);
    expect(p.price).toBe(10);
    expect(p.variants).toHaveLength(p.colors.length * 5);
  }
  expect(live.filter((p) => p.keywords.includes('P119')).map((p) => p.id)).toEqual(['psd-d01']);
  expect(live.find((p) => p.id === 'psd-cotton').colors).toHaveLength(6);
});
