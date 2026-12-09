import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  expectedVisualFiles,
  readVisualManifest,
  reviewedVisualDirectory,
} from './visual-baseline-contract.mjs';

const required =
  process.argv.includes('--release') ||
  process.env.REQUIRE_REVIEWED_VISUAL_BASELINES === 'true' ||
  process.env.NODE_ENV === 'production';
if (required && process.env.SHABABUNA_UNSIGNED_VISUAL_DIR)
  throw new Error('Unsigned visual captures cannot be used for release validation.');

const manifest = readVisualManifest();
const root = reviewedVisualDirectory(manifest);
const entries = existsSync(root) ? readdirSync(root, { withFileTypes: true }) : [];
const safeRoot = !existsSync(root) || realpathSync(root) === root;
const files = safeRoot
  ? entries.filter((entry) => entry.isFile() && entry.name.endsWith('.png'))
  : [];
const actual = Object.fromEntries(
  files.map(({ name }) => [
    name,
    createHash('sha256')
      .update(readFileSync(join(root, name)))
      .digest('hex'),
  ]),
);
const approved = manifest.approvedFiles || {};
const missingApproval = Object.keys(actual).filter((name) => approved[name] !== actual[name]);
const missingFile = Object.keys(approved).filter((name) => actual[name] !== approved[name]);
const missingExpected = expectedVisualFiles.filter((name) => !Object.hasOwn(actual, name));
const unexpectedFiles = entries
  .filter(
    (entry) =>
      entry.isSymbolicLink() ||
      (entry.name.endsWith('.png') && !expectedVisualFiles.includes(entry.name)),
  )
  .map((entry) => entry.name);
const reviewerEvidence = Boolean(
  String(manifest.reviewer || '').trim() && String(manifest.reviewedAt || '').trim(),
);
const productionReady =
  safeRoot &&
  missingExpected.length === 0 &&
  unexpectedFiles.length === 0 &&
  missingApproval.length === 0 &&
  missingFile.length === 0 &&
  reviewerEvidence;
const report = {
  status: productionReady ? 'passed' : required ? 'failed' : 'review_required',
  generatedAt: new Date().toISOString(),
  productionReady,
  baselineCount: files.length,
  expectedCount: expectedVisualFiles.length,
  reviewerEvidence,
  missingApproval,
  missingFile,
  missingExpected,
  unexpectedFiles,
};
mkdirSync('reports/browser', { recursive: true });
writeFileSync(
  'reports/browser/visual-baseline-review.json',
  `${JSON.stringify(report, null, 2)}\n`,
);
if (required && !productionReady) {
  console.error(
    `Visual baselines must have a named reviewer and exact reviewed bytes for all ${expectedVisualFiles.length} screenshots.`,
  );
  process.exit(1);
}
console.info(
  `Visual baselines: ${files.length}/${expectedVisualFiles.length}; reviewed: ${productionReady}.`,
);
