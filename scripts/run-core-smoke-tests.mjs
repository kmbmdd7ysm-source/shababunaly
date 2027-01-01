import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bagProducts } from '../src/data/bagProducts.ts';
import { moltenProducts } from '../src/data/moltenProducts.ts';
import { paddedProducts } from '../src/data/paddedProducts.ts';
import {
  catalogProducts,
  products,
  allBrands,
  lhaStoreProducts,
  readyToShipProducts,
} from '../src/data/products.ts';
import { isProductPurchasable, isProductVisible } from '../src/utils/productEligibility.ts';
import {
  CUSTOM_PRODUCT_TYPES,
  normalizeRoster,
  parseRosterCsv,
  rosterToCsv,
} from '../src/data/customization.ts';
import { ROSTER_FILE_ACCEPT } from '../src/utils/rosterSpreadsheet.ts';
import { buildProductionPackage } from '../src/utils/designExports.ts';

const byType = Object.fromEntries(CUSTOM_PRODUCT_TYPES.map((item) => [item.key, item]));
assert.equal(byType['game-set'].minimum, 10);
assert.equal(byType.basketball.minimum, 6);
assert.equal(byType['hoop-padding'].minimum, 1);
assert.equal(CUSTOM_PRODUCT_TYPES.length, 12);
assert.equal(new Set(CUSTOM_PRODUCT_TYPES.map((item) => item.preview)).size >= 10, true);
assert.match(ROSTER_FILE_ACCEPT, /xlsx/);

const roster = normalizeRoster([
  { name: 'Player One', number: '12', jerseySize: 'L', shortsSize: 'L' },
  { name: 'Player Two', number: '12', jerseySize: 'XL', shortsSize: 'XL' },
]);
assert.deepEqual(roster[0].errors, []);
assert.equal(roster[1].errors.includes('duplicateNumber'), true);
const csvRoundTrip = parseRosterCsv(
  rosterToCsv([
    { name: 'Player', jerseyName: 'PLAYER', number: '20', jerseySize: 'L', shortsSize: 'L' },
  ]),
);
assert.equal(csvRoundTrip[0].number, '20');
assert.equal(csvRoundTrip[0].jerseySize, 'L');

