import { describe, it, expect } from 'vitest';
import { readStoreProducts, storeProducts } from '../../src/context/CatalogContext';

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

import { searchSite, getSearchSuggestions } from '../../src/utils/search';
import { isReadyToShipEligible } from '../../src/utils/productEligibility';

const listing = {
  sku: 'COUNTER-L',
  slug: 'court-starter',
  product: {
    id: 'cv-SH-PRD-2026',
    revision: 5,
    name: { en: 'Starter', ar: 'قميص بداية' },
    description: { en: 'Practice jersey', ar: 'قميص التمرين' },
    category: 'clothing',
    subcategory: 'practice-jerseys',
    image: '/images/products/court.webp',
    brand: 'Shababuna',
  },
  price: 69.99,
  available: 5,
  preorder: false,
  size: 'L',
  color: 'Navy',
  colorName: { en: 'Navy', ar: 'كحلي' },
  colorHex: '#101033',
  wholesale: 50,
  minimum: 3,
};

describe('Center Vision publications without a compiled product', () => {
  it('exposes approved variants in both languages, by SKU, and in the Libya stock collection', () => {
    const feed = [
      listing,
      { ...listing, size: 'XL', sku: 'COUNTER-XL', price: 74, available: 1 },
      {
        ...listing,
        sku: 'COUNTER-B',
        color: 'Black',
        colorName: { en: 'Black', ar: 'أسود' },
        colorHex: '#000000',
        available: 0,
      },
    ];
    const catalog = storeProducts(base, [offer, ...feed]);
    expect(catalog).toHaveLength(2);
    const published = catalog[1];
    expect(published).toMatchObject({
      ...listing.product,
      price: 69.99,
      wholesaleMin: 3,
      wholesaleAvailable: true,
      status: 'active',
      inventoryTracking: true,
      mediaStatus: 'approved',
      stock: 6,
      sizes: ['L', 'XL'],
      colors: [
        { key: 'Navy', name: listing.colorName },
        { key: 'Black', hex: '#000000' },
      ],
    });
    expect(isReadyToShipEligible(published, 'LY')).toBe(true);
    expect(searchSite('قميص بداية', 5, {}, catalog).products).toContain(published);
    expect(searchSite('COUNTER-XL', 5, {}, catalog).products).toContain(published);
    expect(getSearchSuggestions('starter', 5, catalog)[0].to).toBe('/products/court-starter');
    const line = {
      key: 'line',
      type: 'product',
      id: published.id,
      sku: 'COUNTER-L',
      price: 69.99,
      quantity: 1,
      productRevision: 5,
      size: 'L',
      color: 'Navy',
    };
    expect(reviewCart([line], catalog)[0].unavailable).toBe(false);
    expect(reviewCart([line], storeProducts(base, [{ ...listing, price: 74 }]))[0]).toMatchObject({
      unavailable: true,
      offer: { price: 74 },
    });
    expect(
      reviewCart(
        [line],
        storeProducts(base, [{ ...listing, product: { ...listing.product, revision: 6 } }]),
      )[0],
    ).toMatchObject({ unavailable: true, offer: { productRevision: 6, price: 69.99 } });
    for (const rows of [
      [],
      [{ ...listing, size: 'XL' }],
      [{ ...listing, color: 'Black', colorName: { en: 'Black', ar: 'أسود' } }],
      [feed[1]],
      [{ ...listing, available: 0 }],
    ]) {
      expect(reviewCart([line], storeProducts(base, rows))[0]).toMatchObject({
        unavailable: true,
        offer: null,
      });
    }
  });
  it('does not expose unapproved media, contradictory identities, malformed retail prices or duplicate variant options', () => {
    const altered = (patch) => ({ ...listing, product: { ...listing.product, ...patch } });
    expect(() => storeProducts([{ id: listing.product.id }], [listing])).toThrow(
      'invalid_publication',
    );
    expect(() =>
      storeProducts([{ id: 'different', variants: [{ sku: listing.sku }] }], [listing]),
    ).toThrow('invalid_publication');
    for (const rows of [
      [altered({ image: 'https://remote.invalid/item.webp' })],
      [altered({ image: '/images/products/../private.jpg' })],
      [altered({ id: 'shirt' })],
      [altered({ revision: 0 })],
      [altered({ revision: null })],
      [altered({ id: 'cv-duplicate' }), { ...listing, sku: 'ALTERNATIVE', size: 'M' }],
      [altered({ name: { en: 'No Arabic' } })],
      [altered({ subcategory: 'indoor' })],
      [altered({ brand: null })],
      [altered({ stage: 'WITHDRAWN' })],
      [altered({ stage: 'DRAFT' })],
      [altered({ name: { en: 'ملعب', ar: 'Court' } })],
      [altered({ description: { en: 'Court photos', ar: 'Court photos' } })],
      [altered({ brand: '<untrusted>' })],
      [altered({ description: 'missing' })],
      [{ ...listing, slug: 'shirt' }],
      [{ ...listing, sku: 'S' }],
      [{ ...listing, sharedStock: true }],
      [{ ...listing, displayOnly: true }],
      [{ ...listing, sku: 'with spaces' }],
      [{ ...listing, price: 1.001 }],
      [{ ...listing, size: '' }],
      [{ ...listing, color: ' ' }],
      [{ ...listing, colorName: { en: 'Red' } }],
      [{ ...listing, colorName: { en: 'Red', ar: 'أحمر' } }],
      [{ ...listing, colorHex: 'url(a)' }],
      [listing, { ...listing, sku: 'NEW' }],
      [listing, { ...listing, sku: 'NEXT', size: 'XL', slug: 'other' }],
      [
        listing,
        { ...altered({ name: { en: 'Different', ar: 'اختلاف' } }), sku: 'NEXT', size: 'XL' },
      ],
      [listing, { ...altered({ id: 'cv-other' }), sku: 'NEXT', size: 'XL' }],
      [listing, { ...listing, sku: 'NEXT', size: 'XL', colorHex: '#333333' }],
      [listing, { ...listing, sku: 'NEXT', size: 'XL', preorder: true, available: null }],
      [{ ...listing, slug: 'Unsafe Url' }],
      [{ ...listing, sku: 'MAIN', product: null }],
    ])
      expect(() => storeProducts(base, rows), JSON.stringify(rows)).toThrow();
  });
  it('preserves approved reservation and quote terms without inferring stock', () => {
    const preorder = storeProducts(base, [{ ...listing, preorder: true, available: null }])[0];
    expect(preorder).toMatchObject({
      stock: 0,
      readyToShip: false,
      reservationAvailable: true,
      available: true,
    });
    const quote = storeProducts(base, [
      { ...listing, quoteOnly: true, price: 0, available: 0, minimum: null, wholesale: null },
    ])[0];
    expect(quote).toMatchObject({
      stock: 0,
      price: 0,
      available: false,
      quoteOnly: true,
      wholesaleAvailable: false,
    });
  });
});

