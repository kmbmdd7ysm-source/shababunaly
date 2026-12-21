// Instrument the original TypeScript/JS before either Node or Vite removes types.
// The same counters are used on both sides. Include files no test imports.
import { mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import coverage from 'istanbul-lib-coverage';
import instrumentation from 'istanbul-lib-instrument';

const dir = resolve('coverage/commercial');
const results = join(dir, 'results');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const run = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' });
const json = (file, data) => writeFileSync(join(dir, file + '.json'), JSON.stringify(data));
const instrument = () => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(results, { recursive: true });
  const files = {};
  for (const scope of ['src', 'api', 'supabase/functions']) {
    for (const path of readdirSync(scope, { recursive: true }).sort()) {
      if (!/\.(?:[jt]sx?|mjs)$/.test(path) || path.endsWith('.d.ts')) continue;
      const file = resolve(scope, path);
      const out = join(dir, scope, path);
      const instance = instrumentation.createInstrumenter({
        coverageVariable: '__sb_browser_cov__',
        coverageGlobalScope: 'globalThis',
        coverageGlobalScopeFunc: false,
        esModules: true,
        produceSourceMap: false,
        preserveComments: true,
        compact: false,
        parserPlugins: [
          ...instrumentation.defaultOpts.parserPlugins,
          'typescript',
          'importAttributes',
          ...(path.endsWith('x') ? ['jsx'] : []),
        ],
      });
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, instance.instrumentSync(readFileSync(file, 'utf8'), file));
      files[file] = instance.lastFileCoverage();
    }
  }
  json('zero', files);
};
const scopes = {
  transfers:
    /\/(bank-receipt|guest-order-access|BankTransfer|ReceiptUpload|privateUploads|receiptPixels|OrderDetailPage)\.tsx?$/,
  giftFunding: /\/(GiftCardsPage|GiftFunding|giftCards)\.tsx?$/,
  confirmations: /\/(bankConfirmation|CheckoutStatusPage)\.tsx?$/,
  privateState: /\/(privateSession|AuthContext|CommerceContext|AccountPage)\.tsx?$/,
  catalog: /\/(CatalogContext|ShopPage|ProductPage|ProductCard|QuickAddSheet)\.tsx?$/,
  storefront: /^src\//,
  api: /^api\//,
  edge: /^supabase\/functions\//,
  checkout: /checkout|cart|bagoptions|order-intake|_native-orders|paymentstage|services\/orders/i,
  gifts: /gift/i,
  payments:
    /bank|gift|payment|webhook|receipt|_native-orders|order-intake|money\.|refund|checkout|siteRatePricing|shipping-quote/i,
  identity:
    /customer|guest|session|auth|account|identity|authorization|userdatacontext|request-security/i,
  files:
    /upload|quarantine|proof|receipt|evidence|attachment|signature|contract|artwork|design-asset|rosterspreadsheet|simplepdf|profileimage|file|media-scan|blob-store/i,
  inventory:
    /stock|reserve|reservation|inventory|catalogcontext|cartcontext|cartreview|producteligibility|fulfillment|_native-orders|_store-products/i,
  synchronization:
    /notification|notice|_business-events|_store|context\/(catalog|cart|commerce)|sync\//i,
  bank: /bank|receipt|giftfunding|checkoutpaymentstage|privateuploads|_native-orders|order-intake|services\/orders/i,
};
const mapOf = (obj) => coverage.createCoverageMap(obj);
const metrics = ['statements', 'branches', 'functions', 'lines'];
function measure(map) {
  const counts = {};
  for (const [scope, pattern] of Object.entries(scopes)) {
    const subset = mapOf({});
    for (const path of map.files())
      if (pattern.test(relative(process.cwd(), path)))
        subset.addFileCoverage(map.fileCoverageFor(path));
    const summary = subset.getCoverageSummary();
    counts[scope] = metrics.map((key) => {
      const { covered, total } = summary[key];
      if (!total || !covered) throw Error('Empty coverage for ' + scope + ' ' + key);
      return [covered, total];
    });
  }
  return counts;
}
function combine() {
  const map = mapOf(read(join(dir, 'zero.json')));
  for (const category of ['node', 'ui']) {
    const files = readdirSync(results)
      .sort()
      .filter((p) => p.startsWith(category + '-'));
    if (!files.length) throw Error('No coverage output for ' + category);
    for (const file of files) map.merge(read(join(results, file)));
  }
  json('coverage-final', map);
  const result = measure(map);
  json('summary', result);
  console.log('Statements, branches, functions and lines', result);
  const floors = read('scripts/commercial/minimum.json');
  for (const [name, values] of Object.entries(result)) {
    if (floors[name]?.length !== metrics.length) throw Error('Missing minimum for ' + name);
    values.forEach(([hit, total], i) => {
      const [min, base] = floors[name][i];
      if (!(min > 0 && min <= base && hit * base >= min * total))
        throw Error([name, metrics[i], hit + '/' + total, 'below', min + '/' + base].join(' '));
    });
  }
}
instrument();
const isolated = [
  '--experimental-strip-types',
  '--import',
  './tests/isolate-network.mjs',
  '--import',
  './scripts/register-typescript-imports.mjs',
  '--import',
  './scripts/commercial/loader.mjs',
];
run(...isolated, '--test', '--test-concurrency=1', 'tests/all-node-coverage.test.js');
run(...isolated, './tests/edge-handlers.mjs');
run('node_modules/vitest/vitest.mjs', 'run', '--config', 'scripts/commercial/vitest.mjs');
combine();
