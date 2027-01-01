import { cardKey, cardUrl, colorCards } from '../../src/utils/productCards';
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

it('leads with a coordinated outfit and exposes every photographed colour without duplicates', async () => {
  const { products } = await import('../../src/data/products');
  const { psdProducts } = await import('../../src/data/psdProducts');
  const { compressionProducts } = await import('../../src/data/compressionProducts');
  expect(new Set(psdProducts.map(productKind))).toEqual(new Set(['boxer-briefs']));
  const pool = [...products, ...psdProducts, ...compressionProducts];
  const expected = colorCards(pool);
  const seen = new Set();
  for (let n = 0; n < 10; n++) {
    const key = 'edit-' + n;
    const cards = browseProducts(pool, key);
    expect(cards.slice(0, 4).map(productKind)).toEqual(['footwear', 'tees', 'bags', 'basketballs']);
    expect(cards.map(cardKey).sort()).toEqual(expected.map(cardKey).sort());
    expect(new Set(cards.map(cardUrl)).size).toBe(cards.length);
    expect(new Set(cards.map((p) => p.image)).size).toBe(cards.length);
    expect(
      cards.slice(0, 12).filter((p) => p.subcategory === 'boxer-briefs').length,
    ).toBeLessThanOrEqual(1);
    expect(cards.slice(0, 12).filter(isPreview).length).toBeLessThanOrEqual(1);
    const positions = cards.flatMap((p, i) => (isPreview(p) ? [i] : []));
    expect(positions.every((pos, i) => !i || pos - positions[i - 1] >= 7)).toBe(true);
    expect(browseProducts([...pool].reverse(), key).map(cardKey)).toEqual(cards.map(cardKey));
    seen.add(cards[0].id);
  }
  expect(seen.size).toBeGreaterThan(1);
});

it('spaces editions of a shoe while keeping every colour, including the ones on later pages', async () => {
  const { products } = await import('../../src/data/products');
  const footwear = products.filter((p) => p.category === 'footwear');
  for (let visit = 0; visit < 25; visit++) {
    const cards = browseProducts(footwear, 'shoes' + visit);
    expect(cards).toHaveLength(footwear.length);
    expect(new Set(cards.slice(0, 8).map(modelKey)).size).toBe(8);
    expect(new Set(cards.map(cardUrl)).size).toBe(cards.length);
  }
});

it('keeps large colour families apart through the final rows of a department', async () => {
  const { products } = await import('../../src/data/products');
  const departments = [
    products.filter((p) => p.category === 'footwear'),
    products.filter((p) => p.category === 'basketballs'),
    products.filter((p) => p.subcategory === 'bags'),
  ];
  for (const items of departments) {
    for (let visit = 0; visit < 20; visit++) {
      const cards = browseProducts(items, 'rows-' + visit);
      const models = cards.map(modelKey);
      expect(models.every((model, i) => i === 0 || model !== models[i - 1])).toBe(true);
      expect(new Set(cards.map(cardUrl)).size).toBe(cards.length);
    }
  }
});

it('excludes only the exact colour from another shelf, even with shared names and alternate links', () => {
  const black = {
    id: 'one',
    slug: 'black',
    name: { en: 'Backpack — Black' },
    subcategory: 'bags',
    image: '/black.jpg',
  };
  const blue = {
    ...black,
    id: 'two',
    slug: 'blue',
    name: { en: 'Backpack — Blue' },
    image: '/blue.jpg',
  };
  const alias = { ...blue, id: 'alias', image: '/blue.jpg?v=2', slug: 'alias' };
  expect(modelKey(black)).toBe(modelKey(blue));
  expect(browseProducts([black, blue, alias, black], 'one')).toEqual(
    expect.arrayContaining([black, blue]),
  );
  expect(browseProducts([black, blue, alias, black], 'one')).toHaveLength(2);
  expect(browseProducts([black, blue], 'page', [black])).toEqual([blue]);
});

it('keeps each colour tied to the right photos, prices and SKU across refreshes and filters', () => {
  const top = {
    id: 'tee',
    slug: 'tee',
    price: 5,
    image: '/red.webp',
    colors: [
      { key: 'red', image: '/red.webp' },
      { key: 'navy', image: '/blue.webp', gallery: ['/blue.webp', '/back.webp'] },
    ],
    variants: [
      { color: 'navy', size: 'L', sku: 'NV', unitPrice: 29 },
      { color: 'red', size: 'M', sku: 'RD', unitPrice: 25 },
    ],
  };
  const views = colorCards([top]);
  expect(colorCards(views)).toEqual(views);
  expect(views.map(cardUrl)).toEqual(['/products/tee?color=red', '/products/tee?color=navy']);
  expect(views[1]).toMatchObject({
    price: 29,
    image: '/blue.webp',
    hoverImage: '/back.webp',
    sizes: ['L'],
    variants: [{ sku: 'NV' }],
  });
  expect(rotateProducts([top], 'shop', [views[1]])).toEqual([views[0]]);
  expect(top.variants).toHaveLength(2);
});
