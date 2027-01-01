import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import sharp from 'sharp';
import { bagProducts } from '../src/data/bagProducts.ts';
import { moltenProducts } from '../src/data/moltenProducts.ts';
import { paddedProducts } from '../src/data/paddedProducts.ts';
import {
  catalogProducts,
  products,
  lhaStoreProducts,
  readyToShipProducts,
} from '../src/data/products.ts';
import { isProductVisible, isProductPurchasable } from '../src/utils/productEligibility.ts';

const fail = [];
const read = (file) => {
  if (!existsSync(file)) {
    fail.push(`Missing ${file}`);
    return '';
  }
  return readFileSync(file, 'utf8');
};
const has = (source, token, label = token) => {
  if (!source.includes(token)) fail.push(`Missing ${label}`);
};

const migrations = readdirSync('supabase/migrations')
  .filter((name) => name.endsWith('.sql'))
  .sort();
const versions = migrations.map((name) => name.match(/^(\d{14})_/u)?.[1]).filter(Boolean);
if (versions.length !== migrations.length)
  fail.push('Every migration must use a unique 14-digit timestamp prefix');
if (new Set(versions).size !== versions.length)
  fail.push('Migration timestamp prefixes are not unique');
if (versions.some((value, index) => index && value <= versions[index - 1]))
  fail.push('Migrations are not strictly ordered');
for (const required of [
  '20260731050000_shababuna_final_hardening.sql',
  '20260731060000_shababuna_returns_refunds.sql',
  '20260731070000_shababuna_operational_resilience.sql',
  '20260731080000_shababuna_country_shipping_and_content.sql',
  '20260731090000_special_requests_and_catalog_safety.sql',
  '20260801010000_shababuna_production_completion.sql',
  '20260801020000_shababuna_enterprise_workflows.sql',
  '20260801021000_shababuna_customer_enterprise_rpcs.sql',
  '20260801022000_shababuna_inventory_imports.sql',
  '20260801023000_shababuna_operations_control_center.sql',
  '20260801024000_shababuna_catalog_crud.sql',
  '20260801025000_secure_design_sharing.sql',
  '20260802001000_business_intelligence.sql',
  '20260802002000_external_signature_provider.sql',
  '20260802003000_malware_quarantine_lifecycle.sql',
])
  if (!migrations.includes(required)) fail.push(`Missing final migration ${required}`);

const env = read('.env.example');
for (const token of [
  'FORMSPREE_ORDER_ENDPOINT=',
  'SITE_URL=https://shababuna.ly',
  'PAYMENTS_WEBHOOK_SECRET=',
  'LIBYAN_BANK_CARD_WEBHOOK_SECRET=',
  'PAYMENTS_WEBHOOK_AMOUNT_UNIT=minor',
  'CRON_SECRET=',
])
  has(env, token, `.env ${token}`);

const ordersService = read('src/services/orders.ts');
const cloudOrderBlock = ordersService.match(
  /if \(options\.cloud !== false\) \{([\s\S]*?)\n[ ]{2}\}\n\n[ ]{2}const local = saveLocal/,
)?.[1];
if (
  !cloudOrderBlock ||
  !cloudOrderBlock.includes('if (!cloud.error && cloud.data?.order)') ||
  !cloudOrderBlock.includes("throw new Error('cloud_order_creation_failed'") ||
  !cloudOrderBlock.includes("cause: cloud.error || new Error('persisted_order_missing')") ||
  cloudOrderBlock.includes("source: 'local', syncState: 'local-only'")
)
  fail.push('Cloud checkout must reject missing server confirmation for every payment plan');
if (ordersService.includes('allowLocalPendingQuote'))
  fail.push('Cloud checkout must not allow unpersisted shipping quotes');
const operations = read('src/services/operations.ts');
if (/user_metadata\?\.role|user_metadata\.role/u.test(operations))
  fail.push('Staff authorization still trusts user_metadata.role');
for (const token of [
  'recordQuotePayment',
  'updateReturnRequest',
  'recordRefund',
  'return_requests',
  'refund_events',
])
  has(operations, token, `operations ${token}`);

