import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  useMarketplaceFixtures,
  provider,
  text,
  abortFixture,
  calls,
  invoke,
  check,
  cached,
} from './api-fixtures/marketplace.mjs';
import {
  sourceUrlsForSeries,
  fetchHtml,
  scrapeGoatSeries,
  scrapeMarketplaceSeries,
  scrapeStockXCatalogAll,
  mergeMarketplaceItems,
} from '../api/_kobe-marketplace-catalog.ts';
import catalog from '../api/kobe-marketplace-catalog.ts';
import stockx from '../api/kobe-stockx-catalog.ts';
import store from '../api/store-catalog.ts';
import { products } from '../api/_store-products.ts';
import { products as staticProducts } from '../src/data/products.ts';

describe('Publication and marketplace product selection', () => {
  useMarketplaceFixtures();

  const goatImage = 'https://image.goat.com/product_template_pictures/fixture.png';
  const stockImage = 'https://images.stockx.com/images/fixture.jpg';
  const goatHit = (patch = {}) => ({
    name: 'Nike Zoom Kobe 6 North Court',
    brand_name: 'Nike',
    slug: 'zoom-kobe-6-north-court',
    sku: 'FIX-1001',
    grid_picture_url: goatImage,
    ...patch,
  });
  const slug = 'zoom-kobe-6-sand';
  const goatAnchor = (title = 'Nike Kobe 6 Sand', url = goatImage, sku = 'SHB-1050') =>
    '<article><a href="/sneakers/' +
    slug +
    '"><span>' +
    title +
    '</span></a><img src="' +
    url +
    '"><div>SKU: ' +
    sku +
    '</div></article>';
  const stockRow = (patch = {}) =>
    '<script type="application/json">' +
    JSON.stringify({
      urlKey: 'nike-kobe-6-north',
      title: 'Nike Kobe 6 North Court',
      styleId: 'fix1001',
      imageUrl: stockImage,
      ...patch,
    }) +
    '</script>';
  const gap = ' '.repeat(7500);
  const isSearch = (url) => url.hostname.endsWith('.algolia.net');
  function routes({ goat = '', stock = '', search = { hits: [] } } = {}) {
    provider((call) => {
      const { url, init } = call;
      if (isSearch(url)) {
        const params = new URLSearchParams(JSON.parse(init.body).params);
        return typeof search === 'function' ? search(Number(params.get('page')), params) : search;
      }
      if (url.hostname === 'www.goat.com') return goat;
      if (url.hostname === 'stockx.com')
        return typeof stock === 'function'
          ? stock(Number(url.searchParams.get('page')), call)
          : stock;
    });
  }
  function reference(item) {
    assert.equal(item.brand, 'Nike');
    assert.equal(item.quoteOnly, true);
    assert.equal(item.price, 0);
    assert.equal(item.readyToShip, false);
    assert.equal(item.inventoryVerified, false);
    assert.equal(item.inventoryTracking, false);
    assert.equal(item.inventorySource, 'supplier_order');
    assert.equal(item.wholesaleAvailable, false);
    assert.equal(item.collection, 'kobe');
    assert.deepEqual(item.storefronts, ['shop']);
    assert.match(item.name.en, /Kobe/);
    assert.match(item.description.ar, /السعر/);
    assert.match(item.alt.ar, /المنتج/);
    assert.match(item.slug, /^[a-z0-9-]+$/);
    assert.equal(item.id, 'market-' + item.slug);
    assert.ok(item.sizes.includes('11.5'));
    assert.equal(new URL(item.image).protocol, 'https:');
  }
  test('catalog endpoints accept read methods only, HEAD does not consult providers', async () => {
    for (const api of [catalog, stockx]) {
      check(await invoke(api, {}, 'POST'), 405, 'method_not_allowed');
      const head = await invoke(api, {}, 'HEAD');
      check(head, 204);
      assert.match(head.headers['cache-control'], /s-maxage=21600/);
    }
    assert.equal(calls.length, 0);
  });
  test('invalid ranges, missing and array query values never start a provider read', async () => {
    for (const series of [undefined, [], [''], 0, 3, 4.5, 'ten', 13, Infinity]) {
      check(await invoke(catalog, { series }), 400, 'invalid_series');
    }
    for (const n of [-1, 3, 4.5, 13, NaN]) {
      assert.deepEqual(await scrapeMarketplaceSeries(n), {
        items: [],
        goatCount: 0,
        stockxCount: 0,
      });
      assert.deepEqual(await scrapeGoatSeries(n), []);
      assert.deepEqual(sourceUrlsForSeries(n), { goat: '', stockx: '' });
    }
    assert.equal(await fetchHtml(''), '');
    assert.equal(calls.length, 0);
  });
  test('series source mapping distinguishes the nine named models and A.D. query', () => {
    const goat = [4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => sourceUrlsForSeries(n).goat);
    assert.equal(new Set(goat).size, 9);
    assert.match(goat[4], /kobe-8-system$/);
    assert.match(goat[8], /kobe-a-d$/);
    assert.equal(new URL(sourceUrlsForSeries(12).stockx).searchParams.get('s'), 'Kobe A.D.');
    assert.equal(new URL(sourceUrlsForSeries(6).stockx).searchParams.get('s'), 'Kobe 6');
  });
  test('single provider mode merges HTML and paginated search by normalized SKU; untrusted and unsellable records are not published', async () => {
    const pages = [
      {
        nbPages: 4,
        hits: [
          goatHit({
            name: 'Nike Zoom Kobe 6 North &amp; Court $129',
            original_picture_url: '//image.goat.com/attachments/a.jpg?width=720',
          }),
          goatHit({ name: '' }),
          goatHit({ name: 'Other basketball shoe' }),
          goatHit({ name: 'Nike Zoom Kobe 5' }),
          goatHit({ slug: ' ' }),
          goatHit({ slug: undefined }),
          goatHit({ brand_name: 'Competitor' }),
          goatHit({ grid_picture_url: '' }),
          goatHit({ grid_picture_url: 'https://images.invalid/local.webp' }),
          goatHit({ grid_picture_url: 'http://image.goat.com/a.jpg' }),
          goatHit({ grid_picture_url: 'not-a-url' }),
        ],
      },
      {
        hits: [
          goatHit({ sku: 'fiX 1001' }),
          goatHit({
            sku: '',
            brand_name: null,
            name: 'Kobe 6 Frost Buy New',
            slug: 'ice-test',
            main_picture_url: goatImage + '?v=1',
          }),
          goatHit({ sku: '', slug: 'ice-test' }),
        ],
      },
      text('temporarily unavailable', 503),
      { hits: null },
    ];
    routes({ search: (p) => pages[p], goat: goatAnchor() + goatAnchor('Nike Kobe 6 duplicate') });
    const result = cached(
      await invoke(catalog, { series: ['6', '7'], source: [' GOAT ', 'both'] }),
    );
    assert.deepEqual([result.series, result.count, result.source], [6, 3, 'GOAT']);
    result.items.forEach(reference);
    const [first, second, third] = result.items;
    assert.equal(first.name.en, 'Nike Zoom Kobe 6 North & Court');
    assert.equal(first.image, 'https://image.goat.com/attachments/a.jpg?width=720');
    assert.equal(second.name.en, 'Kobe 6 Frost');
    assert.equal(second.sourceSku, '');
    assert.equal(new URL(second.image).searchParams.get('width'), '1200');
    assert.equal(third.sourceSku, 'SHB-1050');
    assert.equal(third.sourceUrl, 'https://www.goat.com/sneakers/' + slug);
    assert.equal(calls.length, 5);
    const queries = calls
      .filter((c) => isSearch(c.url))
      .map(({ init, method }) => {
        assert.equal(method, 'POST');
        const p = new URLSearchParams(JSON.parse(init.body).params);
        assert.equal(p.get('query'), 'Kobe 6');
        assert.equal(p.get('distinct'), 'true');
        assert.equal(p.get('hitsPerPage'), '100');
        return p.get('page');
      });
    assert.deepEqual(queries, ['0', '1', '2', '3']);
  });
  test('search caps unreasonable page counts and preserves valid first-page results despite invalid, failed and empty followups', async () => {
    routes({
      search: (page) =>
        page === 0
          ? { hits: [goatHit()], nbPages: 400 }
          : page === 1
            ? text('not JSON')
            : page === 2
              ? new Error('simulated outage')
              : page === 3
                ? {}
                : { hits: [] },
    });
    const list = await scrapeGoatSeries(6);
    assert.equal(list.length, 1);
    assert.equal(calls.filter((c) => isSearch(c.url)).length, 20);
    reference(list[0]);
  });
  test('HTML fallback decodes escaped markup and alternate labels, skips placeholder links, and prefers a later SKU for the same title', async () => {
    const first =
      '<a href="/sneakers/zoom-kobe-6-sand"><img alt="Nike Kobe 6 Sand" src="' +
      goatImage +
      '"></a>';
    const second =
      '<a href="/sneakers/zoom-kobe-6-sand"><img aria-label="Nike Kobe 6 Sand" src="' +
      goatImage +
      '"></a>SKU: FIX-1119';
    const third = String.raw`<script>{"href":"\u002fsneakers\u002fzoom-kobe-6-deck","title":"Nike Kobe 6 Deck &#39;Test&#39; Make Offer","imageUrl":"https:\/\/image.goat.com\/attachments\/shoe.jpg?foo=1\u0026width=800","styleId":"MARK-110"}</script>`;
    const skip =
      '<a href="/sneakers/collections">Nike Kobe 6 false</a><a href="/sneakers/silhouette-kobe">Nike Kobe 6 false</a><img src="' +
      goatImage +
      '">';
    const wrong =
      '<a href="/sneakers/zoom-kobe-7-wrong">Nike Kobe 7</a><img src="' + goatImage + '">';
    const noImage = '<a href="/sneakers/zoom-kobe-6-empty">Nike Kobe 6</a>';
    const empty = '<a href="/sneakers/not-a-shoe"></a>';
    routes({
      goat: [first, second, third, skip, wrong, noImage, empty].join(gap),
      search: text('failure', 502),
    });
    const items = await scrapeGoatSeries(6);
    assert.equal(items.length, 2);
    assert.deepEqual(
      items.map((x) => x.sourceSku),
      ['FIX-1119', 'MARK-110'],
    );
    assert.equal(items[1].name.en, "Nike Kobe 6 Deck 'Test'");
    assert.equal(items[1].image, 'https://image.goat.com/attachments/shoe.jpg?foo=1&width=800');
  });
  test('merged response preserves independent counts and GOAT image preference across equivalent StockX styles', async () => {
    const other = stockRow({
      urlKey: 'nike-kobe-6-south',
      title: 'Kobe 6 South',
      styleId: 'SHB-2026',
      imageUrl: '//cdn.stockx.com/assets/south.jpg',
    });
    routes({
      search: { hits: [goatHit()] },
      stock: [stockRow(), other].join(gap),
    });
    const out = cached(await invoke(catalog, { series: '6' }));
    assert.deepEqual([out.goatCount, out.stockxCount, out.count], [1, 2, 2]);
    out.items.forEach(reference);
    const [north, south] = out.items;
    assert.equal(north.sourceMarketplace, 'GOAT');
    assert.deepEqual(north.sourceMarketplaces, ['GOAT', 'StockX']);
    assert.ok(north.image.startsWith(goatImage));
    assert.equal(south.sourceUrl, 'https://stockx.com/nike-kobe-6-south');
    assert.equal(south.image, 'https://cdn.stockx.com/assets/south.jpg');
    const alternate = {
      ...north,
      sourceMarketplace: 'StockX',
      sourceMarketplaces: ['StockX'],
      image: stockImage,
    };
    const reverse = mergeMarketplaceItems([alternate], [north]);
    assert.equal(reverse[0].image, north.image);
    assert.deepEqual(mergeMarketplaceItems([], [alternate, alternate]), [alternate]);
  });
  test('missing or short style identifiers use normalized title while distinct long SKUs remain separate', async () => {
    routes({
      search: { hits: [goatHit({ name: 'Nike Kobe 6 Black / White', sku: '' })] },
      stock: stockRow({ title: 'Nike Kobe 6 Black-White', styleId: 'X' }),
    });
    const out = await scrapeMarketplaceSeries(6);
    assert.deepEqual([out.goatCount, out.stockxCount, out.items.length], [1, 1, 1]);
    const [item] = out.items;
    assert.deepEqual(item.sourceMarketplaces, ['GOAT', 'StockX']);
    assert.equal(
      mergeMarketplaceItems(
        [{ ...item, sourceSku: 'A123456' }],
        [{ ...item, sourceSku: 'B123456' }],
      ).length,
      2,
    );
    assert.deepEqual(mergeMarketplaceItems([], []), []);
  });
  test('a listing with only a localized name cannot absorb a named offer without a SKU', async () => {
    routes({
      search: { hits: [goatHit({ sku: '' })] },
      stock: stockRow({ title: 'Kobe 6 South', styleId: '' }),
    });
    const { items } = await scrapeMarketplaceSeries(6);
    const [named, other] = items;
    assert.deepEqual(
      items.map((item) => item.sourceSku),
      ['', ''],
    );
    const localized = { ...other, name: { en: '', ar: 'كوبي 6' } };
    const merged = mergeMarketplaceItems([named], [localized]);
    assert.deepEqual(
      merged.map((item) => item.sourceMarketplaces),
      [['GOAT'], ['StockX']],
    );
    assert.equal(merged[0].image, named.image);
    assert.equal(merged[1].sourceUrl, other.sourceUrl);
    assert.equal(merged[1].name.ar, localized.name.ar);
  });
  test('A.D. and Exodus models are collected in series twelve and the search uses its named model', async () => {
    routes({
      search: {
        hits: [
          goatHit({ name: 'Nike Kobe A.D. Coast', sku: 'AD-1234' }),
          goatHit({
            name: 'Nike Kobe Exodus Team',
            sku: 'EX-1234',
            slug: 'exodus-team',
          }),
          goatHit({ name: 'Nike Kobe 9' }),
        ],
      },
      stock: stockRow({
        title: 'Kobe Protro Special',
        modelName: 'Kobe AD',
        styleId: 'AD-9999',
      }),
    });
    const result = await scrapeMarketplaceSeries(12);
    assert.deepEqual([result.goatCount, result.stockxCount], [2, 1]);
    for (const item of result.items) assert.equal(item.kobeSeries, 'Kobe 12 / Kobe A.D.');
    const req = calls.find((c) => isSearch(c.url));
    assert.equal(new URLSearchParams(JSON.parse(req.init.body).params).get('query'), 'Kobe A.D.');
  });
  test('StockX HTML links capture alt, price and style, excluding unrelated titles and unapproved image hosts', async () => {
    const link =
      '<a href="/nike-kobe-6-court"><img alt="Nike Kobe 6 Court $150" src="' +
      stockImage +
      '"></a><span>Style: SHB-301</span>';
    const wrong = stockRow({ urlKey: 'other-product', title: 'Nike Kobe 9' });
    const noImage = stockRow({
      urlKey: 'empty-product',
      imageUrl: 'https://vendor.invalid/shoe.png',
    });
    const other = '<a href="/basketball-clothing">Fixture</a>';
    routes({
      search: { hits: null },
      stock: [link, wrong, noImage, other].join(gap),
    });
    const out = await scrapeMarketplaceSeries(6);
    assert.equal(out.stockxCount, 1);
    assert.equal(out.items[0].sourceSku, 'SHB-301');
    assert.equal(out.items[0].name.en, 'Nike Kobe 6 Court');
    assert.ok(out.items[0].sourceUrl.endsWith('/nike-kobe-6-court'));
  });
  test('StockX pagination stops after two empty batches and deduplicates repeated listings', async () => {
    routes({
      stock: (page) =>
        page === 1 || page === 3
          ? stockRow()
          : page === 2
            ? text('offline', 502)
            : '<main>no results</main>',
    });
    const out = cached(await invoke(stockx, {}));
    assert.equal(out.count, 1);
    reference(out.items[0]);
    assert.equal(out.items[0].kobeSeries, 'Kobe 6');
    assert.deepEqual(
      calls.map((c) => Number(c.url.searchParams.get('page'))),
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
  });
  test('non-empty provider pagination terminates at twenty pages without duplicate variants', async () => {
    routes({
      stock: (page) =>
        stockRow({
          urlKey: 'kobe-6-page-' + page,
          styleId: 'PAGE-' + String(page).padStart(4, '0'),
        }),
    });
    const all = await scrapeStockXCatalogAll();
    assert.equal(all.length, 20);
    assert.equal(calls.length, 20);
    assert.equal(new Set(all.map((x) => x.sourceSku)).size, 20);
  });
  test('empty search, HTTP failure and offline provider yield an empty reference catalog', async () => {
    routes({
      search: new Error('fixture timeout'),
      goat: text('offline', 503),
      stock: new Error('offline'),
    });
    assert.deepEqual(cached(await invoke(catalog, { series: '8' })), {
      ok: true,
      series: 8,
      count: 0,
      goatCount: 0,
      stockxCount: 0,
      items: [],
    });
    assert.deepEqual(await scrapeStockXCatalogAll(), []);
    assert.equal(calls.length, 11);
  });
  test('declared and streaming HTML limits prevent oversized responses from reaching the parser', async () => {
    provider(() => text('not read', 200, 8000001));
    assert.equal(await fetchHtml('https://source.invalid/large'), '');
    provider(() => text('a'.repeat(8000000) + 'trailing'));
    assert.equal((await fetchHtml('https://source.invalid/streaming')).length, 8000000);
  });
  test('parallel search and HTML abort deadlines are enforced and both timers released', async (t) => {
    const { timers, delays } = abortFixture(t);
    assert.deepEqual(await scrapeGoatSeries(6), []);
    assert.deepEqual(
      delays.sort((a, b) => a - b),
      [7000, 8500],
    );
    assert.equal(timers.size, 0);
    assert.ok(calls.every((c) => c.init.signal.aborted));
  });
  const cv = 'https://storefront-catalog.invalid/api';
  const secret = 'isolated-test-catalog-secret-that-never-leaves-process';
  const defaults = {
    cart: false,
    checkout: false,
    cod: false,
    internationalQuote: false,
    sharedStock: false,
    bankTransfer: false,
    bankRequests: false,
    bankCurrency: null,
    bankKinds: [],
    bankConfiguredKinds: undefined,
    bankDepositPercent: 50,
    channelRevision: undefined,
  };
  const item = { sku: 'COURT-ITEM-M', available: 3, retailPrice: 16.75 };
  const good = {
    version: 1,
    variants: [item],
    policy: { version: 4, rate: '9' },
    capabilities: { cart: true, checkout: true, onlinePayment: true },
    site: { revision: 3, blocks: [] },
  };
  function enableCenter() {
    Object.assign(process.env, {
      CENTER_VISION_API_BASE_URL: cv,
      SHABABUNA_STORE_SECRET: secret,
    });
  }
  function gateway(env) {
    const fixture = 'https://payment-fixture.invalid/';
    for (const [k, v] of Object.entries({
      SESSION_URL: fixture + 'create',
      RETRIEVE_URL: fixture + 'get/{transactionId}',
      REFUND_URL: fixture + 'refund',
      SECRET_KEY: 'dummy',
      WEBHOOK_SECRET: 'dummy',
    }))
      process.env[env + '_' + k] = v;
  }
  test('store endpoint reports missing configuration and refuses writes without a network attempt', async () => {
    assert.deepEqual(check(await invoke(store, {})), {
      ok: false,
      configured: false,
    });
    const write = await invoke(store, {}, 'POST');
    assert.equal(write.code, 405);
    assert.deepEqual(write.body, { ok: false });
    assert.equal(write.headers['cache-control'], 'no-store');
    enableCenter();
    process.env.SHABABUNA_STORE_SECRET = 'short';
    assert.deepEqual(check(await invoke(store, {}), 503), { ok: false });
    process.env.SHABABUNA_STORE_SECRET = secret;
    process.env.CENTER_VISION_API_BASE_URL = 'http://insecure.invalid/api';
    assert.deepEqual(check(await invoke(store, {}), 503), { ok: false });
    assert.equal(calls.length, 0);
  });
  test('public store reference lookup is private to the central service and cannot advertise incomplete online payment providers', async () => {
    enableCenter();
    provider(() => good);
    const res = await invoke(store, {
      sku: 'discard this browser-supplied reference',
    });
    assert.equal(res.headers['cache-control'], 'no-store');
    const data = check(res);
    assert.equal(data.ok, true);
    assert.deepEqual(data.variants, [item]);
    assert.deepEqual(data.policy, good.policy);
    assert.deepEqual(data.site, good.site);
    assert.deepEqual(data.capabilities, {
      ...defaults,
      cart: true,
      checkout: true,
      onlinePayment: false,
      onlineMethods: [],
      artwork: true,
      inbox: true,
    });
    assert.ok(!JSON.stringify(data).includes(secret));
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call.method, 'POST');
    assert.equal(call.url.toString(), cv + '/v1/public/store/shababuna/catalog');
    assert.equal(call.init.headers.Authorization, 'Bearer ' + secret);
    assert.equal(call.init.cache, 'no-store');
    assert.equal(call.init.redirect, 'error');
    // The full checkout identity registry is larger than the preview contract.
    // Derive its two partitions independently of the generated listing flags.
    const eligible = staticProducts.filter(
      (p) => !p.quoteOnly && !p.comingSoon && p.available !== false,
    );
    const requiresListing = (p) => ['molten', 'padded'].includes(p.collection);
    const activeSkus = (p) => p.variants.filter((v) => v.active !== false).map((v) => v.sku);
    assert.deepEqual(
      products,
      eligible.map((p) => ({
        id: p.id,
        slug: p.slug,
        retailAvailable: p.retailAvailable !== false,
        reservationAvailable: p.reservationAvailable === true,
        ...(requiresListing(p) ? { listingRequired: true } : {}),
        skus: activeSkus(p),
      })),
    );
    const registered = products.flatMap((p) => p.skus);
    const previews = eligible.filter((p) => !requiresListing(p)).flatMap(activeSkus);
    const listingOnly = eligible.filter(requiresListing).flatMap(activeSkus);
    assert.equal(products.length, 144);
    assert.equal(registered.length, 579);
    assert.equal(new Set(registered).size, 579);
    assert.equal(listingOnly.length, 88);
    assert.equal(previews.length, 491);
    const request = JSON.parse(call.init.body);
    assert.deepEqual(request, { reference: previews });
    assert.ok(request.reference.length <= 500);
    const sent = new Set(request.reference);
    assert.ok(listingOnly.every((sku) => !sent.has(sku)));
    assert.deepEqual(new Set([...sent, ...listingOnly]), new Set(registered));
  });
  test('a catalog outage, response version mismatch or malformed variants returns 503 without leaking provider details', async () => {
    enableCenter();
    for (const problem of [
      new Error('backend diagnostics'),
      text('secret diagnostics', 503),
      text('broken-data'),
      { ...good, version: 2 },
      { ...good, variants: null },
      null,
    ]) {
      provider(() => problem);
      const res = await invoke(store, {});
      assert.deepEqual(check(res, 503), { ok: false });
      assert.equal(res.headers['cache-control'], 'no-store');
    }
  });
  test('catalog payment methods require checkout, retrieval, refund and webhook readiness plus both operator release switches', async () => {
    enableCenter();
    provider(() => good);
    const capabilities = async () => check(await invoke(store, {})).capabilities;
    gateway('PAYMENTS');
    process.env.SHABABUNA_PROVIDER_READY = 'true';
    assert.equal((await capabilities()).onlinePayment, false);
    process.env.SHABABUNA_PAYMENT_CALLBACKS_ENABLED = 'true';
    assert.deepEqual((await capabilities()).onlineMethods, ['online_card']);
    gateway('LIBYAN_BANK_CARD');
    assert.deepEqual((await capabilities()).onlineMethods, ['online_card', 'libyan_bank_card']);
    for (const missing of [
      'SESSION_URL',
      'RETRIEVE_URL',
      'WEBHOOK_SECRET',
      'REFUND_URL',
      'SECRET_KEY',
    ]) {
      gateway('PAYMENTS');
      delete process.env['PAYMENTS_' + missing];
      assert.deepEqual((await capabilities()).onlineMethods, ['libyan_bank_card']);
    }
    process.env.SHABABUNA_ARTWORK_ENABLED = 'false';
    provider(() => ({ ...good, capabilities: null }));
    assert.deepEqual(await capabilities(), {
      ...defaults,
      inbox: true,
      artwork: false,
      onlinePayment: false,
      onlineMethods: [],
    });
  });
});
