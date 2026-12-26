import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  CatalogProvider,
  mergeCatalogProducts,
  storeProducts,
  useCatalog,
} from '../../src/context/CatalogContext';
import { useEdition } from '../../src/context/SiteContent';
import { products } from '../../src/data/products';

let commerce, store, market, idle;
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => commerce }));
vi.mock('../../src/data/spaldingOfficialProducts', () => ({ spaldingOfficialProducts: [] }));
// A small reviewed assortment makes provenance, inventory and price races deterministic.
vi.mock('../../src/data/products', () => {
  const shirt = {
    id: 'shirt',
    slug: 'shirt',
    sku: 'SHIRT',
    name: 'Team Shirt',
    sourceSku: 'ABC-123',
    image: '/images/team.webp',
    mediaStatus: 'approved',
    brand: 'Local',
    category: 'kits',
    subcategory: 'teams',
    productType: 'shirt',
    status: 'active',
    sizes: ['S', 'M'],
    colors: [{ key: 'green' }],
    inventoryLocation: 'LY',
    inventoryTracking: true,
    lowStockThreshold: 3,
    price: 10,
    sourceMarketplace: 'existing',
    variants: [
      { sku: 'SHIRT-S', size: 'S', inventoryTracking: true, stock: 10 },
      { sku: 'SHIRT-M', size: 'M' },
    ],
  };
  return {
    allBrands: ['Local'],
    allColors: [{ key: 'default' }],
    allSizes: ['OS'],
    allProductTypes: ['equipment'],
    products: [
      shirt,
      {
        ...shirt,
        id: 'socks',
        slug: 'socks',
        sourceSku: '',
        name: { en: 'Team Socks' },
        newArrival: true,
        bestSeller: true,
        sourceMarketplaces: ['local'],
        variants: [{ sku: 'SOCKS-M' }],
        brand: 'Team',
        pricingRateSource: 'site_exchange_rate',
        priceLydSource: 135,
        colors: [{}, { key: 'black' }],
        sizes: ['M'],
        productType: 'socks',
        reservationAvailable: true,
      },
      {
        ...shirt,
        id: 'ball',
        slug: 'ball',
        sourceSku: '',
        sourceMarketplace: null,
        name: { ar: 'كرة' },
        brand: 'Arena',
        colors: undefined,
        sizes: undefined,
        variants: [{ sku: 'BALL' }],
      },
      {
        ...shirt,
        id: 'hidden',
        slug: 'hidden',
        sourceSku: 'HIDDEN001',
        image: '',
        variants: [{ sku: 'HIDDEN' }],
      },
    ],
  };
});
const feed = [
  { slug: 'shirt', sku: 'SHIRT-S', price: 17, preorder: false, available: 2 },
  { slug: 'socks', sku: 'SOCKS-M', price: 11, preorder: true, available: null },
  { slug: 'ball', sku: 'BALL', price: 20, preorder: false, available: 5 },
  { slug: 'hidden', sku: 'HIDDEN', price: 10, preorder: false, available: 1 },
];
const capabilities = {
  cart: true,
  checkout: true,
  bankTransfer: true,
  bankRequests: true,
  bankKinds: ['ready', 'reservation'],
  channelRevision: 5,
};
function release(overrides = {}) {
  return Response.json({
    ok: true,
    policy: { version: 1 },
    capabilities,
    variants: feed,
    site: {
      revision: 3,
      blocks: [{ kind: 'feature', path: '/', link: '/products/shirt', en: 'Feature', ar: 'مختار' }],
    },
    ...overrides,
  });
}
function mount(path = '/products/shirt') {
  history.replaceState({}, '', path);
  return renderHook(() => ({ catalog: useCatalog(), edition: useEdition(), go: useNavigate() }), {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={[path]}>
        <CatalogProvider>{children}</CatalogProvider>
      </MemoryRouter>
    ),
  });
}
function schedule() {
  idle = [];
  vi.stubGlobal(
    'requestIdleCallback',
    vi.fn((callback) => idle.push(callback)),
  );
  vi.stubGlobal('cancelIdleCallback', vi.fn());
}
beforeEach(() => {
  commerce = { acceptPolicy: vi.fn(), usdToLydRate: 9, rateReady: true };
  store = vi.fn(async () => release());
  market = vi.fn(async () => Response.json({ items: [] }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => (url === '/api/store-catalog' ? store(init) : market(url, init))),
  );
  schedule();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState({}, '', '/');
});