const returns = read('src/components/account/ReturnsSection.tsx');
for (const token of [
  'createReturnRequest',
  'cancelReturnRequest',
  'RETURN_WINDOW_DAYS',
  'returnableItems',
])
  has(returns, token, `returns UI ${token}`);
const account = read('src/pages/AccountPage.tsx');
for (const token of ["'returns'", '<ReturnsSection orders={ordersState.orders} />'])
  has(account, token, `account returns ${token}`);

const hardening = read('supabase/migrations/20260731050000_shababuna_final_hardening.sql');
const refunds = read('supabase/migrations/20260731060000_shababuna_returns_refunds.sql');
const resilience = read('supabase/migrations/20260731070000_shababuna_operational_resilience.sql');
const globalShipping = read(
  'supabase/migrations/20260731080000_shababuna_country_shipping_and_content.sql',
);
for (const token of [
  'amount_paid + amount_due_now + remaining_balance = total',
  'apply_verified_payment_event',
  'staff_record_quote_payment',
  'quote_price_locked_after_payment',
])
  has(hardening, token, `hardening ${token}`);
for (const token of [
  'return_requests',
  'refund_events',
  'staff_record_refund',
  'apply_verified_refund_event',
])
  has(refunds, token, `returns/refunds ${token}`);
for (const token of [
  'delivered_at',
  'payment_expires_at',
  'expire_stale_commerce_orders',
  'customer_cancel_return_request',
  'apply_verified_quote_payment_event',
  'quote_verified_payment_events',
])
  has(resilience, token, `resilience ${token}`);
if (resilience.split('$$').length % 2 === 0)
  fail.push('Operational resilience migration has unbalanced dollar-quoted bodies');
for (const token of [
  'shipping_country_rates',
  'get_public_shipping_rates',
  'staff_set_country_shipping_rate',
  'cash_available_only_in_libya',
  'v_all_ready_to_ship',
  'site_content',
  'staff_update_site_content',
  'international_configured',
])
  has(globalShipping, token, `global shipping/content ${token}`);
if (globalShipping.split('$$').length % 2 === 0)
  fail.push('Country shipping/content migration has unbalanced dollar-quoted bodies');
for (const token of [
  'v_requires_shipping_quote := v_has_large_equipment',
  "v_shipping_country='LY'",
  'shipping_quote_required',
  'round(v_subtotal * v_usd_to_lyd_rate, 2) >= 500.00',
  'staff read all shipping rates',
  'staff read all site content',
])
  has(globalShipping, token, `authoritative shipping ${token}`);

const webhook = read('api/payment-webhook.ts');
for (const token of [
  'getPaymentAdapter',
  'verifyWebhook',
  'normalizeEvent',
  'apply_verified_quote_payment_event',
  'apply_verified_refund_event',
  'apply_verified_payment_event',
])
  has(webhook, token, `webhook ${token}`);
const quoteSession = read('api/create-quote-session.ts');
for (const token of [
  'loadQuote',
  'amount_due_now',
  'getPaymentAdapter',
  'idempotencyKey',
  "entityType: 'quote'",
])
  has(quoteSession, token, `quote session ${token}`);
const worker = read('api/notification-worker.ts');
for (const token of [
  'expire_stale_commerce_orders',
  'claim_commerce_notifications',
  'CRON_SECRET',
  'formspree',
])
  has(worker.toLowerCase(), token.toLowerCase(), `notification worker ${token}`);
const adminUsersApi = read('api/admin-users.ts');
for (const token of [
  'requireSuperAdmin',
  'app_metadata',
  'SUPABASE_SERVICE_ROLE_KEY',
  'cannot_remove_own_super_admin_role',
])
  has(adminUsersApi, token, `admin users ${token}`);
if (!/appMeta\.role|app_metadata\?\.role|app_metadata\.role/u.test(adminUsersApi))
  fail.push('Missing admin users app_metadata role authority');
if (/user_metadata\?\.role|user_metadata\.role/u.test(adminUsersApi))
  fail.push('Admin authorization trusts editable user_metadata.role');
