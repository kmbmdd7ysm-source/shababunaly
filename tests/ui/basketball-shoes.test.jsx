import { render } from '@testing-library/react';
import { it, expect } from 'vitest';
import { basketballShoes } from '../../src/data/basketballShoes';
import { basketballReferences } from '../../api/_basketball-products';
import { products as previews } from '../../api/_store-products';
import { storeProducts, readStoreProducts } from '../../src/context/CatalogContext';
import { storefrontOriginFor } from '../../src/config';
import { orderLineProduct } from '../../src/utils/orderLineProduct';
import ShoeSize, { usSize } from '../../src/components/shop/ShoeSize';
const feed = basketballReferences.flatMap(({ slug, skus }) =>
  skus.map((sku) => ({
    slug,
    sku,
    price: 135,
    available: null,
    preorder: true,
    minimum: null,
    wholesale: null,
  })),
);
it('joins a complete reservation batch, including the last SKU, without requesting extra preview entries', () => {
  expect(feed).toHaveLength(2109);
  expect(new Set(feed.map((v) => v.sku)).size).toBe(2109);
  const requested = previews.filter((p) => !p.listingRequired).flatMap((p) => p.skus);
  expect(requested).toHaveLength(491);
  expect(requested.length).toBeLessThanOrEqual(500);
  const catalogSkus = new Set(previews.flatMap((p) => p.skus));
  expect(feed.some((row) => catalogSkus.has(row.sku))).toBe(false);
  const live = readStoreProducts(basketballShoes, feed);
  expect(live).toHaveLength(182);
  expect(new Set(live.map((p) => p.slug)).size).toBe(182);
  expect(new Set(live.flatMap((p) => p.colors[0].gallery)).size).toBe(1095);
  for (const p of live) {
    expect(p).toMatchObject({
      category: 'footwear',
      subcategory: 'in-court',
      price: 135,
      readyToShip: false,
      reservationAvailable: true,
      wholesaleAvailable: false,
    });
    expect(storefrontOriginFor('/products/' + p.slug)).toBe('https://shababunaly.com');
    expect(p.image).toBe(
      '/images/products/sh-basketball/' + p.sourceSku.toLowerCase() + '/01.webp',
    );
    expect(
      p.variants.every(
        (v) =>
          usSize(p, v.size) &&
          v.stock === 0 &&
          v.availabilityState === 'preorder' &&
          !v.readyToShip,
      ),
    ).toBe(true);
    expect(orderLineProduct({ id: p.id, sku: p.variants.at(-1).sku }).image).toBe(p.image);
  }
  expect(storeProducts(basketballShoes, [])).toEqual([]);
});
it('rejects unpublished and changed shoe offers and removes their sizes from the buying controls', () => {
  const [first, second] = feed;
  const live = storeProducts(basketballShoes, [second]);
  expect(live[0].sizes).toEqual([basketballShoes[0].sizes[1]]);
  expect(live[0].variants[0].sku).toBe(second.sku);
  for (const patch of [
    { size: '12' },
    { color: 'other' },
    { minimum: 10 },
    { wholesale: 80 },
    { displayOnly: true },
    { sharedStock: true },
    { preorder: false, available: 5 },
    { quoteOnly: true, price: 0, preorder: false, available: 0 },
    { slug: 'different' },
  ]) {
    expect(storeProducts(basketballShoes, [{ ...first, ...patch }])).toEqual([]);
  }
  expect(storeProducts(basketballShoes, [{ ...first, price: 127.5 }])[0].price).toBe(127.5);
});
it('keeps youth sizes separate from adult fits and labels a single option in both systems', () => {
  const find = (code) => basketballShoes.find((p) => p.sourceSku === code);
  const gs = find('FV6097-300');
  expect(gs.sizes).toEqual(['39', '40']);
  expect(usSize(gs, '40')).toBe('7Y');
  expect(usSize(gs, '41')).toBeUndefined();
  expect(usSize(find('167937C'), '40')).toBe('M 7');
  expect(usSize(find('FZ1517-101'), '40')).toBe('W 8.5');
  expect(usSize(find('640220-001'), '40')).toBe('M 7');
  expect(usSize({ usSizes: { 42: true } }, '42')).toBeUndefined();
  expect(usSize({}, '40')).toBeUndefined();
  const { container, rerender } = render(<ShoeSize eu="39" us={usSize(gs, '39')} />);
  expect(container.querySelector('bdi').dir).toBe('ltr');
  expect(container.querySelector('small').textContent).toBe('US 6.5Y');
  rerender(<ShoeSize eu="XL" />);
  expect(container.textContent).toBe('XL');
});