it('loads published prices, keeps unreviewed images hidden and releases only verified capabilities', async () => {
  commerce.rateReady = false;
  const { result } = mount('/shop');
  expect(result.current.catalog.capabilities.checkout).toBe(false);
  expect(result.current.catalog.getProductById('socks')).toMatchObject({
    available: false,
    pricingRateUnavailable: true,
  });
  await act(async () => idle[1]());
  const { catalog, edition } = result.current;
  expect(catalog.status).toBe('ready');
  expect(catalog.getProduct('hidden')).toBeUndefined();
  expect(catalog.getProduct('socks')).toMatchObject({
    price: 11,
    reservationAvailable: true,
    available: true,
  });
  expect(catalog.getProductById('shirt')).toMatchObject({ stock: 2, readyToShip: true, price: 17 });
  expect(catalog.capabilities).toMatchObject({
    checkout: true,
    bankRequests: true,
    bankConfiguredKinds: [],
    bankDepositPercent: 50,
    channelRevision: 5,
  });
  expect(catalog.featuredProducts().map((p) => p.id)).toEqual(['shirt']);
  expect(catalog.newArrivals().map((p) => p.id)).toEqual(['socks']);
  expect(catalog.bestSellers().map((p) => p.id)).toEqual(['socks']);
  expect(catalog.readyToShipProducts().map((p) => p.id)).toEqual(['shirt', 'ball']);
  expect(catalog.productsByCategory('ready-to-ship')).toEqual(catalog.readyToShipProducts());
  expect(catalog.productsByCategory('kits')).toHaveLength(3);
  expect(catalog.productsBySubcategory('kits', 'teams')).toHaveLength(3);
  expect(catalog.isLowStock(catalog.getProduct('shirt'))).toBe(true);
  expect(catalog.isLowStock(catalog.getProduct('ball'))).toBe(false);
  expect(catalog.isLowStock(catalog.getProduct('socks'))).toBe(false);
  expect(
    catalog
      .relatedProducts(catalog.getProduct('shirt'))
      .map((p) => p.id)
      .sort(),
  ).toEqual(['ball', 'socks']);
  expect(catalog.allBrands).toEqual(['Local', 'Arena', 'Team']);
  expect(catalog.allSizes).toEqual(['S', 'M']);
  expect(catalog.allColors.map((c) => c.key)).toEqual(['green', 'black']);
  expect(catalog.allProductTypes).toEqual(['shirt', 'socks']);
  expect(edition.revision).toBe(3);
});

it('adds marketplace attribution only and never accepts third-party availability, media, price or new listings', async () => {
  const matches = [
    null,
    { name: 'No id' },
    { id: 'outside', name: 'Unreviewed', image: 'https://invalid.example/item' },
    {
      id: 'remote-shirt',
      sourceSku: 'ABC_123',
      sourceMarketplace: 'remote',
      price: 1,
      image: 'https://invalid.example/item',
      stock: 500,
    },
    { id: 'remote-socks', name: 'Team Socks', sourceMarketplaces: ['local', 'other', ''] },
    { id: 'ball', name: { ar: 'كرة' }, sourceMarketplace: 'verified' },
  ];
  market
    .mockResolvedValueOnce(Response.json({ items: matches }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: null }))
    .mockRejectedValueOnce(Error('offline'));
  const { result } = mount();
  await waitFor(() => expect(result.current.catalog.status).toBe('ready'));
  await act(async () => idle[0]());
  expect(market).toHaveBeenCalledTimes(10);
  expect(result.current.catalog.products).toHaveLength(3);
  expect(result.current.catalog.getProductById('outside')).toBeUndefined();
  expect(result.current.catalog.getProduct('shirt')).toMatchObject({
    stock: 2,
    price: 17,
    image: '/images/team.webp',
    sourceMarketplaces: ['existing', 'remote'],
  });
  expect(result.current.catalog.getProduct('socks').sourceMarketplaces).toEqual(['local', 'other']);
  expect(result.current.catalog.getProduct('ball').sourceMarketplaces).toEqual(['verified']);
  await act(async () => result.current.go('/search'));
  expect(result.current.catalog.getProduct('shirt').sourceMarketplaces).toEqual([
    'existing',
    'remote',
  ]);
  expect(market).toHaveBeenCalledTimes(10);
});