describe('partial catalog recovery', () => {
  it('quarantines both slugs of a reused product or SKU and retains independent size runs', () => {
    const other = { ...listing, sku: 'AWAY-L', slug: 'away-starter' };
    const next = { ...listing, size: 'XL', sku: 'COUNTER-XL' };
    for (const conflict of [
      other,
      { ...other, sku: listing.sku, product: { ...listing.product, id: 'cv-SH-PRD-2027' } },
    ]) {
      for (const group of [
        [listing, next, conflict],
        [conflict, listing, next],
      ]) {
        expect(readStoreProducts(base, [offer, ...group])).toEqual(storeProducts(base, [offer]));
      }
    }
    const unverified = {
      ...other,
      product: { ...listing.product, id: 'cv-SH-PRD-2028', image: '' },
    };
    const healthy = [offer, listing, next];
    expect(readStoreProducts(base, [...healthy, unverified])).toEqual(storeProducts(base, healthy));
  });

  it('does not misreport reader failures as missing products during either pass', () => {
    const error = new TypeError('catalog price read failure');
    const broken = {
      ...offer,
      get price() {
        throw error;
      },
    };
    for (const rows of [[broken], [null, listing, broken]]) {
      expect(() => readStoreProducts(base, rows)).toThrow(error);
    }
  });
});
