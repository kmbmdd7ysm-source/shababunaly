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