it('prevents an earlier success or failure from reopening bank checkout after a newer closed release', async () => {
  const slow = Promise.withResolvers(),
    older = Promise.withResolvers();
  store.mockImplementationOnce(() => slow.promise).mockImplementationOnce(() => older.promise);
  const { result } = mount('/cart');
  let outstanding;
  act(() => {
    outstanding = result.current.catalog.refresh();
  });
  expect(result.current.catalog.status).toBe('loading');
  store.mockResolvedValueOnce(
    release({ variants: [], capabilities: { cart: true, checkout: false, bankTransfer: true } }),
  );
  await act(async () => result.current.catalog.refresh());
  expect(result.current.catalog.products).toEqual([]);
  await act(async () => {
    slow.resolve(release());
    older.reject(Error('old error'));
    await outstanding;
  });
  expect(commerce.acceptPolicy).toHaveBeenCalledOnce();
  expect(result.current.catalog.status).toBe('ready');
  expect(result.current.catalog.products).toEqual([]);
  expect(result.current.catalog.error).toBeNull();
  expect(result.current.catalog.capabilities.bankTransfer).toBe(false);
  expect(result.current.catalog.allColors).toEqual([{ key: 'default' }]);
  expect(result.current.catalog.allBrands).toEqual(['Local']);
  expect(result.current.catalog.allSizes).toEqual(['OS']);
  expect(result.current.catalog.allProductTypes).toEqual(['equipment']);
});

it('fails closed during an outage and reloads on a visible reconnect without reverting the content revision', async () => {
  const { result } = mount('/checkout');
  await waitFor(() => expect(result.current.catalog.status).toBe('ready'));
  store.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await act(async () => result.current.catalog.refresh());
  expect(result.current.catalog.status).toBe('static');
  expect(result.current.catalog.getProduct('shirt')).toMatchObject({
    available: false,
    inventoryVerified: false,
    stock: 0,
    inventoryRuntimeStatus: 'cloud_required',
    variants: [expect.objectContaining({ stock: 0, readyToShip: false, inventoryVerified: false })],
  });
  expect(result.current.catalog.capabilities).toMatchObject({
    cart: false,
    checkout: false,
    bankRequests: false,
    bankTransfer: false,
  });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  act(() => window.dispatchEvent(new Event('online')));
  expect(store).toHaveBeenCalledTimes(2);
  visibility.mockReturnValue('visible');
  store.mockResolvedValueOnce(
    release({
      site: { revision: 1, blocks: [] },
      capabilities: {
        ...capabilities,
        bankConfiguredKinds: ['reservation', null, {}],
        bankCurrency: 'LYD',
        bankDepositPercent: 100,
        inbox: true,
        artwork: true,
        onlinePayment: true,
        onlineMethods: ['online_card', 'libyan_bank_card', 'invalid'],
      },
    }),
  );
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  expect(result.current.catalog.status).toBe('ready');
  expect(result.current.catalog.getProduct('shirt').stock).toBe(2);
  expect(result.current.catalog.capabilities).toMatchObject({
    artwork: true,
    bankConfiguredKinds: ['reservation'],
    bankDepositPercent: 100,
    onlineMethods: ['online_card', 'libyan_bank_card'],
  });
  expect(result.current.edition.revision).toBe(3);
});

it('cancels deferred work, ignores late enrichment and stops refresh timers on unmount', async () => {
  const waiting = mount('/shop');
  expect(idle).toHaveLength(2);
  waiting.unmount();
  expect(cancelIdleCallback).toHaveBeenCalledWith(1);
  expect(cancelIdleCallback).toHaveBeenCalledWith(2);
  await act(async () => idle[1]());
  expect(store).not.toHaveBeenCalled();
  vi.stubGlobal('requestIdleCallback', undefined);
  vi.stubGlobal('cancelIdleCallback', undefined);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const slow = Promise.withResolvers();
  market.mockImplementationOnce(() => slow.promise);
  const { unmount, result } = mount('/discover');
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(store).toHaveBeenCalledOnce();
  expect(market).toHaveBeenCalled();
  expect(result.current.catalog.status).toBe('ready');
  await act(async () => vi.advanceTimersByTimeAsync(300000));
  expect(store).toHaveBeenCalledTimes(2);
  unmount();
  expect(market.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => {
    slow.resolve(
      Response.json({ items: [{ id: 'late', sourceSku: 'ABC123', sourceMarketplace: 'late' }] }),
    );
    await vi.advanceTimersByTimeAsync(300000);
  });
  expect(store).toHaveBeenCalledTimes(2);
  expect(result.current.catalog.getProduct('shirt').sourceMarketplaces).toBeUndefined();
});

