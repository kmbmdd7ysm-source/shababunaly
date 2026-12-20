import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { routes, viewports, locales, visualProjects, baselineName } from '../e2e/visual-matrix.js';
const expected = new Set();
for (const route of routes)
  for (const locale of locales)
    for (const viewport of viewports)
      for (const project of visualProjects)
        expected.add(`${baselineName(route, locale, viewport.name)}-${project}-linux.png`);
const manifest = JSON.parse(readFileSync('visual-baselines.json', 'utf8'));
const root = 'e2e/visual.spec.js-snapshots';
const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir).flatMap((name) => {
        const file = join(dir, name);
        return statSync(file).isDirectory() ? walk(file) : [file];
      })
    : [];
const files = walk(root).filter((file) => file.endsWith('.png'));
const actual = Object.fromEntries(
  files.map((file) => [
    relative(root, file).replaceAll('\\', '/'),
    createHash('sha256').update(readFileSync(file)).digest('hex'),
  ]),
);
const approved = manifest.approvedFiles || {};
const missingApproval = Object.keys(actual).filter((file) => approved[file] !== actual[file]);
const missingFile = Object.keys(approved).filter((file) => actual[file] !== approved[file]);
const missingCoverage = [...expected].filter((name) => !Object.hasOwn(actual, name));
const unexpected = Object.keys(actual).filter((name) => !expected.has(name));
const reviewerEvidence = Boolean(
  String(manifest.reviewer || '').trim() &&
  Number.isFinite(Date.parse(manifest.reviewedAt)) &&
  /^[a-f0-9]{40}$/.test(manifest.sourceCommit),
);
const productionReady =
  manifest.schemaVersion === 1 &&
  manifest.baselineDirectory === root &&
  expected.size > 0 &&
  missingCoverage.length === 0 &&
  unexpected.length === 0 &&
  missingApproval.length === 0 &&
  missingFile.length === 0 &&
  reviewerEvidence;
const report = {
  status: productionReady ? 'passed' : 'failed',
  generatedAt: new Date().toISOString(),
  productionReady,
  baselineCount: files.length,
  reviewerEvidence,
  expectedCount: expected.size,
  missingCoverage,
  unexpected,
  missingApproval,
  missingFile,
};
mkdirSync('reports/browser', { recursive: true });
writeFileSync(
  'reports/browser/visual-baseline-review.json',
  `${JSON.stringify(report, null, 2)}\n`,
);
if (!productionReady) {
  console.error('Visual baselines are missing or not hash-reviewed by a named reviewer.');
  process.exit(1);
}
console.info(`Visual baselines: ${files.length}; reviewed: ${productionReady}.`);