const formApi = read('api/formspree.ts');
const orderApi = read('api/order-notification.ts');
for (const source of [formApi, orderApi]) {
  has(source, 'guardPublicPost', 'public API security guard');
  has(source, 'formspree_not_configured', 'fail-closed Formspree configuration');
  for (const [literal] of source.matchAll(/https?:\/\/[^\s\x22\x27\x60]+/giu)) {
    const endpoint = new URL(literal);
    if (endpoint.hostname === 'formspree.io' && endpoint.pathname.startsWith('/f/'))
      fail.push('Formspree runtime API still embeds a default endpoint');
  }
}

has(orderApi, 'loadTrustedOrder', 'trusted order email notification');
has(orderApi, 'client payload', 'order email resilient fallback payload');
const createSession = read('api/create-session.ts');
for (const token of ['payment_expires_at', 'shipping_quote_expires_at', 'loadTrustedOrder'])
  has(createSession, token, `payment session ${token}`);
const checkout = read('src/pages/CheckoutPage.tsx');
for (const token of [
  'internationalRates: {}',
  'capabilities.internationalQuote',
  "shipping.status === 'quote_required'",
  "item.purchaseMode !== 'wholesale'",
  "item.deliveryProfile === 'custom'",
  'const stagedOrder = wholesale || customOrder',
  'customOrder,',
  'isLibya && (hasReservation || stagedOrder)',
  'capabilities.bankKinds.includes(bankKind)',
  '(bankConfigured || capabilities.bankRequests)',
  "deliveryProfile === 'international'",
])
  has(checkout, token, `checkout shipping ${token}`);
const commerceContext = read('src/context/CommerceContext.tsx');
has(commerceContext, 'fetchPublicShippingRates', 'public country shipping rates');
const hero = read('src/components/experience/CinematicHero.tsx');
const capabilityHook = read('src/hooks/useDeviceCapability.ts');
for (const token of [
  'LOCAL_HERO_MEDIA',
  'HERO.desktopVideo',
  'HERO.mobileVideo',
  'useDeviceCapability',
  'prefers-reduced-motion: reduce',
  "capability !== 'c'",
])
  has(hero, token, `hero runtime ${token}`);
has(capabilityHook, 'connection.saveData === true', 'hero capability saveData gate');
if (/fetchSiteContent|official-media/u.test(hero))
  fail.push('Home hero must not depend on runtime resolver services');
if (
  !hero.includes('<video') ||
  !hero.includes('autoPlay') ||
  !hero.includes('muted') ||
  !hero.includes('playsInline')
)
  fail.push('Home hero must use a native muted autoplay inline video element');
if (hero.includes('YouTubeBackground') || /youtube|vimeo/i.test(hero))
  fail.push('Home hero must not embed third-party player chrome');