it('keeps retired products out and rejects contradictory quote or preview flags', () => {
  const base = products[0];
  const quote = { ...feed[0], quoteOnly: true, price: 0, available: 0 };
  expect(storeProducts([base], [quote])[0]).toMatchObject({
    quoteOnly: true,
    stock: 0,
    available: false,
  });
  for (const change of [
    { price: 1 },
    { preorder: true },
    { available: 1 },
    { wholesale: 1 },
    { minimum: 2 },
    { displayOnly: true },
  ])
    expect(() => storeProducts([base], [{ ...quote, ...change }])).toThrow('invalid_catalog');
  expect(() => storeProducts([base], [quote, { ...feed[0], sku: 'SHIRT-M' }])).toThrow(
    'invalid_catalog',
  );
  expect(storeProducts([base], [{ ...feed[0], sharedStock: true }])).toEqual([]);
  expect(
    storeProducts([{ ...base, variants: [{ ...base.variants[0], active: false }] }], feed),
  ).toEqual([]);
  expect(storeProducts([base], [{ ...feed[0], preorder: true }])).toEqual([]);
  expect(storeProducts([{ id: 'retired' }], feed)).toEqual([]);
});

it('keeps trusted local images and explicit variant terms when overlay rows contain partial data', () => {
  const base = {
    id: 'item',
    name: { en: 'Shirt' },
    description: { en: 'Training' },
    price: 10,
    image: '/images/sample.webp',
    socialImage: '/images/local.webp',
  };
  const row = {
    product_id: 'item',
    variant_id: 'small',
    sku: 'S',
    inventory_tracking: true,
    inventory_quantity: 2,
    unit_price: 12,
    updated_at: '2026-12-21',
    compare_at_price: 15,
    variant_data: {
      nameAr: 'قميص',
      descriptionAr: 'تدريب',
      brand: 'Brand',
      category: 'kits',
      subcategory: 'teams',
      productType: 'shirt',
      imageUrl: 'https://invalid.example/replaced',
      socialImageUrl: '//invalid.example/social',
      wholesalePrice: 8,
      wholesaleMin: 2,
      inventoryPoolKey: 'pool',
      inventoryPoolStock: 3,
      largeEquipment: false,
      madeInUSA: false,
      retailAvailable: true,
      wholesaleAvailable: true,
      customizable: true,
      featured: true,
      newArrival: true,
      bestSeller: true,
      comingSoon: false,
      quoteOnly: false,
      minimumOrder: 2,
      inventorySource: 'center_vision',
    },
  };
  const another = {
    ...row,
    variant_id: 'large',
    sku: 'L',
    unit_price: 14,
    updated_at: '2026-12-20',
    variant_data: { wholesalePrice: 10 },
  };
  const [current] = mergeCatalogProducts([base, { id: 'absent' }], [null, row, another], {
    authoritative: true,
  });
  expect(current).toMatchObject({
    name: { en: 'Shirt', ar: 'قميص' },
    description: { en: 'Training', ar: 'تدريب' },
    image: base.image,
    socialImage: base.socialImage,
    price: 12,
    compareAt: 15,
    stock: 4,
    wholesalePrice: 8,
    wholesalePriceVaries: true,
    priceVaries: true,
    wholesaleAvailable: true,
    retailAvailable: true,
    deliveryProfile: 'ready',
    catalogUpdatedAt: '2026-12-21',
    inventorySource: 'center_vision',
  });
  expect(current.variants[0]).toMatchObject({ inventoryPoolKey: 'pool', inventoryPoolStock: 3 });
  expect(mergeCatalogProducts([base], [], { authoritative: true })).toEqual([]);
  expect(mergeCatalogProducts([base], [{}])[0]).toEqual(base);
  const [fallback] = mergeCatalogProducts(
    [{ id: 'item', price: 15 }],
    [
      {
        ...row,
        unit_price: 'invalid',
        variant_data: {
          nameEn: 'New',
          descriptionEn: 'Text',
          imageUrl: '/images/ok.webp',
          socialImageUrl: '/images/social.webp',
        },
      },
    ],
  );
  expect(fallback).toMatchObject({
    price: 15,
    image: '/images/ok.webp',
    socialImage: '/images/social.webp',
    name: { en: 'New', ar: 'New' },
    description: { en: 'Text', ar: 'Text' },
  });
});