const addedIds = new Set();
for (const [collection, source, count, variants, images] of [
  ['bags', bagProducts, 37, 37, 37],
  ['molten', moltenProducts, 36, 58, 94],
  ['padded', paddedProducts, 6, 30, 20],
]) {
  assert.equal(source.length, count, collection);
  const rows = products.filter((item) => item.collection === collection);
  assert.deepEqual(
    rows.map((item) => item.id),
    source.map((item) => item.id),
  );
  assert.equal(rows.flatMap((item) => item.variants).length, variants);
  assert.equal(rows.flatMap((item) => [item.image, ...item.gallery]).length, images);
  for (const item of rows) {
    addedIds.add(item.id);
    assert.equal(item.listingRequired === true, collection !== 'bags');
    assert.equal(item.reservationAvailable, true);
    assert.equal(item.readyToShip, false);
  }
}
assert.equal(addedIds.size, 79);
const original = (item) => !addedIds.has(item.id);
assert.equal(catalogProducts.filter(original).length, 119);
assert.equal(products.filter(original).length, 75);
assert.equal(catalogProducts.length, 198);
assert.equal(products.length, 154);
assert.equal(new Set(catalogProducts.map((item) => item.id)).size, 198);
assert.deepEqual(products, catalogProducts.filter(isProductVisible));
assert.equal(catalogProducts.length - products.length, 44);
const smokeLha = lhaStoreProducts();
assert.equal(smokeLha.length, 25);
const smokePricedLha = smokeLha.filter((item) => Number(item.price || 0) > 0);
const smokeUnpricedLha = smokeLha.filter((item) => Number(item.price || 0) <= 0);
assert.equal(readyToShipProducts().length, smokePricedLha.length);
assert.equal(
  smokePricedLha.every(
    (item) =>
      item.legacyLha === true &&
      item.readyToShip === true &&
      item.inventorySource === 'owner_confirmed_lha_color_stock' &&
      item.inventoryVerified === true &&
      item.inventoryTracking === true &&
      item.inventoryLocation === 'LY' &&
      item.comingSoon !== true,
  ),
  true,
);
assert.equal(
  smokeUnpricedLha.every(
    (item) => item.comingSoon === true && item.readyToShip !== true && item.available === false,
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
assert.equal(
  products.every((item) => item.name.en === item.name.ar),
  true,
);
const masterBrands = new Set(catalogProducts.map((item) => item.brand));
assert.equal(new Set(catalogProducts.filter(original).map((item) => item.brand)).size, 15);
assert.equal(masterBrands.size, 16);
assert.equal(masterBrands.has('Shababuna'), true);
const originalBrands = new Set(products.filter(original).map((item) => item.brand));
assert.equal(originalBrands.size, 2);
assert.deepEqual(originalBrands, new Set(['Nike', 'LHA']));
assert.equal(allBrands.length, 5);
assert.deepEqual(
  new Set(allBrands),
  new Set(['Nike', 'LHA', 'Under Armour', 'Molten', 'Unbranded']),
);
assert.deepEqual(new Set(allBrands), new Set(products.map((item) => item.brand)));
assert.equal(allBrands.includes('Nike'), true);
assert.equal(allBrands.includes('LHA'), true);

const checkout = readFileSync('src/pages/CheckoutPage.tsx', 'utf8');
assert.match(
  checkout,
  /const paymentPlan = shippingQuoteRequired\s*\?\s*'pending_shipping_quote'[\s\S]{0,220}: manualPayment[\s\S]{0,180}\? canChoosePlan && !paidByGift\s*\? cashPlan[\s\S]{0,120}: 'full'[\s\S]{0,120}: 'full'/,
);
assert.match(
  checkout,
  /const immediateLibyaOrder =\s*isLibya && allReady && !stagedOrder && !hasReservation/,
);
assert.match(
  checkout,
  /const allowManualPlanChoice = isLibya && \(hasReservation \|\| stagedOrder\)/,
);
assert.match(
  checkout,
  /const canChoosePlan =\s*allowManualPlanChoice &&\s*!\(\s*paymentMethod === 'bank_transfer' &&\s*bankConfigured &&\s*capabilities.bankDepositPercent === 100\s*\)/,
);
const migration = [
  readFileSync('supabase/migrations/20260731040000_shababuna_b2b_operations.sql', 'utf8'),
  readFileSync('supabase/migrations/20260731050000_shababuna_final_hardening.sql', 'utf8'),
  readFileSync('supabase/migrations/20260731060000_shababuna_returns_refunds.sql', 'utf8'),
  readFileSync('supabase/migrations/20260731070000_shababuna_operational_resilience.sql', 'utf8'),
  readFileSync(
    'supabase/migrations/20260731080000_shababuna_country_shipping_and_content.sql',
    'utf8',
  ),
  readFileSync(
    'supabase/migrations/20260731090000_special_requests_and_catalog_safety.sql',
    'utf8',
  ),
  readFileSync('supabase/migrations/20260801010000_shababuna_production_completion.sql', 'utf8'),
  readFileSync('supabase/migrations/20260801020000_shababuna_enterprise_workflows.sql', 'utf8'),
  readFileSync('supabase/migrations/20260801021000_shababuna_customer_enterprise_rpcs.sql', 'utf8'),
  readFileSync('supabase/migrations/20260801022000_shababuna_inventory_imports.sql', 'utf8'),
  readFileSync(
    'supabase/migrations/20260801023000_shababuna_operations_control_center.sql',
    'utf8',
  ),
  readFileSync('supabase/migrations/20260801024000_shababuna_catalog_crud.sql', 'utf8'),
  readFileSync('supabase/migrations/20260801025000_secure_design_sharing.sql', 'utf8'),
].join('\n');
for (const invariant of [
  'create_or_get_my_organization',
  'archive_custom_design_version',
  'staff_publish_design_proof',
  'customer_respond_to_design',
  'customer_respond_to_quote',
  'staff_set_shipping_quote',
  'staff_record_quote_payment',
  'create_return_request',
  'staff_record_refund',
  'expire_stale_commerce_orders',
  'apply_verified_quote_payment_event',
  'shipping_country_rates',
  'get_public_shipping_rates',
  'staff_set_country_shipping_rate',
  'staff_update_site_content',
  'cash_available_only_in_libya',
  'create_special_request_api',
  'special-request-quarantine',
  'request_my_privacy_export',
  'staff_apply_inventory_batch',
  'staff_create_catalog_product_draft',
  'create_design_share_link',
  'get_shared_design',
  'respond_to_shared_design',
])
  assert.equal(migration.includes(invariant), true, invariant);

const artworkZip = buildProductionPackage({
  design: {
    id: 'smoke-design',
    name: 'Smoke Uniform',
    productType: 'game-set',
    primary: '#000000',
    secondary: '#ffffff',
    accent: '#d4af37',
  },
  studio: { layers: [], comments: [] },
  roster: [
    { name: 'Player', jerseyName: 'PLAYER', number: '20', jerseySize: 'L', shortsSize: 'L' },
  ],
});
assert.equal(artworkZip.type, 'application/zip');
assert.equal(artworkZip.size > 500, true);
const app = readFileSync('src/App.tsx', 'utf8');
assert.equal(app.includes('/design-share/:token'), true);
const readiness = readFileSync('api/readiness.ts', 'utf8');
assert.match(readiness, /requiredEnvironment/);
assert.match(readiness, /MALWARE_SCAN_API_URL/);

const orderService = readFileSync('src/services/orders.ts', 'utf8');
assert.match(orderService, /deliveredAt: row\.delivered_at/);
assert.match(orderService, /paymentExpiresAt: row\.payment_expires_at/);
const resilience = readFileSync(
  'supabase/migrations/20260731070000_shababuna_operational_resilience.sql',
  'utf8',
);
assert.match(resilience, /variant_snapshot'->>'customizable/);
const adminApi = readFileSync('api/admin-users.ts', 'utf8');
assert.match(adminApi, /appMeta\.role|app_metadata\?\.role|app_metadata\.role/);
assert.doesNotMatch(adminApi, /user_metadata\?\.role|user_metadata\.role/);
console.info(
  'Core smoke tests passed: catalogue safety, 12-type production customization, CSV/XLSX readiness, artwork ZIP export, secure design sharing, trusted shipping, returns, B2B approvals, staff authorization, readiness gates and operations invariants.',
);