const heroMediaMap = read('src/data/localHeroMedia.ts');
for (const [, asset] of heroMediaMap.matchAll(/['"`]([^'"`]+)['"`]/gu)) {
  if (!/^\/media\/hero-videos\/[a-z-]+\.mp4$/u.test(asset))
    fail.push('Hero video map may only use local MP4 renditions');
}
if (/\/media\/heroes\/|\/media\/official-brand\//u.test(heroMediaMap))
  fail.push('Hero video map still references legacy local fake-motion media');
const filmUrls = [...heroMediaMap.matchAll(/\/media\/hero-videos\/[a-z-]+\.mp4/gmu)].map(
  (match) => match[0],
);
if (filmUrls.length < 13 || new Set(filmUrls).size < 13)
  fail.push('Hero video map must include at least 13 distinct local basketball MP4 renditions');
for (const url of filmUrls) {
  if (!existsSync(`public/${url.replace(/^\//u, '')}`))
    fail.push(`Hero video file is missing: ${url}`);
}

for (const file of readdirSync('api').filter((name) => name.endsWith('.js'))) {
  try {
    execFileSync(process.execPath, ['--check', `api/${file}`], { stdio: 'pipe' });
  } catch (error) {
    fail.push(
      `API syntax failed: api/${file}: ${String(error.stderr || error.message).slice(0, 300)}`,
    );
  }
}

if (products.some((product) => Number(product.stock || 0) > 30))
  fail.push('Static catalogue contains implausibly high launch inventory');
if (read('src/data/products.ts').includes('index < 10'))
  fail.push('Ready-to-ship still uses automatic first-ten logic');
if (read('src/data/products.ts').includes('stockPerVariant = 25'))
  fail.push('Legacy generated 25-per-variant inventory remains');

const specialMigration = read(
  'supabase/migrations/20260731090000_special_requests_and_catalog_safety.sql',
);
for (const token of [
  'special_requests',
  'special_request_files',
  'special-request-quarantine',
  'create_special_request_api',
  'customer_respond_special_request',
  'staff_update_special_request',
  'inventory_movements',
])
  has(specialMigration, token, `special request/catalog safety ${token}`);
const specialApi = read('api/special-request.ts');
for (const token of [
  'guardPublicPost',
  'validateEncodedFiles',
  'special-request-quarantine',
  'create_special_request_api',
])
  has(specialApi, token, `special request API ${token}`);
const packageJson = read('package.json');
for (const token of [
  '"test:db"',
  '"security:audit"',
  '"visual"',
  'npm run test:db',
  'node scripts/run-coverage.mjs',
])
  has(packageJson, token, `quality script ${token}`);
const coverageRunner = read('scripts/run-coverage.mjs');
for (const token of [
  '--test-coverage-lines=100',
  '--test-coverage-functions=100',
  '--test-coverage-branches=100',
  'Number(value) !== 100',
])
  has(coverageRunner, token, `runtime coverage gate ${token}`);

const preflight = read('src/services/productionPreflight.ts');
for (const token of [
  'FACTORY_TEMPLATE_SPECS',
  'minimumRasterDpi',
  'buildColorSpecificationsCsv',
  'runProductionPreflight',
  'readyForManufacturing',
  'manual_factory_match_required',
])
  has(preflight, token, `production preflight ${token}`);
const customizePage = read('src/pages/AdvancedCustomizePage.tsx');
for (const token of ['productionPreflight', 'readyForQuote'])
  has(customizePage, token, `preflight quote gate ${token}`);

const shareMigration =
  read('supabase/migrations/20260801010000_shababuna_production_completion.sql') +
  '\n' +
  read('supabase/migrations/20260801025000_secure_design_sharing.sql');
for (const token of [
  'create_design_share_link',
  'get_shared_design',
  'add_shared_design_comment',
  'respond_to_shared_design',
  'token_hash',
  'expires_at',
])
  has(shareMigration, token, `secure design sharing ${token}`);
const app = read('src/App.tsx');
has(app, '/design-share/:token', 'secure design-share route');
const spreadsheet = read('src/utils/rosterSpreadsheet.ts');
for (const token of [
  'parseRosterXlsxBuffer',
  'parseRosterFile',
  'ROSTER_FILE_ACCEPT',
  'DecompressionStream',
])
  has(spreadsheet, token, `XLSX roster ${token}`);
const designExports = read('src/utils/designExports.ts');
for (const token of [
  'buildProductionPackage',
  'artwork/${view}.svg',
  'manifest.json',
  'roster.csv',
])
  has(designExports, token, `production export ${token}`);
const readiness = read('api/readiness.ts');
for (const token of [
  'requiredEnvironment',
  'optionalCapabilities',
  'MALWARE_SCAN_API_URL',
  'Cache-Control',
])
  has(readiness, token, `readiness API ${token}`);
const readinessGate = read('src/context/ReadinessContext.tsx');
for (const token of ['/api/readiness', "credentials: 'same-origin'", 'localReadiness'])
  has(readinessGate, token, `production readiness gate ${token}`);
const chrome = read('src/components/layout/GlobalChrome.tsx');
has(chrome, 'MainHeader', 'global chrome MainHeader');
if (chrome.includes('AnnouncementStack'))
  fail.push('Public global chrome still mounts the removed announcement stack');

try {
  const added = new Set();
  const media = new Set();
  for (const [collection, source, count, variants, images, minWidth, minHeight] of [
    ['bags', bagProducts, 37, 37, 37, 461, 518],
    ['molten', moltenProducts, 36, 58, 94, 378, 378],
    ['padded', paddedProducts, 6, 30, 20, 374, 467],
  ]) {
    assert.equal(source.length, count, collection);
    const rows = catalogProducts.filter((item) => item.collection === collection);
    assert.deepEqual(
      products.filter((item) => item.collection === collection),
      rows,
    );
    assert.deepEqual(
      rows.map((item) => item.id),
      source.map((item) => item.id),
    );
    assert.equal(rows.flatMap((item) => item.variants).length, variants);
    const paths = rows.flatMap((item) => [item.image, ...item.gallery]);
    assert.equal(paths.length, images);
    for (const [i, item] of rows.entries()) {
      added.add(item.id);
      const expected = source[i];
      assert.equal(item.sku, expected.sku);
      assert.equal(item.slug, expected.slug);
      assert.equal(item.image, expected.image);
      assert.deepEqual(item.gallery, expected.gallery || []);
      assert.equal(item.listingRequired === true, collection !== 'bags');
      assert.equal(item.reservationAvailable, true);
      assert.equal(item.readyToShip, false);
      const color = expected.colors[0].key;
      assert.deepEqual(
        item.variants.map((v) => [v.sku, v.size, v.color, v.availabilityState]),
        expected.sizes.map((size) => [
          [expected.sku, color.toUpperCase(), size].join('-'),
          size,
          color,
          'preorder',
        ]),
      );
    }
    for (const path of paths) {
      media.add(path);
      assert.ok(path.startsWith('/images/products/' + collection + '/'), path);
      assert.match(
        path,
        /^\/images\/products\/(bags|molten|padded)\/[a-z0-9.-]+\.(jpg|png|webp)$/i,
      );
      const { width, height, format } = await sharp('public' + path).metadata();
      assert.ok(width >= minWidth && height >= minHeight, path);
      assert.equal(format, path.endsWith('.jpg') ? 'jpeg' : path.split('.').at(-1), path);
      if (collection === 'molten') assert.equal(width, height, path);
      if (collection === 'padded') assert.ok(Math.abs(width * 5 - height * 4) <= 2, path);
    }
  }
  assert.equal(added.size, 79);
  assert.equal(media.size, 151);
  assert.equal(catalogProducts.filter((item) => !added.has(item.id)).length, 119);
  assert.equal(products.filter((item) => !added.has(item.id)).length, 75);
  assert.equal(catalogProducts.length, 198);
  assert.equal(products.length, 154);
  for (const key of ['id', 'sku', 'slug']) {
    assert.equal(new Set(catalogProducts.map((item) => item[key])).size, 198, key);
  }
  const skus = catalogProducts.flatMap((item) => item.variants.map((v) => v.sku));
  assert.equal(new Set(skus).size, skus.length);
  assert.deepEqual(products, catalogProducts.filter(isProductVisible));
  assert.equal(catalogProducts.length - products.length, 44);
  const lhaProducts = lhaStoreProducts();
  assert.equal(lhaProducts.length, 25);
  const pricedLha = lhaProducts.filter((item) => Number(item.price || 0) > 0);
  const unpricedLha = lhaProducts.filter((item) => Number(item.price || 0) <= 0);
  const readyProducts = readyToShipProducts();
  assert.equal(readyProducts.length, pricedLha.length);
  assert.equal(
    pricedLha.every(
      (item) =>
        item.readyToShip === true &&
        item.inventoryLocation === 'LY' &&
        item.inventorySource === 'owner_confirmed_lha_color_stock' &&
        item.inventoryVerified === true &&
        item.inventoryTracking === true &&
        item.comingSoon !== true,
    ),
    true,
  );
  assert.equal(
    unpricedLha.every(
      (item) =>
        item.readyToShip !== true &&
        item.comingSoon === true &&
        item.available === false &&
        item.status === 'coming_soon' &&
        item.inventoryTracking !== true &&
        item.inventoryVerified !== true,
    ),
    true,
  );
  assert.equal(products.every(isProductVisible), true);
  assert.equal(
    products
      .filter((item) => item.status === 'active' && item.quoteOnly !== true)
      .every(isProductPurchasable),
    true,
  );
  assert.equal(products.filter((item) => item.quoteOnly === true).every(isProductVisible), true);
} catch (error) {
  fail.push(error.message);
}

if (fail.length) {
  console.error(`Final hardening failed:\n${fail.map((item) => `- ${item}`).join('\n')}`);
  process.exit(1);
}
console.info(
  `Source hardening passed: ${migrations.length} ordered migrations and required secure source implementations are present. Production verification still requires fresh build, database, browser, provider, catalog, factory and human-review evidence.`,
);
