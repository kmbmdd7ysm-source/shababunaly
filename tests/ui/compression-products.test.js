import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compressionReferences, compressionSizes } from '../../api/_compression-products';
import { compressionProducts } from '../../src/data/compressionProducts';
import { storeProducts } from '../../src/context/CatalogContext';
import {
  isProductVisible,
  isReadyToShipEligible,
  isVariantPurchasable,
} from '../../src/utils/productEligibility';
import { reviewCart } from '../../src/utils/cartReview';

const offers = compressionReferences.flatMap(({ slug, skus }) =>
  skus.map((sku) => ({
    slug,
    sku,
    price: 17,
    preorder: true,
    available: null,
    minimum: null,
    wholesale: null,
  })),
);
describe('Basketball compression reservations', () => {
  it('only lists photographed options backed by live preorder offers', () => {
    expect(storeProducts(compressionProducts, [])).toEqual([]);
    expect(
      storeProducts(
        compressionProducts,
        offers.map((o) => ({ ...o, preorder: false, available: 4 })),
      ),
    ).toEqual([]);
    expect(new Set(offers.map((o) => o.sku)).size).toBe(offers.length);
    const catalog = storeProducts(compressionProducts, offers);
    expect(catalog).toHaveLength(compressionReferences.length);
    for (const p of catalog) {
      expect(isProductVisible(p)).toBe(true);
      expect(isReadyToShipEligible(p)).toBe(false);
      expect(p.price).toBe(17);
      expect(p.sizes).toEqual(['S', 'M', 'L', 'XL', '2XL', '3XL']);
      expect(p.variants.length).toBe(compressionSizes.length * p.colors.length);
      for (const c of p.colors) {
        expect(c.gallery[0]).toEqual(c.image);
        for (const src of c.gallery) {
          expect(src).toContain('-' + c.key + '-');
          expect(existsSync('public' + src)).toBe(true);
        }
      }
      for (const v of p.variants) {
        expect(v.availabilityState).toBe('preorder');
        expect(isVariantPurchasable(p, v)).toBe(true);
        const line = {
          key: v.sku,
          id: p.id,
          type: 'product',
          sku: v.sku,
          price: 17,
          quantity: 1,
          color: v.color,
          size: v.size,
          reservationAvailable: true,
        };
        const [review] = reviewCart([line], catalog);
        expect(review.unavailable).toBe(false);
        expect(review.reservationAvailable).toBe(true);
        expect(review.image).toBe(p.colors.find((c) => c.key === v.color).image);
        expect(reviewCart([{ ...line, price: 20 }], catalog)[0].unavailable).toBe(true);
      }
    }
  });
  it('removes withdrawn colours, sizes and images after a refresh', () => {
    const [product] = storeProducts(compressionProducts, [offers.at(-1)]);
    expect(product.colors).toHaveLength(1);
    expect(product.sizes).toHaveLength(1);
    expect(product.variants[0].sku).toBe(offers.at(-1).sku);
    expect(product.image).toBe(product.colors[0].image);
  });
});
