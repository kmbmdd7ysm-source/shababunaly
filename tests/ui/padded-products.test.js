import { expect, it } from 'vitest';
import { products } from '../../src/data/products';
import { products as checkout } from '../../api/_store-products';
import { storeProducts } from '../../src/context/CatalogContext';
import { getPurchasableVariants } from '../../src/utils/productOptions';

const clothing = products.filter((p) => p.id.startsWith('padded-'));
const offers = clothing.flatMap((p) =>
  p.variants.map(({ sku }) => ({ sku, slug: p.slug, price: 25, preorder: true, available: null })),
);

it('offers the six black padded styles by reservation in the five chosen sizes', () => {
  expect(storeProducts(clothing, [])).toHaveLength(0);
  const live = storeProducts(clothing, offers);
  expect(live).toHaveLength(6);
  expect(new Set(offers.map((o) => o.sku)).size).toBe(30);
  const photos = live.flatMap((p) => [p.image, ...p.gallery]);
  expect(new Set(photos).size).toBe(photos.length);
  for (const p of live) {
    const ref = checkout.find((r) => r.id === p.id);
    const variants = getPurchasableVariants(p);
    expect(variants.map((v) => v.size)).toEqual(['S', 'M', 'L', 'XL', 'XXL']);
    expect(ref).toMatchObject({
      listingRequired: true,
      reservationAvailable: true,
      skus: variants.map((v) => v.sku),
    });
    expect(p).toMatchObject({
      price: 25,
      currency: 'USD',
      category: 'clothing',
      subcategory: 'compression',
      readyToShip: false,
      reservationAvailable: true,
    });
    expect(p.image).toMatch(/-front\.webp$/);
    for (const v of variants)
      expect(v).toMatchObject({
        color: 'black',
        stock: 0,
        readyToShip: false,
        unitPrice: 25,
        availabilityState: 'preorder',
      });
  }
  expect(storeProducts(clothing, [{ ...offers[0], price: 35 }])[0].price).toBe(35);
});
