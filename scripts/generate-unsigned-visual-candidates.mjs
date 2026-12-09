import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { expectedVisualFiles } from './visual-baseline-contract.mjs';

const root = resolve('unsigned-visual-candidates');
if (process.env.PLAYWRIGHT_BASE_URL)
  throw new Error('Candidate runner requires a local test build.');
if (existsSync(root)) throw new Error('Refusing to overwrite an existing candidate folder.');
mkdirSync(root);

const run = (snapshotMode) => {
  const result = spawnSync(
    process.execPath,
    [
      'scripts/run-browser-tests.mjs',
      'e2e/visual.spec.js',
      `--update-snapshots=${snapshotMode}`,
      '--retries=0',
    ],
    {
      stdio: 'inherit',
      env: { ...process.env, SHABABUNA_UNSIGNED_VISUAL_DIR: root },
    },
  );
  if (existsSync('reports/playwright/results.json'))
    copyFileSync(
      'reports/playwright/results.json',
      resolve(root, `playwright-${snapshotMode}.json`),
    );
  if (result.status !== 0) throw new Error(`Playwright ${snapshotMode} did not pass.`);
  const { stats } = JSON.parse(
    readFileSync(resolve(root, `playwright-${snapshotMode}.json`), 'utf8'),
  );
  if (
    stats.expected !== expectedVisualFiles.length ||
    stats.flaky ||
    stats.skipped ||
    stats.unexpected
  )
    throw new Error(
      `Expected ${expectedVisualFiles.length} clean pixel tests: ${JSON.stringify(stats)}`,
    );
};

run('all');
const folder = resolve(root, 'visual.spec.js-snapshots');
const files = readdirSync(folder)
  .filter((name) => name.endsWith('.png'))
  .sort();
if (
  files.length !== expectedVisualFiles.length ||
  expectedVisualFiles.some((name) => !files.includes(name))
)
  throw new Error(`Expected the exact ${expectedVisualFiles.length}-file visual candidate set.`);
run('none');
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const provenance = {
  status: 'unsigned-candidate-only',
  sourceCommit: process.env.GITHUB_SHA || null,
  headCommit: process.env.SHABABUNA_PULL_HEAD || null,
  githubRun: process.env.GITHUB_RUN_ID || null,
  runner: process.env.ImageOS || null,
  runnerImageVersion: process.env.ImageVersion || null,
  playwright: JSON.parse(readFileSync('node_modules/@playwright/test/package.json', 'utf8'))
    .version,
  repeatComparisonPassed: true,
  candidateSha256: Object.fromEntries(files.map((file) => [file, digest(resolve(folder, file))])),
};
writeFileSync(
  resolve(root, 'unsigned-review-evidence.json'),
  `${JSON.stringify(provenance, null, 2)}\n`,
);
