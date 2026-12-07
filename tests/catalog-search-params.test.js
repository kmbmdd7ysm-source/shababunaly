import assert from 'node:assert/strict';
import test from 'node:test';
import { readCatalogSearchParams } from '../src/utils/catalogSearchParams.ts';

const sorts = ['featured', 'price-asc', 'price-desc'];

test('retains localized query and known sort and deduplicates repeated choices', () => {
  const p = new URLSearchParams({ q: ' كوبي ', sort: 'price-asc', min: '0', max: '70.25' });
  p.append('brand', 'Nike');
  p.append('brand', 'Nike');
  const r = readCatalogSearchParams(p, sorts);
  assert.equal(r.q, 'كوبي');
  assert.equal(r.sort, 'price-asc');
  assert.deepEqual(r.brands, ['Nike']);
  assert.equal(r.priceMin, '0');
  assert.equal(r.priceMax, '70.25');
});

test('ignores invalid sorting, negative or non-finite decimals, and reversed price ranges', () => {
  for (const [a, b] of [
    ['-1', 'Infinity'],
    ['70', '20'],
    ['9'.repeat(100), 'NaN'],
  ]) {
    const r = readCatalogSearchParams(
      new URLSearchParams({ min: a, max: b, sort: 'unknown' }),
      sorts,
    );
    assert.equal(r.priceMin, '');
    assert.equal(r.priceMax, '');
    assert.equal(r.sort, 'featured');
  }
});

test('bounds pasted search and excessive repeated selection input', () => {
  const p = new URLSearchParams({ q: 'ك'.repeat(500) });
  for (let i = 0; i < 40; i++) p.append('size', String(i));
  p.append('color', 'X'.repeat(180));
  const r = readCatalogSearchParams(p, sorts);
  assert.equal(r.q.length, 160);
  assert.equal(r.sizes.length, 16);
  assert.equal(r.colors[0].length, 80);
});
