import { expect, it } from 'vitest';
import {
  browseProducts,
  isPreview,
  rotateProducts,
  modelKey,
  productKind,
} from '../../src/utils/productRotation';

const available = Array.from({ length: 15 }, (_, i) => ({ id: 'p' + i }));
const previews = Array.from({ length: 10 }, (_, i) => ({
  id: 'soon' + i,
  ...(i % 2 ? { comingSoon: true } : { status: 'coming_soon' }),
}));
const all = Object.freeze([...previews, ...available]);

it('rotates across visits but preserves the order across feed refreshes and Back', () => {
  const leaders = new Set();
  const sampled = new Set();
  for (let visit = 0; visit < 100; visit++) {
    const key = 'visit' + visit;
    const cards = browseProducts(all, key);
    expect(browseProducts([...all].reverse(), key)).toEqual(cards);
    expect(cards.filter((p) => !isPreview(p))).toEqual(rotateProducts(available, key));
    const positions = cards.flatMap((p, i) => (isPreview(p) ? [i] : []));
    expect(positions).toHaveLength(2);
    expect(positions[0]).toBeGreaterThanOrEqual(6);
    expect(positions[1] - positions[0]).toBeGreaterThanOrEqual(7);
    leaders.add(cards[0].id);
    for (const p of cards.filter(isPreview)) sampled.add(p.id);
  }
  expect(leaders.size).toBeGreaterThan(5);
  expect(sampled.size).toBeGreaterThan(4);
});

it('keeps small and preview-only collections usable without a wall of future releases', () => {
  expect(browseProducts([], 'page')).toEqual([]);
  expect(browseProducts(previews, 'page')).toHaveLength(1);
  expect(browseProducts([available[0], ...previews], 'page')[0]).toBe(available[0]);
  expect(browseProducts(available, 'page')).toHaveLength(available.length);
});

it('balances the real assortment even when one supplier has far more listings', async () => {
  const { products } = await import('../../src/data/products');
  const { psdProducts } = await import('../../src/data/psdProducts');
  const { compressionProducts } = await import('../../src/data/compressionProducts');
  expect(new Set(psdProducts.map(productKind))).toEqual(new Set(['boxer-briefs']));
  const pool = [...products, ...psdProducts, ...compressionProducts];
  const seen = new Set();
  for (let n = 0; n < 30; n++) {
    const key = 'catalog-' + n;
    const cards = browseProducts(pool, key);
    const kinds = cards.map(productKind);
    expect(new Set(cards.slice(0, 4).map((p) => p.category)).size).toBe(4);
    expect(new Set(kinds.slice(0, 12)).size).toBeGreaterThanOrEqual(6);
    expect(kinds.filter((kind) => kind === 'boxer-briefs')).toHaveLength(1);
    expect(new Set(cards.map((p) => modelKey(p))).size).toBe(cards.length);
    expect(cards.slice(0, 12).filter(isPreview).length).toBeLessThanOrEqual(1);
    // Keep small departments present after the first Load More, too.
    for (let start = 0; start + 12 <= cards.length; start += 12) {
      const page = cards.slice(start, start + 12);
      expect(page.filter((p) => p.category !== 'clothing').length).toBeGreaterThanOrEqual(3);
    }
    expect(cards.slice(-12).some((p) => p.category !== 'clothing')).toBe(true);
    expect(kinds.some((kind, i) => kind === kinds[i - 1])).toBe(false);
    let compressionRun = 0;
    for (const p of cards) {
      compressionRun = p.subcategory === 'compression' ? compressionRun + 1 : 0;
      expect(compressionRun).toBeLessThanOrEqual(3);
    }
    const academy = browseProducts(
      products.filter((p) => p.storefronts?.includes('lha')),
      key,
    ).map(productKind);
    expect(academy.some((kind, i) => kind === academy[i - 1])).toBe(false);
    const positions = cards.flatMap((p, i) => (isPreview(p) ? [i] : []));
    expect(positions.every((pos, i) => !i || pos - positions[i - 1] >= 7)).toBe(true);
    seen.add(cards[0].category);
  }
  expect(seen.size).toBeGreaterThan(1);
  expect(browseProducts(psdProducts, 'designs', [], true)).toHaveLength(psdProducts.length);
});

it('keeps one card for a model across highlights, the grid and the detail page', () => {
  const bag = {
    category: 'accessories',
    subcategory: 'bags',
    brand: 'Nike',
    id: 'bag-black',
    name: { en: 'Varsity Elite — Black' },
    image: '/bag-1.jpg',
  };
  const second = {
    ...bag,
    id: 'bag-blue',
    name: { en: 'Varsity Elite — Blue' },
    image: '/bag-2.jpg',
  };
  const shadow = {
    ...second,
    id: 'another',
    name: { en: 'Another listing' },
    image: '/bag-2.jpg?size=small',
  };
  const set = [bag, second, shadow, bag];
  const cards = browseProducts(set, 'mix');
  expect(cards).toHaveLength(1);
  expect(cards[0].styleOptions).toHaveLength(3);
  expect(browseProducts([second], 'page', [bag])).toEqual([]);
  expect(rotateProducts([bag], 'other', [second])).toEqual([]);
});
