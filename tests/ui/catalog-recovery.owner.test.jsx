import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  CatalogProvider,
  mergeCatalogProducts,
  useCatalog,
  storeProducts,
} from '../../src/context/CatalogContext';
import { products } from '../../src/data/products';
const rate = vi.hoisted(() => ({ usdToLydRate: 9, rateReady: true, acceptPolicy: vi.fn() }));
vi.mock('../../src/context/CommerceContext.tsx', () => ({ useCommerce: () => rate }));
const key = 'nike-kobe-3-protro-halo';
const shoe = products.find((p) => p.slug === key);
const sku = 'GOAT-K03-01-LISTED-COLORWAY-9';
const reserved = { slug: key, sku, price: 135, preorder: true, available: null };
const current = {
  cart: true,
  checkout: true,
  cod: true,
  inbox: true,
  artwork: true,
  internationalQuote: true,
  channelRevision: 1,
  onlinePayment: false,
  onlineMethods: ['online_card'],
  bankTransfer: false,
  bankCurrency: null,
};
const active = {
  ok: true,
  variants: [reserved],
  capabilities: current,
  policy: { rate: 9, version: 1, deliveryLyd: 2000, freeUsd: 7000 },
};
const reply = (data) => new Response(JSON.stringify(data), { status: 200 });
const mount = async () => {
  history.replaceState({}, '', '/cart');
  const send = vi.fn().mockImplementationOnce(() => Promise.resolve(reply(active)));
  vi.stubGlobal('fetch', send);
  const hook = renderHook(useCatalog, {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={['/cart']}>
        <CatalogProvider>{children}</CatalogProvider>
      </MemoryRouter>
    ),
  });
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  expect(send.mock.calls[0][0]).toBe('/api/store-catalog');
  expect(send.mock.calls[0][1].cache).toBe('no-store');
  return { send, ...hook };
};
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState({}, '', '/');
});
describe('Last confirmed feed and checkout controls', () => {
  it('separates reservation from physical stock and rejects inactive payment options', async () => {
    const { result } = await mount();
    const view = result.current;
    expect(view.capabilities).toMatchObject({
      cart: true,
      checkout: true,
      onlineMethods: [],
      bankTransfer: false,
      artwork: true,
      internationalQuote: true,
    });
    const item = view.getProduct(key);
    expect(item).toMatchObject({
      price: 135,
      stock: 0,
      available: true,
      reservationAvailable: true,
      readyToShip: false,
    });
    expect(item.variants.map((v) => v.sku)).toEqual([sku]);
    expect(view.getProductById(shoe.id)).toBe(item);
    expect(view.productsByCategory(item.category)).toContain(item);
    expect(view.productsBySubcategory(item.category, item.subcategory)).toContain(item);
    expect(view.productsByCategory('ready-to-ship')).not.toContain(item);
    expect(view.readyToShipProducts()).not.toContain(item);
    expect(view.lhaStoreProducts()).not.toContain(item);
    expect(view.relatedProducts(item, 2)).not.toContain(item);
    expect(view.isLowStock({ ...item, lowStockThreshold: 2 })).toBe(false);
    for (const list of [view.newArrivals(), view.featuredProducts(), view.bestSellers()])
      expect(list.every((p) => !p.legacyLha)).toBe(true);
  });
  it('an older positive response cannot revive offers after a successful empty publication, even across an outage', async () => {
    const { result, send } = await mount();
    let late, first;
    send
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            late = resolve;
          }),
      )
      .mockResolvedValueOnce(reply({ ...active, variants: [], capabilities: {} }));
    act(() => {
      first = result.current.refresh();
    });
    expect(result.current.status).toBe('refreshing');
    await act(async () => {
      await result.current.refresh();
    });
    await act(async () => {
      late(reply(active));
      await first;
    });
    expect(result.current.getProduct(key)).toBeUndefined();
    expect(result.current.capabilities.cart).toBe(false);
    send.mockResolvedValueOnce(new Response('', { status: 503 }));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.status).toBe('static');
    expect(result.current.getProduct(key)).toBeUndefined();
    expect(result.current.capabilities.checkout).toBe(false);
    send.mockResolvedValueOnce(reply(active));
    act(() => window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(result.current.getProduct(key)).toBeDefined());
    expect(result.current.status).toBe('ready');
  });
  it('a late error cannot discard a newer policy, and receipt methods are filtered to supported configured rails', async () => {
    const { result, send } = await mount();
    let reject, old;
    send
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, _reject) => {
            reject = _reject;
          }),
      )
      .mockResolvedValueOnce(
        reply({
          ...active,
          capabilities: {
            ...current,
            channelRevision: 4,
            bankTransfer: true,
            bankCurrency: 'LYD',
            bankKinds: ['deposit', null],
            onlinePayment: true,
            onlineMethods: ['unknown', 'online_card', 7, 'libyan_bank_card'],
          },
        }),
      );
    act(() => {
      old = result.current.refresh();
    });
    await act(async () => {
      await result.current.refresh();
    });
    await act(async () => {
      reject(new Error('earlier connection lost'));
      await old;
    });
    expect(result.current.status).toBe('ready');
    expect(result.current.error).toBe(null);
    expect(result.current.capabilities).toMatchObject({
      channelRevision: 4,
      bankTransfer: true,
      bankCurrency: 'LYD',
      bankKinds: ['deposit'],
      onlineMethods: ['online_card', 'libyan_bank_card'],
    });
  });
  it('withdraws ready stock on an invalid feed, and keeps checkout closed if cart has been disabled', async () => {
    const { result, send } = await mount();
    send.mockResolvedValueOnce(
      reply({ ...active, variants: [{ ...reserved, preorder: false, available: 2 }] }),
    );
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.getProduct(key)).toMatchObject({ readyToShip: true, stock: 2 });
    expect(
      result.current.isLowStock({ ...result.current.getProduct(key), lowStockThreshold: 2 }),
    ).toBe(true);
    send.mockResolvedValueOnce(reply({ ...active, variants: [reserved, reserved] }));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.getProduct(key)).toMatchObject({
      stock: 0,
      available: false,
      readyToShip: false,
      inventoryVerified: false,
    });
    expect(result.current.capabilities).toMatchObject({
      cart: false,
      checkout: false,
      cod: false,
      inbox: false,
      artwork: false,
    });
    send.mockResolvedValueOnce(
      reply({
        ...active,
        capabilities: {
          ...current,
          cart: false,
          inbox: false,
          bankTransfer: true,
          onlinePayment: true,
        },
      }),
    );
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.capabilities).toMatchObject({
      cart: false,
      checkout: false,
      cod: false,
      inbox: false,
      artwork: false,
      internationalQuote: false,
      bankTransfer: false,
      onlineMethods: [],
    });
  });
  it.each([
    null,
    { ok: false },
    { ok: true, variants: {} },
    { ok: true, variants: [{ ...reserved, preorder: false, available: -1 }] },
  ])('malformed refresh fails closed and preserves browsing %#', async (data) => {
    const { result, send } = await mount();
    send.mockResolvedValueOnce(reply(data));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.status).toBe('static');
    expect(result.current.getProduct(key)).toBeDefined();
    expect(result.current.capabilities).toMatchObject({
      cart: false,
      checkout: false,
      onlineMethods: [],
    });
  });
});
describe('Compatibility of historical catalog data and mapped inventory', () => {
  const shirt = {
    id: 'shirt',
    slug: 'shirt',
    price: 42,
    image: '/local.jpg',
    variants: [{ sku: 's', inventoryPoolKey: 'color:black' }],
    inventorySource: 'owner_confirmed_lha_color_stock',
    inventoryVerified: true,
    inventoryTracking: true,
    legacyLha: true,
    stock: 5,
    stockPerColor: 5,
    reservationAvailable: false,
  };
  const row = {
    product_id: 'shirt',
    variant_id: 'S',
    sku: 's',
    size: 'S',
    color: 'black',
    inventory_tracking: true,
    inventory_quantity: 4,
    unit_price: 1,
    updated_at: '2026-12-20',
    variant_data: { imageUrl: 'https://outside.invalid/x', socialImageUrl: '//outside.invalid/y' },
  };
  const second = {
    ...row,
    variant_id: 'M',
    sku: 'm',
    size: 'M',
    inventory_quantity: 2,
    updated_at: '2026-12-19',
    variant_data: { inventoryPoolKey: 'color:black' },
  };
  it('uses the smallest count in a shared colour pool, not the sum of size rows, and keeps audited media and price', () => {
    const [item] = mergeCatalogProducts(
      [shirt],
      [row, second, { ...row, sku: 'xl', color: 'white', inventory_quantity: 1 }],
    );
    expect(item).toMatchObject({
      stock: 3,
      stockByColor: { black: 2, white: 1 },
      price: 42,
      readyToShip: true,
      inventoryLocation: 'LY',
      availability: 'in-stock',
      inventoryVerifiedAt: row.updated_at,
      image: '/local.jpg',
    });
    expect(item.socialImage).toBeUndefined();
    expect(item.variants.every((v) => v.unitPrice === 42)).toBe(true);
    expect(shirt.stock).toBe(5);
  });
  it('never turns empty, negative or untracked legacy balances into a reservation', () => {
    const [item] = mergeCatalogProducts(
      [shirt],
      [
        { ...row, inventory_quantity: -5 },
        { ...second, inventory_tracking: false },
      ],
    );
    expect(item).toMatchObject({
      stock: 0,
      stockByColor: { black: 0 },
      reservationAvailable: false,
      available: false,
      readyToShip: false,
      availability: 'sold-out',
    });
    expect(mergeCatalogProducts([{ ...shirt, comingSoon: true }], [row])[0]).toMatchObject({
      available: false,
      availability: 'coming-soon',
    });
  });
  it('only overlays valid rows, authoritative snapshots filter absent products and never insert an unknown product', () => {
    expect(mergeCatalogProducts([shirt], [], { authoritative: true })).toEqual([]);
    expect(mergeCatalogProducts([shirt], [])).toEqual([shirt]);
    expect(mergeCatalogProducts([shirt], [null, { ...row, sku: '' }])[0]).toEqual(shirt);
    expect(
      mergeCatalogProducts([shoe, shirt], [row, { ...row, product_id: 'unknown' }], {
        authoritative: true,
      }).map((p) => p.id),
    ).toEqual(['shirt']);
  });
  it('separates supplier reservations from claimed cloud stock, alternate prices and descriptions', () => {
    const data = {
      nameAr: 'حجز',
      descriptionEn: 'Special order',
      brand: 'Nike',
      category: 'Shoes',
      subcategory: 'Sport',
      productType: 'Basketball',
      featured: true,
      customizable: true,
      retailAvailable: true,
      wholesaleAvailable: true,
      wholesaleMin: 6,
      newArrival: true,
      bestSeller: true,
      largeEquipment: false,
      madeInUSA: false,
      quoteOnly: false,
      comingSoon: false,
      inventorySource: 'supplier',
      wholesalePrice: 95,
      deliveryProfile: 'order',
      imageUrl: '/local.webp',
    };
    const base = {
      id: 'special',
      name: { en: 'Original' },
      price: 135,
      reservationAvailable: true,
    };
    const a = {
      ...row,
      product_id: base.id,
      unit_price: 130,
      compare_at_price: 145,
      variant_data: data,
    };
    const b = {
      ...a,
      sku: 'm',
      variant_id: 'M',
      unit_price: 135,
      updated_at: '2026-12-21',
      variant_data: { wholesalePrice: 98 },
    };
    expect(mergeCatalogProducts([base], [a, b])[0]).toMatchObject({
      name: { en: 'Original', ar: 'حجز' },
      description: { en: 'Special order', ar: 'Special order' },
      stock: 0,
      readyToShip: false,
      price: 130,
      priceVaries: true,
      compareAt: 145,
      wholesalePriceVaries: true,
      wholesalePrice: 95,
      availability: 'preorder',
      image: '/local.webp',
      wholesaleMin: 6,
      deliveryProfile: 'order',
      catalogUpdatedAt: b.updated_at,
    });
  });
  it('preserves a sold-out size and wholesale boundaries for an ordinary tracked item', () => {
    const item = { id: 'shirt', price: 25, wholesalePrice: 15, retailAvailable: true };
    const [sold] = mergeCatalogProducts(
      [item],
      [
        {
          ...row,
          unit_price: 'invalid',
          inventory_quantity: 0,
          variant_data: { inventoryPoolKey: 'b', inventoryPoolStock: 0 },
        },
      ],
    );
    expect(sold).toMatchObject({
      price: 25,
      wholesalePrice: 15,
      available: false,
      stock: 0,
      availability: 'sold-out',
    });
    expect(sold.variants[0]).toMatchObject({ inventoryPoolKey: 'b', inventoryPoolStock: 0 });
    expect(
      mergeCatalogProducts(
        [item],
        [
          {
            ...row,
            inventory_tracking: false,
            availability_state: 'unavailable',
            variant_data: null,
          },
        ],
      )[0].available,
    ).toBe(false);
    expect(
      mergeCatalogProducts(
        [item],
        [{ ...row, inventory_tracking: false, availability_state: 'in_stock', variant_data: null }],
      )[0].readyToShip,
    ).toBe(false);
  });
  it('a partial mapping hides unmatched sizes, price overrides, and old per-colour quantities', () => {
    const variant = {
      sku: 's',
      size: 'S',
      color: 'black',
      inventoryPoolKey: 'color:black',
      inventoryPoolStock: 5,
    };
    const base = [
      {
        ...shirt,
        variants: [variant, { ...variant, sku: 'm', size: 'M' }],
        sizes: ['S', 'M'],
        colors: [{ key: 'black' }, { key: 'white' }],
      },
    ];
    const offer = {
      slug: 'shirt',
      sku: 's',
      price: 42,
      available: 1,
      preorder: false,
      size: 'S',
      color: 'black',
      sharedStock: true,
      merchantVariant: 'shirt:s',
    };
    expect(storeProducts(base, [offer])[0]).toMatchObject({
      stock: 1,
      sharedStock: true,
      sizes: ['S'],
      colors: [{ key: 'black' }],
      variants: [{ stock: 1, inventoryPoolKey: undefined, inventoryPoolStock: undefined }],
    });
    for (const change of [
      { merchantVariant: 'other:s' },
      { size: 'M' },
      { color: 'white' },
      { wholesale: 35 },
      { minimum: 3 },
      { quoteOnly: false, displayOnly: true },
    ]) {
      expect(storeProducts(base, [{ ...offer, ...change }])[0]).toMatchObject({
        available: false,
        stock: 0,
        readyToShip: false,
      });
    }
  });
});
