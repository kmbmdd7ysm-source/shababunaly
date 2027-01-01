import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from './test-api.js';
import { products as lhaSourceProducts } from '../src/data/lhaProducts.ts';
import { catalogProducts, products, lhaStoreProducts } from '../src/data/products.ts';
import { hasRealProductMedia, isProductPurchasable } from '../src/utils/productEligibility.ts';
import { getSiteRateStorePrice } from '../src/utils/siteRatePricing.ts';

const read = (path) => readFileSync(path, 'utf8');
const original = (p) => !/^(bag|molten|padded)-/.test(p.id);
const variantCount = (catalog) =>
  catalog.reduce((sum, product) => sum + (product.variants?.length || 0), 0);

describe('independent final hardening invariants', () => {
  it('removes stale per-variant LHA stock declarations from the owner source', () => {
    expect(read('src/data/lhaProducts.ts').includes('stockPerVariant:')).toBe(false);
  });

  it('keeps priced LHA stock verified and unpriced LHA products Coming Soon', () => {
    const lha = lhaStoreProducts();
    expect(lha).toHaveLength(lhaSourceProducts.length);
    for (const product of lha) {
      if (Number(product.price || 0) > 0) {
        expect(product.stockPerColor).toBe(5);
        expect(product.readyToShip).toBe(true);
        expect(product.comingSoon).toBe(false);
        const colors = new Set(product.variants.map((variant) => variant.inventoryPoolKey));
        expect(colors.size).toBeGreaterThan(0);
        for (const color of colors) {
          const variants = product.variants.filter((variant) => variant.inventoryPoolKey === color);
          expect(variants.every((variant) => variant.inventoryPoolStock === 5)).toBe(true);
        }
      } else {
        expect(product.comingSoon).toBe(true);
        expect(product.readyToShip).toBe(false);
        expect(product.available).toBe(false);
        expect(product.inventoryTracking).toBe(false);
      }
    }
  });

  it('keeps all fifty Kobe masters at 1200 LYD with a maximum men size of US 12', () => {
    const kobe = catalogProducts.filter(
      (product) => product.pricingRateSource === 'site_exchange_rate',
    );
    expect(kobe).toHaveLength(50);
    for (const product of kobe) {
      expect(product.priceLydSource).toBe(1200);
      const numericSizes = product.variants
        .map((variant) => Number(variant.size))
        .filter(Number.isFinite);
      expect(Math.max(...numericSizes) <= 12).toBe(true);
    }
  });

  it('derives clean Kobe USD prices from the editable site rate instead of a fixed USD number', () => {
    expect(getSiteRateStorePrice(1200, 9)).toBe(135);
    expect(getSiteRateStorePrice(1200, 8)).toBe(150);
    expect(getSiteRateStorePrice(1200, 10)).toBe(120);
    expect(getSiteRateStorePrice(1200, 7.5) % 5).toBe(0);
  });

  it('publishes only production-media products and leaves 44 incomplete masters hidden', () => {
    expect(catalogProducts.filter(original)).toHaveLength(119);
    expect(products.filter(original)).toHaveLength(75);
    expect(catalogProducts.filter((p) => !original(p))).toHaveLength(79);
    expect(products.filter((p) => !original(p))).toHaveLength(79);
    expect(catalogProducts.length - products.length).toBe(44);
    expect(products.every(hasRealProductMedia)).toBe(true);
  });

  it('never exposes a zero-price product as a direct checkout item', () => {
    const zeroPrice = products.filter((product) => Number(product.price) <= 0);
    expect(zeroPrice.length).toBeGreaterThan(0);
    for (const product of zeroPrice) {
      expect(product.quoteOnly).toBe(true);
      expect(product.retailAvailable).toBe(false);
      expect(product.wholesaleAvailable).toBe(false);
      expect(isProductPurchasable(product)).toBe(false);
    }
    const productPage = read('src/pages/ProductPage.tsx');
    expect(productPage).toContain('Price on request');
    expect(productPage).toContain('Request price');
    expect(read('src/components/layout/SearchOverlay.tsx')).toContain('Price on request');
    expect(read('src/pages/ComparePage.tsx')).toContain('Price on request');
    expect(read('src/components/shop/QuickAddSheet.tsx')).toContain('product.quoteOnly === true');
    expect(read('src/pages/ShopPage.tsx')).toContain(
      'product.quoteOnly === true && (min != null || max != null)',
    );
    const trustedSql = read('supabase/generated/product_catalog.sql');
    expect(trustedSql).toContain('"quoteOnly":true');
    expect(trustedSql).toContain('"retailAvailable":false');
    expect(read('supabase/migrations/20260818050000_quote_only_checkout_guard.sql')).toContain(
      'v_catalog.unit_price <= 0',
    );
  });

  it('generates the original 586 trusted variants and exactly the 125 added reservations', () => {
    expect(variantCount(catalogProducts.filter(original))).toBe(1282);
    expect(variantCount(products.filter(original))).toBe(586);
    expect(variantCount(catalogProducts)).toBe(1407);
    expect(variantCount(products)).toBe(711);
    const generatedSql = read('supabase/generated/product_catalog.sql');
    const rows = generatedSql.split('\n').filter((line) => line.startsWith("('"));
    const identities = rows.map((row) =>
      row.match(/^\('([^']+)','([^']+)','([^']+)','([^']+)',/).slice(1),
    );
    const expected = products.flatMap((p) =>
      p.variants.map(({ sku }) => [p.id + ':' + sku, p.id, p.slug, sku]),
    );
    expect(identities.filter(([, id]) => original({ id }))).toHaveLength(586);
    expect(identities).toHaveLength(711);
    expect(new Set(identities.map((row) => row[3])).size).toBe(711);
    expect(identities.sort()).toEqual(expected.sort());
    expect(generatedSql).toContain('with pool_floor as');
    expect(generatedSql).toContain(
      "variant_data->>'inventorySource'='owner_confirmed_lha_color_stock'",
    );
  });

  it('never lets the browser post customer forms straight to Formspree', () => {
    const source = read('src/services/formspree.ts');
    expect(source.includes('fetch(FORMSPREE_ENDPOINT')).toBe(false);
    expect(source.includes("fetch('/api/formspree'")).toBe(true);
    expect(
      read('src/context/ReadinessContext.tsx')
        .toLowerCase()
        .split(/[^a-z0-9.-]+/u)
        .some((host) => host === 'formspree.io' || host.endsWith('.formspree.io')),
    ).toBe(false);
  });

  it('keeps quote persistence and email fallback entirely on the same-origin API', () => {
    const source = read('src/services/publicQuotes.ts');
    expect(source.includes('sendFormspree')).toBe(false);
    expect(source.includes("fetch('/api/public-quote-request'")).toBe(true);
    expect(source.includes('direct_formspree_fallback')).toBe(false);
  });

  it('keeps special-request persistence and attachment fallback entirely on the same-origin API', () => {
    const source = read('src/services/specialRequests.ts');
    expect(source.includes('sendFormspree')).toBe(false);
    expect(source.includes("fetch('/api/special-request'")).toBe(true);
    expect(source.includes('direct_formspree_fallback')).toBe(false);
  });

  it('labels server email-only quote and special-request fallbacks explicitly', () => {
    expect(read('api/public-quote-request.ts')).toContain("status: 'email_only'");
    expect(read('api/special-request.ts')).toContain("status: 'email_only'");
  });

  it('preserves the dormant 3D implementation while hiding it from the public custom flow', () => {
    const source = read('src/components/custom/CustomJerseyShowcase.tsx');
    const customPage = read('src/pages/CustomizePage.tsx');
    const app = read('src/App.tsx');
    expect(source.startsWith("import '../product/engines/loadModelViewer.ts'")).toBe(false);
    expect(source.includes('import(' + "'../product/engines/loadModelViewer.ts')")).toBe(true);
    expect(source.includes('modelRequested')).toBe(true);
    expect(customPage.includes('Garment3DStage')).toBe(false);
    expect(
      app.includes('<Route path="/customize/advanced" element={<AdvancedCustomize />} />'),
    ).toBe(true);
  });

  it('treats a successful cloud catalogue response as authoritative instead of resurrecting static archived products', () => {
    const source = read('src/context/CatalogContext.tsx');
    expect(source).toMatch(
      /const merged = readStoreProducts\(\s*\[\.\.\.BASE_PRODUCTS, \.\.\.psdProducts, \.\.\.compressionProducts, \.\.\.basketballShoes\],\s*result\.variants,?\s*\);/,
    );
    expect(source).toContain('published.current = merged;');
    expect(source).toContain('return storeProducts(base, feed);');
    expect(source).toContain('if (rejected.has(slug)) continue;');
    expect(source).toMatch(
      /storeProducts\(product \? \[product\] : \[\], rows\);\s*safe\.push\(\.\.\.rows\);/,
    );
    expect(source).toMatch(
      /if \(!safe\.length\) throw error;\s*return storeProducts\(base, safe\);/,
    );
    expect(source).toContain(
      'const assortment = [...base, ...publishedProducts(base, records.values())];',
    );
    expect(source).toContain("const offer = records.get(product.slug + ':' + variant.sku);");
    expect(source).toMatch(/if \(!offer \|\| .*variant\.active === false\)\s*return \[\];/);
    expect(source).toContain(
      'if (shared && !variants.length) return [failClosedTrackedInventory(product)];',
    );
    expect(source.includes('if (!variants.length) return []')).toBe(true);
    expect(source.includes('return authoritative ? [] : baseProducts')).toBe(true);
  });

  it('keeps LHA current stock sourced from cloud pool quantities rather than resetting sold stock to five', () => {
    const source = read('src/context/CatalogContext.tsx');
    expect(source.includes('const cloudStock = row.inventory_tracking')).toBe(true);
    expect(source.includes('ownerFallbackStock')).toBe(false);
    expect(source.includes('owner_confirmed_ready_fallback')).toBe(false);
    expect(source.includes('const effectiveStock = cloudStock')).toBe(true);
    expect(source.includes('? effectiveStock')).toBe(true);
    expect(source.includes('Number(row.inventory_quantity)')).toBe(true);
    expect(source.includes('stockByColor')).toBe(true);
    expect(source.includes('owner_confirmed_lha_color_stock')).toBe(true);
  });

  it('locks staff LHA inventory edits to the whole colour pool and reprices site-rate products atomically', () => {
    const sql = read('supabase/migrations/20260818030000_independent_catalog_hardening.sql');
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain("variant_data->>'inventoryPoolKey'");
    expect(sql).toContain('site_rate_price_locked');
    expect(sql).toContain("variant_data->>'pricingRateSource'='site_exchange_rate'");
    expect(sql).toContain("variant_data->>'priceLydSource'");
    const reconcile = read('supabase/migrations/20260818040000_lha_pool_reconciliation.sql');
    expect(reconcile).toContain('with pool_floor as');
    expect(reconcile).toContain('min(inventory_quantity) as available');
  });

  it('keeps every published primary product image local, present and byte-unique', () => {
    const hashes = new Set();
    const originalHashes = new Set();
    for (const product of products) {
      const image = String(product.image || '');
      expect(image.startsWith('/')).toBe(true);
      expect(/^https?:/i.test(image)).toBe(false);
      const file = `public${image}`;
      expect(existsSync(file)).toBe(true);
      const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
      expect(hashes.has(hash)).toBe(false);
      hashes.add(hash);
      if (original(product)) originalHashes.add(hash);
      else {
        for (const angle of product.gallery) {
          expect(angle).toMatch(/^\/images\/products\/(molten|padded)\/[a-z0-9.-]+\.webp$/i);
          expect(readFileSync('public' + angle).length).toBeGreaterThan(0);
        }
      }
    }
    expect(originalHashes.size).toBe(75);
    expect(hashes.size).toBe(154);
    expect(read('src/services/operations.ts')).toContain('product_image_must_be_local');
  });
});
