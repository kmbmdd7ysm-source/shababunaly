import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const visualRepoRoot = fileURLToPath(new URL('..', import.meta.url));
export const visualProjects = {
  desktopChromium: 'desktop-chromium',
  desktopFirefox: 'desktop-firefox',
  desktopWebkit: 'desktop-webkit',
  mobileChromium: 'mobile-chromium',
  mobileWebkit: 'mobile-webkit',
  reducedMotion: 'reduced-motion',
  arabicRtl: 'arabic-rtl',
};
const routes = [
  '/',
  '/shop',
  '/products/all-i-know-is-win-tee',
  '/customize',
  '/special-request',
  '/teams-wholesale',
  '/lha-store',
  '/checkout',
  '/account',
];
const viewports = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 834, height: 1112 },
  { name: 'desktop', width: 1440, height: 1000 },
];
export const visualCases = routes.flatMap((route) =>
  ['en', 'ar'].flatMap((locale) =>
    viewports.map((viewport) => ({
      route,
      locale,
      viewport,
      name: `${route === '/' ? 'home' : route.slice(1).replaceAll('/', '-')}-${locale}-${viewport.name}.png`,
    })),
  ),
);

const filePattern = '{arg}-{projectName}-{platform}{ext}';
export function visualFileName(name, project) {
  return filePattern
    .replace('{arg}', name.slice(0, -4))
    .replace('{projectName}', project)
    .replace('{platform}', process.platform)
    .replace('{ext}', '.png');
}
export const expectedVisualFiles = visualCases.flatMap(({ name }) =>
  Object.values(visualProjects).map((project) => visualFileName(name, project)),
);

export function readVisualManifest(repoRoot = visualRepoRoot) {
  return JSON.parse(readFileSync(resolve(repoRoot, 'visual-baselines.json'), 'utf8'));
}

export function reviewedVisualDirectory(manifest, repoRoot = visualRepoRoot) {
  const expected = `reports/visual/baselines/${manifest.sourceCommit}`;
  if (
    manifest.schemaVersion !== 1 ||
    !/^[a-f0-9]{40}$/.test(manifest.sourceCommit || '') ||
    manifest.baselineDirectory !== expected
  ) {
    throw new Error('Visual baseline directory must match the reviewed source commit.');
  }
  return resolve(repoRoot, expected);
}

export function visualSnapshotSettings(env = process.env, repoRoot = visualRepoRoot) {
  const unsignedRoot = resolve(repoRoot, 'unsigned-visual-candidates');
  const unsigned = Boolean(env.SHABABUNA_UNSIGNED_VISUAL_DIR);
  if (
    unsigned &&
    (resolve(env.SHABABUNA_UNSIGNED_VISUAL_DIR) !== unsignedRoot ||
      env.REQUIRE_REVIEWED_VISUAL_BASELINES === 'true' ||
      env.NODE_ENV === 'production')
  ) {
    throw new Error('Unsigned visual captures cannot use reviewed or release paths.');
  }
  const directory = unsigned
    ? resolve(unsignedRoot, 'visual.spec.js-snapshots')
    : reviewedVisualDirectory(readVisualManifest(repoRoot), repoRoot);
  return { unsigned, directory, pathTemplate: `${directory}/${filePattern}` };
}
