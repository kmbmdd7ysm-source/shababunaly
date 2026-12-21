import { describe, it, expect } from 'vitest';
import { storeProducts } from '../../src/context/CatalogContext';
import { reviewCart } from '../../src/utils/cartReview';
import { products } from '../../src/data/products';
import { products as references } from '../../api/_store-products';

const shirt = products.find((p) => p.id === 'lha-p014');
const sku = 'LHA-TEE-WIN-BL-XL';
const merchantVariant = shirt.id + ':' + sku;
const offer = {
  slug: shirt.slug,
  sku,
  price: 19,
  preorder: false,
  available: 2,
  color: 'black',
  size: 'XL',
  sharedStock: true,
  merchantVariant,
};
const line = { type: 'product', key: 'line', id: shirt.id, sku, quantity: 2, price: 19 };
describe('Academy storefront binding', () => {
  it('uses the approved size balance independently from the historic color pool', () => {
    expect(references.find((p) => p.id === shirt.id).skus).toContain(sku);
    const current = storeProducts([shirt], [offer]);
    expect(current[0]).toMatchObject({
      sharedStock: true,
      price: 19,
      stock: 2,
      sizes: ['XL'],
      variants: [{ size: 'XL', color: 'black', stock: 2 }],
    });
    expect(current[0].variants[0].inventoryPoolStock).toBeUndefined();
    expect(reviewCart([line], current)[0]).toMatchObject({ unavailable: false, maxStock: 2 });
    expect(
      reviewCart([line], storeProducts([shirt], [{ ...offer, available: 1 }]))[0],
    ).toMatchObject({ unavailable: true, maxStock: 1 });
    expect(reviewCart([line], storeProducts([shirt], []))[0]).toMatchObject({
      unavailable: true,
      maxStock: 0,
    });
  });
  it('keeps independent retail inventory separate from each mapped balance', () => {
    const standalone = {
      id: 'ordinary',
      slug: 'ordinary',
      variants: [{ sku: 'ORD-XL', color: 'black', size: 'XL' }],
    };
    const local = {
      slug: standalone.slug,
      sku: 'ORD-XL',
      price: 10,
      available: 8,
      preorder: false,
    };
    const base = [standalone, shirt];
    expect(storeProducts(base, [local, offer]).map((p) => p.stock)).toEqual([8, 2]);
    expect(storeProducts(base, [local, { ...offer, available: 0 }]).map((p) => p.stock)).toEqual([
      8, 0,
    ]);
    expect(storeProducts(base, [{ ...local, sharedStock: true }, offer]).map((p) => p.id)).toEqual([
      shirt.id,
    ]);
  });
  it('matches all eligible merchant references to an explicit SKU, size, colour and product', () => {
    const merchant = references.filter((p) => p.id.startsWith('lha-'));
    const feed = merchant.flatMap((p) => {
      const product = products.find((entry) => entry.id === p.id && entry.slug === p.slug);
      return p.skus.map((sku) => {
        const { color, size } = product.variants.find((v) => v.sku === sku);
        return { ...offer, slug: p.slug, sku, color, size, merchantVariant: p.id + ':' + sku };
      });
    });
    const mapped = storeProducts(products, feed).filter((p) => p.sharedStock);
    expect(mapped).toHaveLength(15);
    expect(feed).toHaveLength(154);
    expect(mapped.flatMap((p) => p.variants.map((v) => v.sku)).sort()).toEqual(
      feed.map((row) => row.sku).sort(),
    );
  });
  it.each([
    { size: 'M' },
    { color: 'white' },
    { merchantVariant: 'lha-p013:' + sku },
    { sharedStock: false },
    { preorder: true },
    { wholesale: 12 },
  ])('does not sell an ambiguous mapping %j', (change) => {
    const [product] = storeProducts([shirt], [{ ...offer, ...change }]);
    expect(product).toMatchObject({ available: false, stock: 0, legacyLha: true });
  });
});
