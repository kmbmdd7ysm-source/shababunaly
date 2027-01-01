import { orderLineProduct } from '../../src/utils/orderLineProduct';
import { expect, it } from 'vitest';
import { products } from '../../src/data/products';
import { psdProducts } from '../../src/data/psdProducts';
import { compressionProducts } from '../../src/data/compressionProducts';
import { readStoreProducts, storeProducts } from '../../src/context/CatalogContext';
import { reviewCart } from '../../src/utils/cartReview';
import { getSearchSuggestions, searchSite } from '../../src/utils/search';
import { getPurchasableVariants } from '../../src/utils/productOptions';
import { products as registry } from '../../api/_store-products';
import { compressionReferences } from '../../api/_compression-products';
import { psdReferences } from '../../api/_psd-products';
import { pendingYouthSizes } from '../../api/_catalog-publication';
import { SITE, storefrontOriginFor } from '../../src/config';

const base = [...products, ...psdProducts, ...compressionProducts];
const refs = [...registry, ...psdReferences, ...compressionReferences].filter(
  (p) => p.reservationAvailable,
);
const feed = refs.flatMap((p) =>
  p.skus.map((sku) => ({ slug: p.slug, sku, price: 25, preorder: true, available: null })),
);
const live = storeProducts(base, feed);
it('uses the live product domain for the reservation catalog without changing unrelated URLs', () => {
  for (const slug of [
    'molten-bg5000',
    'padded-hex-knee',
    'compression-ls-101',
    'psd-boxer-briefs-cotton',
    'nike-kobe-3-protro-halo',
    'under-armour-hustle-backpack',
  ]) {
    expect(storefrontOriginFor('/products/' + slug)).toBe('https://shababunaly.com');
  }
  for (const path of ['/search?q=nike-kobe-', '/products/nike-kobelike', '/shop/clothing']) {
    expect(storefrontOriginFor(path)).toBe(SITE.storefrontOrigin);
  }
});

it('joins each approved preorder to one static identity and keeps its size, price, photo and colour on cart refresh', () => {
  const checked = new Set();
  const ids = new Map(refs.map((p) => [p.slug, p.id]));
  for (const p of live.filter((p) => !p.legacyLha)) {
    expect(p.id).toBe(ids.get(p.slug));
    expect(p.readyToShip).toBe(false);
    const variants = getPurchasableVariants(p);
    const lines = variants.map((v) => ({
      id: p.id,
      type: 'product',
      sku: v.sku,
      price: 25,
      color: v.color,
      size: v.size,
      reservationAvailable: true,
      quantity: 1,
    }));
    for (const item of reviewCart(lines, [p])) {
      expect(checked.has(item.sku)).toBe(false);
      checked.add(item.sku);
      expect(item.unavailable).toBe(false);
      expect(item.image).toBe(p.colors.find((c) => c.key === item.color)?.image || p.image);
      expect(item.retailPrice).toBe(25);
      expect(orderLineProduct(item)).toEqual({
        image: item.image,
        size: item.size,
        color: item.color,
      });
    }
  }
  expect(checked).toEqual(
    new Set(feed.filter((o) => !pendingYouthSizes(o.slug)).map((o) => o.sku)),
  );
  expect(feed.filter((o) => pendingYouthSizes(o.slug))).toHaveLength(18);
});
it('withdraws the deleted cotton colour without falling back to a different photo, order or size', () => {
  const cotton = live.find((p) => p.id === 'psd-cotton');
  const last = cotton.variants.at(-1);
  const [only] = storeProducts(
    [cotton],
    feed.filter((x) => x.sku === last.sku),
  );
  expect(only.colors).toHaveLength(1);
  expect(only.sizes).toEqual([last.size]);
  expect(only.image).toBe(cotton.colors.at(-1).image);
  expect(only.colors[0].gallery).toEqual([only.image]);
  const line = {
    id: only.id,
    type: 'product',
    sku: last.sku,
    quantity: 1,
    color: last.color,
    size: last.size,
    price: 25,
    reservationAvailable: true,
  };
  expect(reviewCart([line], [only])[0].href).toBe(
    '/products/' + only.slug + '?color=' + last.color,
  );
  for (const change of [{ color: 'black' }, { size: 'S' }, { sku: cotton.variants[0].sku }])
    expect(reviewCart([{ ...line, ...change }], [only])[0]).toMatchObject({
      unavailable: true,
      offer: null,
    });
});
it('finds exact codes including aliases, space-separated manufacturer codes and last size SKUs', () => {
  for (const [q, id] of [
    ['P3', 'psd-p3'],
    ['P119', 'psd-d01'],
    ['D01', 'psd-d01'],
    ['HM4351-100', 'goat-nike-kobe-3-protro-halo'],
    ['SH PSD COT 06 XXL', 'psd-cotton'],
    [live.at(-1).variants.at(-1).sku, live.at(-1).id],
  ]) {
    expect(searchSite(q, 10, { types: ['products'] }, live).products.map((p) => p.id)).toEqual([
      id,
    ]);
    expect(getSearchSuggestions(q, 5, live).map((x) => x.id)).toEqual(['product:' + id]);
  }
});

it('isolates a bad price and duplicated SKU without reviving withdrawn sizes', () => {
  const [a, b] = psdProducts;
  const rows = feed.filter((o) => o.slug === a.slug || o.slug === b.slug);
  const good = rows.filter((o) => o.slug === b.slug);
  const bad = rows.filter((o) => o.slug === a.slug);
  for (const invalid of [
    [...bad, bad[0]],
    [...bad, { ...bad[0], price: -1 }],
    [{ ...bad[0], price: 0 }],
    [null],
  ]) {
    expect(readStoreProducts([a, b], [...good, ...invalid])).toEqual(storeProducts([a, b], good));
    expect(() => readStoreProducts([a], invalid)).toThrow();
  }
  expect(orderLineProduct({ id: a.id, sku: good[0].sku })).toBeUndefined();
  expect(
    orderLineProduct({ id: a.id, sku: bad[0].sku, variant: { size: 'wrong' } }),
  ).toBeUndefined();
});