it('checks revisions only in visible tabs and updates inventory after a change without a reload', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const revision = '1'.repeat(64),
    next = '2'.repeat(64);
  store
    .mockImplementationOnce(async () => release({ revision }))
    .mockImplementationOnce(async () => release({ revision: next, variants: [] }));
  market
    .mockImplementationOnce(async () => Response.json({ revision }))
    .mockImplementationOnce(async () => Response.json({ revision: next }));
  const { result } = mount();
  const advance = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));
  await advance(0);
  expect(result.current.catalog.getProduct('shirt').stock).toBe(2);
  await advance(2500);
  expect(market.mock.calls[0][0]).toBe('/api/store-catalog?revision=1');
  expect(store).toHaveBeenCalledOnce();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await advance(2500);
  expect(market).toHaveBeenCalledOnce();
  visibility.mockReturnValue('visible');
  await advance(2500);
  expect(store).toHaveBeenCalledTimes(2);
  expect(result.current.catalog.getProduct('shirt')).toBeUndefined();
});

it('backs off malformed or failed revision reads and retries a failed refresh even when the old revision is cached', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const revision = 'a'.repeat(64);
  store
    .mockImplementationOnce(async () => release({ revision }))
    .mockImplementationOnce(async () => new Response(null, { status: 503 }))
    .mockImplementationOnce(async () => release({ revision }));
  market
    .mockImplementationOnce(async () => new Response(null, { status: 502 }))
    .mockImplementationOnce(async () => Response.json({ revision: 123 }))
    .mockImplementationOnce(async () => Response.json({ revision: 'b'.repeat(64) }));
  const { result } = mount();
  const advance = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));
  await advance(2500);
  await advance(4999);
  expect(market).toHaveBeenCalledOnce();
  await advance(1);
  expect(market).toHaveBeenCalledTimes(2);
  await advance(10000);
  expect(result.current.catalog.capabilities.cart).toBe(false);
  expect(result.current.catalog.getProduct('shirt').stock).toBe(0);
  await advance(19999);
  expect(store).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(result.current.catalog.getProduct('shirt').stock).toBe(2);
  expect(market).toHaveBeenCalledTimes(3);
  expect(store).toHaveBeenCalledTimes(3);
});

it('ignores older probes after explicit refresh or unmount and releases pending timers', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const earlier = Promise.withResolvers(),
    last = Promise.withResolvers();
  store.mockImplementation(async () => release({ revision: 'a'.repeat(64) }));
  market.mockImplementationOnce(() => earlier.promise).mockImplementationOnce(() => last.promise);
  const { result, unmount } = mount();
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  await act(async () => result.current.catalog.refresh());
  await act(async () => {
    earlier.resolve(Response.json({ revision: 'b'.repeat(64) }));
    await vi.advanceTimersByTimeAsync(2500);
  });
  unmount();
  await act(async () => {
    last.resolve(Response.json({ revision: 'c'.repeat(64) }));
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(market).toHaveBeenCalledTimes(2);
  expect(store).toHaveBeenCalledTimes(2);
});

it('keeps approved Arabic names and descriptions when an editor revises only English', () => {
  const base = {
    id: 'shoe',
    name: { en: 'Shoe', ar: 'حذاء' },
    description: { en: 'Court', ar: 'داخل الملعب' },
  };
  const [edited] = mergeCatalogProducts(
    [base],
    [
      {
        product_id: 'shoe',
        variant_id: 'one',
        sku: 'SHOE',
        variant_data: { nameEn: 'New shoe', descriptionEn: 'New court' },
      },
    ],
  );
  expect(edited.name).toEqual({ en: 'New shoe', ar: 'حذاء' });
  expect(edited.description).toEqual({ en: 'New court', ar: 'داخل الملعب' });
});
