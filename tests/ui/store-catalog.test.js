import { describe, it, expect } from 'vitest';
import { storeProducts } from '../../src/context/CatalogContext';

const base = [
  { id: 'shirt', slug: 'shirt', stock: 5, inventoryTracking: true, variants: [{ sku: 'S' }] },
];
const offer = { slug: 'shirt', sku: 'S', price: 35, preorder: false, available: 0 };
describe('published catalog', () => {
  it('does not resurrect hidden, archived, unknown or duplicate SKUs', () => {
    expect(storeProducts(base, [])).toEqual([]);
    expect(storeProducts(base, [{ ...offer, sku: 'other' }])).toEqual([]);
    expect(() => storeProducts(base, [offer, offer])).toThrow();
  });
  it('uses live stock including zero and never authorizes a shared listing', () => {
    expect(storeProducts(base, [offer])[0]).toMatchObject({
      stock: 0,
      readyToShip: false,
      available: false,
    });
    expect(storeProducts(base, [{ ...offer, available: 2 }])[0]).toMatchObject({
      stock: 2,
      readyToShip: true,
      price: 35,
    });
    expect(
      storeProducts([{ ...base[0], legacyLha: true }], [{ ...offer, available: 5 }])[0],
    ).toMatchObject({ stock: 0, available: false });
  });
});

import { reviewCart } from '../../src/utils/cartReview';
import { products } from '../../src/data/products';

describe('Saved offer review', () => {
  const product = products.find((p) => p.reservationAvailable && !p.legacyLha && p.available);
  const variant = product.variants[0];
  const line = Object.freeze({
    key: 'line',
    type: 'product',
    id: product.id,
    sku: variant.sku,
    quantity: 2,
    price: 39,
    reservationAvailable: true,
  });
  const feed = { slug: product.slug, sku: variant.sku, preorder: true, available: null, price: 39 };
  const review = (updates = {}) =>
    reviewCart([line], storeProducts([product], [{ ...feed, ...updates }]))[0];
  it('keeps agreed prices until consent for a new price or fulfilment mode', () => {
    expect(review().unavailable).toBe(false);
    expect(review({ price: 42 })).toMatchObject({
      price: 39,
      quantity: 2,
      unavailable: true,
      offer: { price: 42, preorder: true },
    });
    expect(review({ preorder: false, available: 1 })).toMatchObject({
      quantity: 2,
      unavailable: true,
      offer: { price: 39, quantity: 1, preorder: false },
    });
  });
  it('never permits consent to a missing SKU, an empty catalogue or zero stock', () => {
    for (const reviewed of [
      review({ preorder: false, available: 0 }),
      review({ sku: 'other' }),
      reviewCart([line], [])[0],
    ]) {
      expect(reviewed).toMatchObject({ quantity: 2, unavailable: true, offer: null });
    }
  });
});

describe('reviewed range before activation', () => {
  it('keeps preview references out of retail and wholesale stock', () => {
    const preview = { ...offer, displayOnly: true };
    expect(storeProducts(base, [preview])[0]).toMatchObject({
      displayOnly: true,
      available: false,
      stock: 0,
      readyToShip: false,
      wholesaleAvailable: false,
    });
    expect(() => storeProducts(base, [{ ...preview, available: 1 }])).toThrow('invalid_catalog');
    expect(() => storeProducts(base, [{ ...preview, wholesale: 10, minimum: 3 }])).toThrow(
      'invalid_catalog',
    );
  });
  it('uses current server terms only for eligible non-partner wholesale offers', () => {
    const published = { ...offer, wholesale: 25, minimum: 10, available: 20 };
    expect(storeProducts(base, [published])[0]).toMatchObject({
      wholesaleMin: 10,
      wholesaleAvailable: true,
      wholesalePrice: 25,
    });
    for (const changes of [
      { minimum: null },
      { minimum: 1.5 },
      { wholesale: 36 },
      { wholesale: 0 },
    ]) {
      expect(storeProducts(base, [{ ...published, ...changes }])[0].wholesaleAvailable).toBe(false);
    }
  });
});

it('permits only an unpriced and unstocked request for quotation', () => {
  const request = { ...offer, quoteOnly: true, price: 0 };
  expect(storeProducts(base, [request])[0]).toMatchObject({
    quoteOnly: true,
    price: 0,
    available: false,
    stock: 0,
    wholesaleAvailable: false,
    reservationAvailable: false,
  });
  for (const invalid of [
    { price: 2 },
    { available: 1 },
    { minimum: 3 },
    { preorder: true },
    { displayOnly: true },
  ])
    expect(() => storeProducts(base, [{ ...request, ...invalid }])).toThrow('invalid_catalog');
});
