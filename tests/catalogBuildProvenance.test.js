import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directoryManifest } from '../scripts/lib/release-evidence.mjs';

test('catalogue release includes the marker and rejects changes to it or a product asset', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'catalog-build-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dist = join(cwd, 'dist');
  mkdirSync(dist);
  const photo = join(dist, 'shoe.webp');
  const marker = join(dist, 'build-info.json');
  writeFileSync(photo, 'fixture');
  const payload = directoryManifest(dist);
  const manifest = () => directoryManifest(dist, { exclude: ['BUILD_PROVENANCE.json'] });
  for (let i = 0; i < 2; i++) {
    execFileSync(process.execPath, [resolve('scripts/generate-build-provenance.mjs')], {
      cwd,
      env: { PATH: process.env.PATH, GITHUB_SHA: 'a'.repeat(40), GITHUB_REF_NAME: 'test' },
    });
    const report = JSON.parse(readFileSync(join(cwd, 'reports/build/build-provenance.json')));
    const info = JSON.parse(readFileSync(marker));
    assert.equal(info.commitSha, 'a'.repeat(40));
    assert.equal(info.distHash, payload.sha256);
    assert.equal(report.distSha256, manifest().sha256);
    assert.deepEqual(
      report.files.map((f) => f.path),
      ['build-info.json', 'shoe.webp'],
    );
    writeFileSync(marker, '{}');
    assert.notEqual(report.distSha256, manifest().sha256);
    writeFileSync(marker, JSON.stringify(info, null, 2) + '\n');
    assert.equal(report.distSha256, manifest().sha256);
    writeFileSync(photo, 'different');
    assert.notEqual(report.distSha256, manifest().sha256);
    writeFileSync(photo, 'fixture');
  }
});
