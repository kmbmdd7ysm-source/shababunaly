import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolate, invoke } from './isolated-api.mjs';
import { categories } from '../src/data/categories.ts';
import { publicationCategories } from '../api/_catalog-publication.ts';

test('catalog cold starts from emitted JavaScript without TypeScript or browser source files', async (t) => {
  isolate(t);
  const output = await mkdtemp(join(tmpdir(), 'shb-catalog-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  await writeFile(join(output, 'package.json'), '{"type":"module"}');
  for (const file of await readdir('api', { recursive: true })) {
    if (!file.endsWith('.ts')) continue;
    const target = join(output, 'api', file.slice(0, -3) + '.js');
    await mkdir(dirname(target), { recursive: true });
    const source = await readFile(join('api', file), 'utf8');
    await writeFile(target, stripTypeScriptTypes(source));
  }
  const { default: handler } = await import(
    pathToFileURL(join(output, 'api/store-catalog.js')).href
  );
  const result = await invoke(handler, { method: 'GET' });
  assert.equal(result.code, 200);
  assert.deepEqual(result.data, { ok: false, configured: false });
});

test('the public validation boundary accepts exactly the storefront category and subcategory pairs', () => {
  const choices = categories
    .filter((c) => c.subcategories.length)
    .map((c) => [c.slug, c.subcategories.map((sub) => sub.slug)]);
  assert.deepEqual([...publicationCategories], choices);
});
