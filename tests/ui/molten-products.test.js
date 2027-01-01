import { expect, it } from 'vitest';
import { products } from '../../src/data/products';
import { products as references } from '../../api/_store-products';
import { storeProducts } from '../../src/context/CatalogContext';
import { getPurchasableVariants } from '../../src/utils/productOptions';

const balls = products.filter((product) => product.id.startsWith('molten-'));
const options = balls.flatMap((ball) =>
  ball.variants.map(({ sku }) => ({
    sku,
    slug: ball.slug,
    price: 100,
    preorder: true,
    available: null,
  })),
);

it('requires a live listing and keeps all preorder sizes in the checkout registry', () => {
  expect(storeProducts(balls, [])).toHaveLength(0);
  const active = storeProducts(balls, options);
  expect(active).toHaveLength(36);
  expect(active.flatMap(getPurchasableVariants)).toHaveLength(58);
  const previews = references.filter((ref) => !ref.listingRequired).flatMap((ref) => ref.skus);
  expect(previews.length).toBeLessThanOrEqual(500);
  for (const item of active) {
    const ref = references.find((entry) => entry.id === item.id);
    expect(ref).toMatchObject({
      slug: item.slug,
      listingRequired: true,
      reservationAvailable: true,
    });
    expect(ref.skus).toEqual(item.variants.map((variant) => variant.sku));
    expect(item).toMatchObject({
      category: 'basketballs',
      price: 100,
      currency: 'USD',
      reservationAvailable: true,
      readyToShip: false,
      stock: 0,
    });
    for (const variant of item.variants) {
      expect(previews).not.toContain(variant.sku);
      expect(variant).toMatchObject({
        availabilityState: 'preorder',
        unitPrice: 100,
        stock: 0,
        readyToShip: false,
      });
    }
  }
  expect(storeProducts(balls, [{ ...options[0], price: 125 }])[0].price).toBe(125);
});

it('keeps the edition, manufacturer code and photographs specific to each product', () => {
  const photos = balls.flatMap((ball) => [ball.image, ...ball.gallery]);
  expect(new Set(photos).size).toBe(photos.length);
  expect(new Set(balls.flatMap((ball) => ball.sourceSkus)).size).toBe(options.length);
  for (const ball of balls) {
    expect(
      [ball.image, ...ball.gallery].every((src) =>
        src.startsWith('/images/products/molten/' + ball.id.slice(7) + '-'),
      ),
    ).toBe(true);
    expect(ball.sourceSkus).toEqual(
      ball.sizes.map((size) =>
        ball.id
          .slice(7)
          .toUpperCase()
          .replace('BG', 'B' + size + 'G'),
      ),
    );
  }
  for (const [model, sizes] of Object.entries({
    2000: '567',
    2010: '567',
    3800: '567',
    4000: '567',
    4500: '67',
    5000: '67',
  })) {
    expect(balls.find((ball) => ball.id === 'molten-bg' + model)?.sizes).toEqual([...sizes]);
  }
  for (const event of ['w6g', 'e5z']) {
    expect(balls.find((ball) => ball.id === 'molten-bg2000-' + event)).toBeUndefined();
  }
});
