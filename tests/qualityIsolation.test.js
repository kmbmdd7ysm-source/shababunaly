import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('required source scan rejects empty roots and detects nested TSX and API code', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'shb-scan-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const run = () =>
    spawnSync(process.execPath, [resolve('scripts/check-source.mjs')], { cwd, encoding: 'utf8' });
  mkdirSync(join(cwd, 'src/pages'), { recursive: true });
  mkdirSync(join(cwd, 'api'));
  assert.match(run().stderr, /No source files.*src/);
  writeFileSync(join(cwd, 'src/pages/page.tsx'), 'export const page = <main/>');
  assert.match(run().stderr, /No source files.*api/);
  writeFileSync(join(cwd, 'api/test.ts'), 'export {}');
  assert.equal(run().status, 0);
  writeFileSync(join(cwd, 'src/pages/page.tsx'), ['// FIX', 'ME'].join(''));
  const result = run();
  assert.match(result.stderr, /page\.tsx/);
  assert.equal(result.status, 1);
});

test('unmocked delivery fails even if application catches the exception', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      './tests/isolate-network.mjs',
      '-e',
      "fetch('https://blocked.invalid/').catch(() => {})",
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unexpected network call/);
});
