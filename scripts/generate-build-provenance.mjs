import { directoryManifest } from './lib/release-evidence.mjs';
import { createHash } from 'node:crypto';
import { execSync, execFileSync } from 'node:child_process';

/** Git may be unavailable in some CI images; provenance must not break a build. */
const execSyncSafe = (cmd) => {
  try {
    return execSync(cmd, { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
};
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const dist = join(root, 'dist');
const git = (args, fallback = 'unknown') => {
  try {
    return (
      execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() ||
      fallback
    );
  } catch {
    return fallback;
  }
};
const commitSha =
  process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA || git(['rev-parse', 'HEAD']);
const branch =
  process.env.GITHUB_REF_NAME ||
  process.env.VERCEL_GIT_COMMIT_REF ||
  git(['branch', '--show-current']);
const buildId = process.env.VITE_BUILD_ID || commitSha;
// The storefront badge describes the payload without self-referential files.
// Include the completed badge in the release manifest so a changed commit,
// timestamp or payload hash fails the same verification as a changed asset.
const generatedAt = new Date().toISOString();
const payload = directoryManifest(dist, { exclude: ['BUILD_PROVENANCE.json', 'build-info.json'] });
writeFileSync(
  'dist/build-info.json',
  JSON.stringify(
    {
      branch: process.env.VITE_BUILD_BRANCH || branch,
      commitSha,
      distHash: payload.sha256,
      builtAt: generatedAt,
      review: Boolean(process.env.VITE_SHOW_BUILD_MARKER),
    },
    null,
    2,
  ) + '\n',
);
const { entries, sha256: distHash } = directoryManifest(dist, {
  exclude: ['BUILD_PROVENANCE.json'],
});
const assetFiles = entries.filter((entry) =>
  /\.(?:js|css|woff2?|png|jpe?g|webp|avif|svg)$/i.test(entry.path),
);
const chunks = assetFiles
  .filter((entry) => /\.js$/i.test(entry.path))
  .sort((a, b) => b.bytes - a.bytes);
const dirty = git(['status', '--porcelain'], '') !== '';
const lockfileHash = (() => {
  try {
    return createHash('sha256')
      .update(readFileSync(join(root, 'package-lock.json')))
      .digest('hex');
  } catch {
    return 'missing';
  }
})();
let viteVersion = 'unknown';
try {
  viteVersion = JSON.parse(
    readFileSync(join(root, 'node_modules/vite/package.json'), 'utf8'),
  ).version;
} catch {
  /* optional */
}
let npmVersion = 'unknown';
try {
  npmVersion = execSyncSafe('npm -v');
} catch {
  /* optional */
}
const provenance = {
  status: 'passed',
  schemaVersion: 2,
  generatedAt,
  payloadSha256: payload.sha256,
  buildId,
  commitSha,
  branch,
  ref: process.env.GITHUB_REF || process.env.VERCEL_GIT_COMMIT_REF || branch,
  dirty,
  workingTreeClean: !dirty,
  runId: process.env.GITHUB_RUN_ID || null,
  runAttempt: process.env.GITHUB_RUN_ATTEMPT || null,
  deploymentId: process.env.VERCEL_DEPLOYMENT_ID || null,
  node: process.version,
  npm: npmVersion,
  vite: viteVersion,
  mode: process.env.NODE_ENV || 'production',
  lockfileSha256: lockfileHash,
  fileCount: entries.length,
  totalBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
  distSha256: distHash,
  files: entries,
};
const bundle = {
  status: 'passed',
  generatedAt: provenance.generatedAt,
  buildId,
  javascriptBytes: chunks.reduce((sum, entry) => sum + entry.bytes, 0),
  cssBytes: assetFiles
    .filter((entry) => /\.css$/i.test(entry.path))
    .reduce((sum, entry) => sum + entry.bytes, 0),
  largestJavaScriptChunks: chunks.slice(0, 20),
  assetCount: assetFiles.length,
};
mkdirSync('reports/build', { recursive: true });
writeFileSync('reports/build/build-provenance.json', `${JSON.stringify(provenance, null, 2)}\n`);
writeFileSync('reports/build/bundle-report.json', `${JSON.stringify(bundle, null, 2)}\n`);
writeFileSync(
  'reports/build/dist.sha256',
  `${entries.map((entry) => `${entry.sha256}  ${entry.path}`).join('\n')}\n`,
);
writeFileSync(
  'dist/BUILD_PROVENANCE.json',
  `${JSON.stringify({ buildId, commitSha, distSha256: distHash, generatedAt: provenance.generatedAt }, null, 2)}\n`,
);
writeFileSync(
  'reports/build-status.txt',
  `Status: PASSED\nBuild ID: ${buildId}\nCommit: ${commitSha}\nDist SHA-256: ${distHash}\nFiles: ${entries.length}\n`,
);
console.info(
  `Production build provenance recorded: ${entries.length} files, dist SHA-256 ${distHash}.`,
);
