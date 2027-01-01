import { describe, expect, it } from './test-api.js';
import { catalogProducts, products, lhaStoreProducts } from '../src/data/products.ts';
import { bagProducts } from '../src/data/bagProducts.ts';
import { moltenProducts } from '../src/data/moltenProducts.ts';
import { paddedProducts } from '../src/data/paddedProducts.ts';
import { categories } from '../src/data/categories.ts';
import { products as sourceLhaProducts } from '../src/data/lhaProducts.ts';
import {
  getProductPublishIssues,
  hasRealProductMedia,
  isProductVisible,
} from '../src/utils/productEligibility.ts';

describe('SHABABUNA catalogue', () => {
  it('reports the real publication blocker for every active hidden placeholder', () => {
    const hidden = catalogProducts.filter(
      (item) => item.status === 'active' && !isProductVisible(item) && !hasRealProductMedia(item),
    );
    expect(hidden.length > 0).toBe(true);
    for (const item of hidden)
      expect(getProductPublishIssues(item)).toContain('unapproved_primary_media');
  });
  it('contains every required shop department', () => {
    expect(categories.map((category) => category.slug)).toEqual(
      expect.arrayContaining([
        'ready-to-ship',
        'clothing',
        'footwear',
        'accessories',
        'basketballs',
        'equipment',
      ]),
    );
  });

  it('keeps product names English in both interfaces while descriptions are bilingual', () => {
    for (const product of catalogProducts) {
      expect(product.name.ar).toBe(product.name.en);
      expect(product.description.en.trim()).not.toBe('');
      expect(product.description.ar.trim()).not.toBe('');
    }
  });

  it('keeps every master-catalogue brand while publishing only production-media products', () => {
    const masterBrands = new Set(catalogProducts.map((item) => item.brand));
    for (const brand of [
      'Nike',
      'Jordan',
      'adidas',
      'Under Armour',
      'Puma',
      'New Balance',
      'Li-Ning',
      'ANTA',
      'Peak',
      '361°',
      'Shababuna',
      'LHA',
    ]) {
      expect(masterBrands.has(brand)).toBe(true);
    }
    const added = new Set([...bagProducts, ...moltenProducts, ...paddedProducts].map((p) => p.id));
    expect(added.size).toBe(79);
    expect(catalogProducts.filter((p) => !added.has(p.id))).toHaveLength(119);
    expect(products.filter((p) => !added.has(p.id))).toHaveLength(75);
    expect(catalogProducts).toHaveLength(198);
    expect(products).toHaveLength(154);
    expect(new Set(catalogProducts.map((p) => p.id)).size).toBe(198);
    expect(new Set(catalogProducts.map((p) => p.slug)).size).toBe(198);
    expect(catalogProducts.length - products.length).toBe(44);
    expect(products.every(isProductVisible)).toBe(true);
    expect(products.every(hasRealProductMedia)).toBe(true);
  });

  for (const [collection, source, count, variants, images] of [
    ['bags', bagProducts, 37, 37, 37],
    ['molten', moltenProducts, 36, 58, 94],
    ['padded', paddedProducts, 6, 30, 20],
  ]) {
    it(`matches every ${collection} source identity, reservation SKU and media path`, () => {
      const published = products.filter((p) => p.collection === collection);
      expect(source).toHaveLength(count);
      expect(published.map((p) => p.id)).toEqual(source.map((p) => p.id));
      expect(published.flatMap((p) => p.variants)).toHaveLength(variants);
      const paths = published.flatMap((p) => [p.image, ...p.gallery]);
      expect(paths).toHaveLength(images);
      expect(new Set(paths).size).toBe(images);
      for (const [i, p] of published.entries()) {
        const item = source[i];
        expect(p.slug).toBe(item.slug);
        expect(p.image).toBe(item.image);
        expect(p.gallery).toEqual(item.gallery || []);
        expect(p.colors).toHaveLength(1);
        expect(p.colors[0].image).toBe(item.image);
        expect(p.listingRequired === true).toBe(collection !== 'bags');
        expect(p.reservationAvailable).toBe(true);
        expect(p.readyToShip).toBe(false);
        const color = item.colors[0].key;
        expect(p.variants.map((v) => [v.sku, v.size, v.color, v.availabilityState])).toEqual(
          item.sizes.map((size) => [
            [item.sku, color.toUpperCase(), size].join('-'),
            size,
            color,
            'preorder',
          ]),
        );
      }
    });
  }

  it('preserves product-specific wholesale minimums on customizable manufacturing products', () => {
    for (const product of catalogProducts.filter((item) => item.wholesaleAvailable)) {
      expect(product.wholesalePrice).toBeLessThan(product.price);
      expect(product.wholesaleMin).toBeGreaterThan(0);
    }
    expect(
      catalogProducts.find((item) => item.slug === 'shababuna-pro-game-set').wholesaleMin,
    ).toBe(10);
    expect(
      catalogProducts.find((item) => item.slug === 'shababuna-custom-team-basketball').wholesaleMin,
    ).toBe(6);
  });

  it('never exposes an unverified manufacturing claim', () => {
    for (const product of products)
      expect(getProductPublishIssues(product)).not.toContain('unverified_manufacturing_claim');
    expect(products.filter((item) => item.madeInUSA)).toHaveLength(0);
  });

  it('copies the entire LHA shop with unchanged retail prices', () => {
    const lha = lhaStoreProducts();
    expect(lha).toHaveLength(sourceLhaProducts.length);
    for (const source of sourceLhaProducts) {
      const copy = lha.find((item) => item.legacySourceId === source.id);
      expect(copy).toBeTruthy();
      expect(copy.price).toBe(source.price);
    }
  });
});
