import { expect, it, vi } from 'vitest';
import { orderLineProduct } from '../../src/utils/orderLineProduct';

vi.mock('../../src/data/products.ts', () => ({
  products: [
    {
      id: 'retired-shoe',
      image: '/images/products/white.webp',
      colors: [{ key: 'white', image: '/images/products/white.webp' }, { key: 'black' }],
      variants: [
        { sku: 'WHITE-43', color: 'white', size: '43' },
        { sku: 'BLACK-43', color: 'black', size: '43' },
      ],
    },
    {
      id: 'one-colour',
      image: '/images/products/black.webp',
      colors: [{ key: 'black' }],
      variants: [{ sku: 'BLACK-M', color: 'black', size: 'M' }],
    },
    {
      id: 'third-party',
      image: 'https://images.example.invalid/one.webp',
      colors: [{ key: 'black' }],
      variants: [{ sku: 'EXT-M', color: 'black', size: 'M' }],
    },
  ],
}));

it('never substitutes the first colour photo for a missing receipt view', () => {
  const order = { id: 'retired-shoe', sku: 'BLACK-43', image: '/images/products/white.webp' };
  expect(orderLineProduct(order)).toBeUndefined();
  expect(orderLineProduct({ ...order, sku: 'WHITE-43', variant: '43' })).toBeUndefined();
  expect(
    orderLineProduct({ ...order, sku: 'WHITE-43', variant: { size: 43, color: 'WHITE' } }),
  ).toEqual({
    image: '/images/products/white.webp',
    color: 'white',
    size: '43',
  });
});

it('supports legacy single-colour receipt photos only when shipped with the storefront', () => {
  expect(orderLineProduct({ id: 'third-party', sku: 'EXT-M' })).toBeUndefined();
  expect(orderLineProduct({ id: 'one-colour', sku: 'BLACK-M' })).toEqual({
    image: '/images/products/black.webp',
    color: 'black',
    size: 'M',
  });
});
