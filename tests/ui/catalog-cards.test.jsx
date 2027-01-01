import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  CatalogProvider,
  mergeCatalogProducts,
  storeProducts,
  useCatalog,
} from '../../src/context/CatalogContext';
import { CartProvider, useCart } from '../../src/context/CartContext';
import { CompareProvider } from '../../src/context/CompareContext';
import { UserDataProvider } from '../../src/context/UserDataContext';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { products } from '../../src/data/products';
import { STORAGE_KEYS } from '../../src/config';
import ProductCard from '../../src/components/shop/ProductCard';

// Only the local assortment and its upstream responses are synthetic. Rendering,
// stock binding, wishlist, variant selection and cart review use the real providers.
const config = vi.hoisted(() => ({
  countryCode: 'LY',
  usdToLydRate: 9,
  rateReady: true,
  acceptPolicy: vi.fn(),
  format: (amount) => amount.toFixed(2) + ' USD',
}));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => config }));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock('../../src/data/spaldingOfficialProducts', () => ({ spaldingOfficialProducts: [] }));
vi.mock('../../src/data/products', () => ({
  allColors: [],
  allBrands: ['Fixture'],
  allProductTypes: [],
  allSizes: [],
  products: [
    {
      id: 'training',
      slug: 'training-top',
      name: { en: 'Training top', ar: 'قميص تدريب' },
      sku: 'TOP',
      status: 'active',
      image: '/images/local-top.webp',
      mediaStatus: 'approved',
      brand: 'Fixture',
      price: 50,
      inventoryTracking: true,
      inventoryVerified: true,
      legacyLha: true,
      inventoryLocation: 'LY',
      inventorySource: 'owner_confirmed_lha_color_stock',
      sizes: ['S', 'M', 'L'],
      colors: [
        { key: 'red', name: 'Red', hex: '#aa0000', image: '/images/red.webp' },
        { key: 'blue', name: 'Blue', hex: '#0000aa', image: '/images/blue.webp' },
      ],
      variants: [
        ['S', 'red'],
        ['M', 'red'],
        ['L', 'blue'],
      ].map(([size, color]) => ({
        size,
        color,
        sku: 'TOP-' + size,
        inventoryPoolKey: 'color:' + color,
        inventoryPoolStock: 5,
        stock: 5,
        inventoryTracking: true,
      })),
    },
  ],
}));
const [top] = products;
const mapping = (index, available, price = 45) => {
  const { sku, color, size } = top.variants[index];
  return {
    slug: top.slug,
    sku,
    color,
    size,
    price,
    available,
    preorder: false,
    sharedStock: true,
    merchantVariant: top.id + ':' + sku,
  };
};
const ordinary = {
  id: 'other',
  slug: 'other-shoe',
  sku: 'OTHER',
  status: 'active',
  name: { en: 'Other shoe', ar: 'حذاء' },
  image: '/images/footwear.webp',
  mediaStatus: 'approved',
  price: 42,
  inventoryTracking: false,
  variants: [{ sku: 'SHOE-S', color: 'red', size: 'S', inventoryTracking: false }],
};
let feed;
const publish = (variants, cart = true) => {
  feed = {
    ok: true,
    variants,
    capabilities: { cart, checkout: cart },
    policy: { rate: 9, version: 1, freeUsd: 7000, deliveryLyd: 2000 },
  };
};
const request = async (path) => {
  if (path === '/api/store-catalog') return new Response(JSON.stringify(feed));
  throw new Error('Unexpected URL ' + path);
};
function Probe({ product, displayColor }) {
  const catalog = useCatalog(),
    bag = useCart(),
    location = useLocation();
  const item = product === undefined ? catalog.getProduct(top.slug) : product;
  return (
    <>
      <output data-testid="path">{location.pathname + location.search + location.hash}</output>
      <output data-testid="cart">{JSON.stringify(bag.items)}</output>
      <button onClick={() => void catalog.refresh()}>Refresh</button>
      {catalog.status === 'ready' && bag.hydrated && (
        <ProductCard product={item} displayColor={displayColor} eager />
      )}
    </>
  );
}
async function open(props = {}, language = true) {
  const card = <Probe {...props} />;
  const screenView = render(
    <MemoryRouter initialEntries={['/cart']}>
      <CatalogProvider>
        <CartProvider>
          <CompareProvider>
            <UserDataProvider>
              {language ? <LanguageProvider>{card}</LanguageProvider> : card}
            </UserDataProvider>
          </CompareProvider>
        </CartProvider>
      </CatalogProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('article');
  return screenView;
}
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const lines = () => JSON.parse(screen.getByTestId('cart').textContent);
const refresh = async (variants, cart = true) => {
  publish(variants, cart);
  click('Refresh');
  await screen.findByRole('article');
};
beforeEach(() => {
  history.replaceState({}, '', '/cart');
  publish([mapping(0, 2)]);
  vi.stubGlobal('fetch', vi.fn(request));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState({}, '', '/');
});

it('quick-adds the exact mapped SKU, caps it at live stock, and retains the saved line when the mapping vanishes', async () => {
  await open({ displayColor: 'red' });
  expect(screen.getByText('Ready to Ship')).toBeVisible();
  expect(screen.getByRole('img', { name: 'Training top' })).toHaveAttribute(
    'src',
    expect.stringContaining('/images/red.webp'),
  );
  for (const link of screen.getAllByRole('link', { name: 'Training top' }))
    expect(link).toHaveAttribute('href', '/products/training-top?color=red');
  click('Add to wishlist');
  expect(button('Remove from wishlist')).toHaveAttribute('aria-pressed', 'true');
  click('Remove from wishlist');
  expect(button('Add to wishlist')).toHaveAttribute('aria-pressed', 'false');
  vi.useFakeTimers();
  const quick = button('Quick Add');
  fireEvent.click(quick);
  fireEvent.click(quick);
  expect(quick).toBeDisabled();
  expect(lines()).toMatchObject([
    {
      id: top.id,
      key: 'product:training:red-S-retail',
      sku: 'TOP-S',
      quantity: 1,
      price: 45,
      deliveryProfile: 'ready',
      maxStock: 2,
      unavailable: false,
    },
  ]);
  expect(lines()[0]).not.toHaveProperty('inventoryPoolKey');
  act(() => vi.advanceTimersByTime(140));
  expect(quick).toHaveTextContent('Added');
  act(() => vi.advanceTimersByTime(900));
  expect(quick).toHaveTextContent('Quick Add');
  fireEvent.click(quick);
  act(() => vi.advanceTimersByTime(1040));
  fireEvent.click(quick);
  expect(lines()).toMatchObject([{ quantity: 2 }]);
  act(() => vi.advanceTimersByTime(1040));
  vi.useRealTimers();
  await refresh([mapping(0, 1, 47)]);
  expect(lines()).toMatchObject([
    { quantity: 2, price: 45, unavailable: true, offer: { price: 47, quantity: 1 } },
  ]);
  await refresh([]);
  expect(screen.getByText('Stock pending')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Quick Add' })).toBeNull();
  expect(lines()).toMatchObject([
    { quantity: 2, price: 45, unavailable: true, maxStock: 0, offer: null },
  ]);
  await refresh([mapping(0, 0)]);
  expect(screen.getByText('Unavailable')).toBeVisible();
  expect(lines()[0].unavailable).toBe(true);
  await refresh([mapping(0, 2)]);
  expect(lines()[0].unavailable).toBe(false);
});

it('lists only purchasable mapped colours and sizes, switches variants, and closes after adding exactly once', async () => {
  publish([mapping(0, 2), mapping(1, 1, 46), mapping(2, 3, 47)]);
  await open();
  click('Choose options');
  expect(screen.getByRole('dialog')).toHaveFocus();
  fireEvent.click(screen.getByRole('radio', { name: 'M' }));
  expect(screen.getByText('46.00 USD')).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: 'Blue' }));
  expect(screen.queryByRole('radio', { name: 'M' })).toBeNull();
  expect(screen.getByRole('radio', { name: 'L' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByText('47.00 USD')).toBeVisible();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(lines()).toEqual([]);
  await refresh([mapping(0, 2), mapping(1, 0, 46), mapping(2, 3, 47)]);
  click('Choose options');
  expect(screen.queryByRole('radio', { name: 'M' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Blue' }));
  vi.useFakeTimers();
  const add = button('Add to bag');
  fireEvent.click(add);
  fireEvent.click(add);
  expect(lines()).toMatchObject([{ sku: 'TOP-L', quantity: 1 }]);
  expect(add).toBeDisabled();
  expect(screen.getByRole('radio', { name: 'Blue' })).toHaveAttribute('aria-checked', 'true');
  act(() => vi.advanceTimersByTime(180));
  expect(screen.getByRole('dialog')).toHaveTextContent('Added');
  expect(add).toBeDisabled();
  fireEvent.click(add);
  act(() => vi.advanceTimersByTime(700));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(lines()).toMatchObject([
    {
      sku: 'TOP-L',
      color: 'blue',
      size: 'L',
      maxStock: 3,
      price: 47,
      quantity: 1,
      unavailable: false,
    },
  ]);
});

it('routes a quote-only item to an encoded request even if checkout is unavailable, with no inventory claim', async () => {
  publish([], false);
  await open({ product: { ...ordinary, slug: 'special / red & blue', quoteOnly: true, price: 0 } });
  expect(screen.getByText('Price on request')).toBeVisible();
  click('Request price');
  expect(screen.getByTestId('path')).toHaveTextContent(
    '/teams-wholesale?product=special%20%2F%20red%20%26%20blue#team-quote',
  );
  expect(lines()).toEqual([]);
});

it('cancels the delayed sheet dismissal when a customer closes and reopens to choose another size', async () => {
  publish([mapping(0, 2), mapping(1, 1)]);
  await open();
  vi.useFakeTimers();
  click('Choose options');
  click('Add to bag');
  act(() => vi.advanceTimersByTime(180));
  fireEvent.keyDown(document, { key: 'Escape' });
  click('Choose options');
  act(() => vi.advanceTimersByTime(700));
  expect(button('Add to bag')).toBeEnabled();
  fireEvent.click(screen.getByRole('radio', { name: 'M' }));
  click('Add to bag');
  expect(lines().map(({ sku, quantity }) => [sku, quantity])).toEqual([
    ['TOP-S', 1],
    ['TOP-M', 1],
  ]);
  act(() => vi.advanceTimersByTime(880));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each([
  ['Coming soon', { comingSoon: true }],
  ['Unavailable', { status: 'archived' }],
  ['Stock pending', { displayOnly: true }],
  ['Preview', { displayOnly: true }, false],
  ['Preview', { reservationAvailable: true }, false],
])('labels %s inventory without an order button', async (label, override, enabled = true) => {
  publish([], enabled);
  await open({ product: { ...ordinary, ...override } });
  const card = within(screen.getByRole('article'));
  expect(card.getByText(label)).toBeVisible();
  expect(card.getAllByRole('button')).toEqual([button('Add to wishlist')]);
});

it.each([
  ['New', { newArrival: true, bestSeller: true, compareAt: 50 }],
  ['Popular', { bestSeller: true, compareAt: 50 }],
  ['Sale', { compareAt: 50 }],
])('shows the preferred %s badge without implying immediate stock', async (label, flags) => {
  await open({ product: { ...ordinary, ...flags } });
  expect(screen.getByText(label)).toBeVisible();
  expect(screen.queryByText('Ready to Ship')).toBeNull();
  expect(button('Quick Add')).toBeEnabled();
});

it('exposes the full colour count, accessible media and default labels before translation data loads', async () => {
  const colors = [...top.colors, { hex: '#ccffff' }, {}, { key: 'white' }];
  await open(
    { product: { ...ordinary, colors, hoverImage: '/images/back.webp', alt: { en: 'Top view' } } },
    false,
  );
  expect(screen.getByRole('img', { name: 'Top view' })).toHaveAttribute('loading', 'eager');
  expect(screen.getByAltText('')).toHaveAttribute(
    'src',
    expect.stringContaining('/images/back.webp'),
  );
  const swatches = screen.getByRole('img', { name: '5 colours' });
  expect(swatches.querySelectorAll('circle')).toHaveLength(colors.length);
  expect(swatches).not.toHaveTextContent('+1');
  expect(screen.getByText('Shababuna')).toBeVisible();
  click('Quick add');
  expect(lines()).toMatchObject([{ sku: 'SHOE-S', deliveryProfile: 'standard', price: 42 }]);
});

const reservable = {
  ...ordinary,
  reservationAvailable: true,
  customizable: true,
  largeEquipment: true,
  madeInUSA: true,
  claimVerified: true,
  claimEvidenceReference: 'verified-source',
  variants: [
    { ...ordinary.variants[0], availabilityState: 'preorder', unitPrice: 55, wholesalePrice: 28 },
  ],
};
it('uses Arabic reservation copy and transfers the exact preorder price and verified terms to the saved line', async () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  await open({ product: reservable });
  expect(screen.getByText('متوفر بالحجز')).toBeVisible();
  expect(screen.getAllByRole('link', { name: 'حذاء' })).toHaveLength(2);
  click('اطلب بالحجز');
  expect(lines()).toMatchObject([
    {
      price: 55,
      wholesalePrice: 28,
      reservationAvailable: true,
      readyToShip: false,
      deliveryProfile: 'custom',
      madeInUSA: true,
      largeEquipment: true,
      customizable: true,
    },
  ]);
});

it('allows reservation size selection without a stock claim or an unsupported origin claim', async () => {
  await open({
    product: {
      ...reservable,
      claimVerified: false,
      variants: [...reservable.variants, { ...reservable.variants[0], size: 'M', sku: 'SHOE-M' }],
    },
  });
  click('Choose reservation');
  fireEvent.click(screen.getByRole('radio', { name: 'M' }));
  click('Order by reservation');
  expect(lines()).toMatchObject([
    { sku: 'SHOE-M', price: 55, readyToShip: false, reservationAvailable: true, madeInUSA: false },
  ]);
});

it('degrades incomplete data to an unavailable card without an order button', async () => {
  await open({ product: null });
  expect(screen.getByText('Unavailable')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Quick Add' })).toBeNull();
});

it('fails closed when either the local shared listing or its upstream offer lacks a sellable identity', () => {
  const offer = mapping(0, 3);
  for (const [local, remote = {}] of [
    [{ comingSoon: true }],
    [{ quoteOnly: true }],
    [{ reservationAvailable: true }, { preorder: true }],
    [{}, { quoteOnly: true, price: 0, available: 0 }],
    [{}, { price: Infinity }],
    [{ variants: undefined }],
    ...[{ active: false }, { color: '' }, { size: '' }].map((change) => [
      { variants: [{ ...top.variants[0], ...change }] },
    ]),
  ]) {
    const [result] = storeProducts([{ ...top, ...local }], [{ ...offer, ...remote }]);
    expect(result).toMatchObject({
      available: false,
      stock: 0,
      inventoryVerified: false,
      readyToShip: false,
      legacyLha: true,
    });
    expect(
      result.variants.every(
        (v) => !v.stock && !v.inventoryPoolStock && v.availabilityState === 'unavailable',
      ),
    ).toBe(true);
  }
  expect(storeProducts([{ ...top, legacyLha: false }], [offer])).toEqual([]);
});

it('rejects contradictory display-only and quote-only stock or payment terms', () => {
  const local = { ...top, legacyLha: false, reservationAvailable: true };
  const offer = { slug: top.slug, sku: 'TOP-S', price: 45, preorder: false, available: 0 };
  for (const kind of [{ displayOnly: true }, { quoteOnly: true, price: 0 }]) {
    for (const conflict of [
      { preorder: true },
      { available: 2 },
      { wholesale: 30 },
      { minimum: 2 },
    ]) {
      expect(() => storeProducts([local], [{ ...offer, ...kind, ...conflict }])).toThrow(
        'invalid_catalog',
      );
    }
  }
  expect(() =>
    storeProducts([local], [{ ...offer, price: 0, quoteOnly: true, displayOnly: true }]),
  ).toThrow('invalid_catalog');
  expect(() =>
    storeProducts(
      [local],
      [
        { ...offer, price: 0, quoteOnly: true },
        { ...offer, sku: 'TOP-M' },
      ],
    ),
  ).toThrow('invalid_catalog');
});

it('only publishes wholesale terms when every active SKU has a valid minimum and an eligible price', () => {
  const local = { ...top, legacyLha: false };
  const offer = {
    slug: top.slug,
    sku: 'TOP-S',
    price: 45,
    preorder: false,
    available: 2,
    wholesale: 31,
    minimum: 5,
  };
  const second = { ...offer, sku: 'TOP-M', price: 49, minimum: 12, wholesale: 29 };
  expect(storeProducts([local], [offer, second])).toMatchObject([
    { wholesaleAvailable: true, wholesaleMin: 12, wholesalePrice: 29, price: 45, stock: 4 },
  ]);
  for (const invalid of [
    { minimum: 1.2 },
    { minimum: 0 },
    { wholesale: 0 },
    { wholesale: 50 },
    { wholesale: null },
  ]) {
    expect(storeProducts([local], [offer, { ...second, ...invalid }])).toMatchObject([
      { wholesaleAvailable: false, wholesaleMin: undefined, wholesalePrice: null },
    ]);
  }
});

it('keeps untracked row quantities out of stock and recovers incomplete local metadata without trusting offsite media', () => {
  const item = {
    ...ordinary,
    name: undefined,
    image: undefined,
    price: 'unlisted',
    compareAt: 'unlisted',
    wholesalePrice: 'unlisted',
    brand: 'Fixture',
    category: 'clothing',
    subcategory: 'tops',
    productType: 'shirt',
    inventorySource: 'local',
  };
  const row = {
    product_id: item.id,
    variant_id: 'fixture',
    sku: 'TOP-S',
    unit_price: 'invalid',
    compare_at_price: 'invalid',
    inventory_tracking: true,
    inventory_quantity: 0,
    updated_at: '2026-01-01',
    variant_data: {
      nameAr: 'قميص',
      descriptionAr: 'قطن',
      imageUrl: '/images/local.webp',
      socialImageUrl: '//untrusted.invalid/share.webp',
    },
  };
  const [result] = mergeCatalogProducts(
    [item],
    [
      row,
      {
        ...row,
        updated_at: null,
        sku: 'TOP-M',
        inventory_tracking: false,
        inventory_quantity: 99,
        variant_data: null,
      },
    ],
  );
  expect(result).toMatchObject({
    name: { en: '', ar: 'قميص' },
    description: { en: '', ar: 'قطن' },
    image: '/images/local.webp',
    stock: 0,
    readyToShip: false,
    price: item.price,
    compareAt: item.compareAt,
    wholesalePrice: item.wholesalePrice,
    inventorySource: item.inventorySource,
    catalogUpdatedAt: '2026-01-01',
    brand: 'Fixture',
    category: 'clothing',
    subcategory: 'tops',
    productType: 'shirt',
  });
  expect(result.socialImage).toBeUndefined();
  const [unpriced] = mergeCatalogProducts(
    [{ ...ordinary, price: undefined }],
    [{ ...row, variant_data: null }],
  );
  expect(unpriced.price).toBeUndefined();
  const [legacy] = mergeCatalogProducts(
    [{ ...top, variants: undefined }],
    [
      { ...row, product_id: top.id, inventory_quantity: 2 },
      { ...row, product_id: top.id, updated_at: null, sku: 'TOP-M', inventory_quantity: 1 },
    ],
  );
  expect(legacy).toMatchObject({
    stock: 1,
    stockByColor: { black: 1 },
    inventoryVerifiedAt: row.updated_at,
  });
});

it('ignores both successful and failed stale responses before the first publish, with empty marketplace enrichment', async () => {
  let idle;
  vi.stubGlobal('requestIdleCallback', (callback) => {
    idle = callback;
    return 8;
  });
  vi.stubGlobal('cancelIdleCallback', vi.fn());
  const pending = [];
  const send = vi.fn((path) =>
    path === '/api/store-catalog'
      ? new Promise((resolve) => pending.push(resolve))
      : Promise.resolve(Response.json({ items: [] })),
  );
  vi.stubGlobal('fetch', send);
  const { result } = renderHook(() => useCatalog(), {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={['/shop']}>
        <CatalogProvider>{children}</CatalogProvider>
      </MemoryRouter>
    ),
  });
  await act(async () => idle());
  expect(send.mock.calls.filter(([url]) => url.startsWith('/api/kobe-'))).toHaveLength(10);
  let earlier, latest;
  act(() => {
    earlier = result.current.refresh();
    latest = result.current.refresh();
  });
  await act(async () => {
    pending[0](Response.json(feed));
    pending[1](new Response('', { status: 503 }));
    await earlier;
  });
  expect(result.current.capabilities.cart).toBe(false);
  expect(result.current.status).toBe('loading');
  expect(result.current.error).toBeNull();
  await act(async () => {
    pending[2](Response.json(feed));
    await latest;
  });
  expect(result.current.status).toBe('ready');
  expect(result.current.products).toMatchObject([{ stock: 2, sharedStock: true }]);
  expect(
    result.current.isLowStock({ inventoryTracking: true, inventoryVerified: true, stock: 1 }),
  ).toBe(false);
  expect(result.current.isLowStock(null)).toBe(false);
});

it('refuses to expose a catalog outside the provider', () => {
  expect(() => renderHook(() => useCatalog())).toThrow(
    'useCatalog must be used inside CatalogProvider',
  );
});

it('refuses a non-positive option price, then accepts another size without a colour selector', async () => {
  const variants = [
    { sku: 'SHOE-S', size: 'S', stock: 2, unitPrice: 0 },
    { sku: 'SHOE-M', size: 'M', stock: 2, inventoryPoolKey: 'season', inventoryPoolStock: 2 },
  ];
  await open({
    product: {
      ...ordinary,
      inventoryTracking: true,
      variants,
      madeInUSA: true,
      claimVerified: true,
    },
  });
  click('Choose options');
  const sheet = within(screen.getByRole('dialog'));
  expect(sheet.queryByRole('radiogroup', { name: 'Colour' })).toBeNull();
  click('Add to bag');
  expect(lines()).toEqual([]);
  fireEvent.keyDown(document, { key: 'ArrowRight' });
  fireEvent.click(sheet.getByRole('radio', { name: 'M' }));
  click('Add to bag');
  expect(lines()).toMatchObject([
    {
      sku: 'SHOE-M',
      price: 42,
      deliveryProfile: 'standard',
      madeInUSA: false,
      inventoryPoolKey: 'season',
      inventoryPoolStock: 2,
    },
  ]);
});

it('adds a single unlabelled accessory option with its shared pool and no fabricated size or colour', async () => {
  const variant = {
    sku: 'ACCESSORY',
    stock: 2,
    inventoryPoolKey: 'accessories',
    inventoryPoolStock: 2,
  };
  await open({
    product: {
      ...ordinary,
      variants: [variant],
      inventoryTracking: true,
      inventoryVerified: true,
      stock: 2,
      lowStockThreshold: 2,
    },
  });
  expect(screen.getByText('Ready to Ship')).toBeVisible();
  click('Quick Add');
  expect(lines()).toMatchObject([
    {
      sku: 'ACCESSORY',
      size: '',
      color: '',
      inventoryPoolKey: 'accessories',
      inventoryPoolStock: 2,
    },
  ]);
});

it('supports colour-only options using their keys when a translated name is unavailable', async () => {
  const colors = [{ key: 'red', name: { ar: 'أحمر' } }, { key: 'blue' }];
  const variants = colors.map(({ key }) => ({
    color: key,
    sku: 'SHOE-' + key,
    inventoryTracking: false,
  }));
  await open({ product: { ...ordinary, colors, variants } });
  click('Choose options');
  const sheet = within(screen.getByRole('dialog'));
  expect(sheet.getByRole('radio', { name: 'red' })).toHaveAttribute('aria-checked', 'true');
  expect(sheet.queryByRole('radiogroup', { name: 'Size' })).toBeNull();
  fireEvent.click(sheet.getByRole('radio', { name: 'blue' }));
  click('Add to bag');
  expect(lines()).toMatchObject([{ sku: 'SHOE-blue', color: 'blue', size: '' }]);
});

it('recovers after the very first request fails, polling only when the tab is visible', async () => {
  vi.useFakeTimers();
  const send = vi.fn(request).mockResolvedValueOnce(new Response('', { status: 503 }));
  vi.stubGlobal('fetch', send);
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  try {
    const { result } = renderHook(() => useCatalog(), {
      wrapper: ({ children }) => (
        <MemoryRouter initialEntries={['/cart']}>
          <CatalogProvider>{children}</CatalogProvider>
        </MemoryRouter>
      ),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.error).toHaveProperty('message', 'catalog_unavailable');
    expect(result.current.capabilities.cart).toBe(false);
    visibility.mockReturnValue('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300000);
    });
    expect(send).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300000);
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(result.current.capabilities.cart).toBe(true);
    expect(result.current.getProduct(top.slug)).toMatchObject({
      stock: 2,
      inventoryVerified: true,
    });
  } finally {
    visibility.mockRestore();
  }
});
