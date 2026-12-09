import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import {
  expectedVisualFiles,
  reviewedVisualDirectory,
  visualFileName,
  visualSnapshotSettings,
} from '../scripts/visual-baseline-contract.mjs';

const sourceCommit = '1'.repeat(40);
const snapshot = visualFileName('home-en-mobile.png', 'desktop-chromium');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function setup(t) {
  const repo = mkdtempSync(join(tmpdir(), 'visual-contract-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const scripts = join(repo, 'scripts');
  mkdirSync(scripts);
  for (const file of ['visual-baseline-contract.mjs', 'validate-visual-baselines.mjs']) {
    copyFileSync(new URL(`../scripts/${file}`, import.meta.url), join(scripts, file));
  }
  const manifest = {
    schemaVersion: 1,
    reviewer: 'Synthetic test fixture',
    reviewedAt: '2026-12-09',
    sourceCommit,
    baselineDirectory: `reports/visual/baselines/${sourceCommit}`,
    approvedFiles: {},
  };
  const directory = reviewedVisualDirectory(manifest, repo);
  const save = () => writeFileSync(join(repo, 'visual-baselines.json'), JSON.stringify(manifest));
  mkdirSync(directory, { recursive: true });
  // The unit test checks bytes, not browser rendering. No candidate or real references are written.
  for (const name of expectedVisualFiles) {
    const bytes = Buffer.from(`synthetic-reference:${name}`);
    writeFileSync(join(directory, name), bytes);
    manifest.approvedFiles[name] = hash(bytes);
  }
  save();
  const run = (extraEnv = {}) => {
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      SHABABUNA_UNSIGNED_VISUAL_DIR: '',
      ...extraEnv,
    };
    const result = spawnSync(
      process.execPath,
      ['scripts/validate-visual-baselines.mjs', '--release'],
      { cwd: repo, env, encoding: 'utf8' },
    );
    return {
      result,
      report: JSON.parse(readFileSync(join(repo, 'reports/browser/visual-baseline-review.json'))),
    };
  };
  return { repo, directory, manifest, save, run };
}

test('visual manifest covers all 378 names and supplies the screenshot directory', (t) => {
  const { repo, directory, run } = setup(t);
  assert.equal(new Set(expectedVisualFiles).size, 378);
  assert.equal(visualSnapshotSettings({}, repo).directory, directory);
  assert.equal(basename(snapshot), `home-en-mobile-desktop-chromium-${process.platform}.png`);
  const { report, result } = run();
  assert.equal(result.status, 0);
  assert.equal(report.productionReady, true);
  assert.equal(report.baselineCount, 378);
});

test('a matching but incomplete manifest does not pass release review', (t) => {
  const { directory, manifest, save, run } = setup(t);
  rmSync(join(directory, snapshot));
  delete manifest.approvedFiles[snapshot];
  save();
  const { report, result } = run();
  assert.equal(result.status, 1);
  assert.deepEqual(report.missingExpected, [snapshot]);
});

test('a changed reviewed file is rejected without rewriting either file', (t) => {
  const { directory, manifest, run } = setup(t);
  const tampered = Buffer.from('different bytes');
  writeFileSync(join(directory, snapshot), tampered);
  const { report, result } = run();
  assert.equal(result.status, 1);
  assert.deepEqual(report.missingApproval, [snapshot]);
  assert.deepEqual(readFileSync(join(directory, snapshot)), tampered);
  assert.notEqual(manifest.approvedFiles[snapshot], hash(tampered));
});

test('unnamed review and an unexpected image are rejected', (t) => {
  const { directory, manifest, save, run } = setup(t);
  manifest.reviewer = '';
  writeFileSync(join(directory, 'unreviewed.png'), 'synthetic extra');
  save();
  const { report, result } = run();
  assert.equal(result.status, 1);
  assert.equal(report.reviewerEvidence, false);
  assert.deepEqual(report.unexpectedFiles, ['unreviewed.png']);
});

test('unsigned capture uses a separate path and cannot invoke the release validator', (t) => {
  const { repo, directory, run } = setup(t);
  const review = run();
  assert.equal(review.result.status, 0);
  const scratch = join(repo, 'unsigned-visual-candidates');
  const env = { SHABABUNA_UNSIGNED_VISUAL_DIR: scratch };
  assert.equal(
    visualSnapshotSettings(env, repo).directory,
    join(scratch, 'visual.spec.js-snapshots'),
  );
  assert.throws(
    () => visualSnapshotSettings({ SHABABUNA_UNSIGNED_VISUAL_DIR: directory }, repo),
    /cannot use reviewed or release paths/,
  );
  const { result } = run(env);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cannot be used for release validation/);
});
