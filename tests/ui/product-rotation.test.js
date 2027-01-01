import { expect, it } from 'vitest';
import { browseProducts, isPreview, rotateProducts } from '../../src/utils/productRotation';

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
