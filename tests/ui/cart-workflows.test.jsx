import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CartProvider, cartKey, useCart } from '../../src/context/CartContext';
import CartPage from '../../src/pages/CartPage';
import CartDrawer from '../../src/components/layout/CartDrawer';
import { reviewCart } from '../../src/utils/cartReview';
import { snapshotCart } from '../../src/services/checkoutRecovery';

let auth, catalog, commerce, lang, wishlist;
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => catalog }));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => commerce }));
vi.mock('../../src/context/LanguageContext', () => ({
  useLanguage: () => ({
    t: {
      cart: {
        title: 'Bag',
        empty: 'Empty bag',
        checkout: 'Checkout',
        remove: 'Remove',
        startShopping: 'Shop',
        viewBag: 'View bag',
        event: 'Registration',
        digital: 'Digital training',
      },
      a11y: {
        increase: 'Add one',
        decrease: 'Subtract one',
        cartDialog: 'Cart panel',
        closeCart: 'Close panel',
      },
    },
    pick: (value) => (typeof value === 'string' ? value : value?.[lang] || value?.en || ''),
    lang,
  }),
}));
vi.mock('../../src/hooks/useWishlist', () => ({ useWishlist: () => wishlist }));
vi.mock('../../src/utils/analytics', () => ({ trackEvent: vi.fn() }));

const guestKey = 'shababuna-cart:guest';
const signedKey = 'shababuna-cart:user:account';
const number = 'SHB-20261220-0000001';
const item = {
  type: 'product',
  id: 'socks',
  key: 'socks-small',
  sku: 'SOCKS-S',
  maxStock: 4,
  quantity: 1,
  price: 10,
  size: 'S',
  color: 'green',
};
const training = {
  type: 'training',
  key: 'training',
  id: 'lesson',
  name: 'Online lesson',
  price: 15,
  quantity: 1,
};
const event = { type: 'event', key: 'event', id: 'event', name: 'Match', price: 30, quantity: 1 };
function product() {
  return {
    id: item.id,
    slug: 'team-socks',
    name: { en: 'Socks', ar: 'جوارب' },
    status: 'active',
    sku: 'SOCKS',
    image: '/test-socks.webp',
    mediaStatus: 'verified',
    price: 10,
    wholesaleAvailable: true,
    wholesalePrice: 8,
    minimumOrder: 2,
    reservationAvailable: true,
    colors: [
      { key: 'green', name: { en: 'Green' } },
      { key: 'red', name: { en: 'Red' } },
    ],
    variants: [
      {
        sku: 'SOCKS-S',
        size: 'S',
        color: 'green',
        readyToShip: true,
        inventoryTracking: true,
        stock: 4,
        unitPrice: 10,
        wholesalePrice: 8,
      },
      {
        sku: 'SOCKS-M',
        size: 'M',
        color: 'red',
        availabilityState: 'preorder',
        inventoryTracking: false,
        unitPrice: 12,
        wholesalePrice: 9,
      },
      { sku: 'SOCKS-L', color: 'red', stock: 0, unitPrice: 10 },
      { sku: 'SOCKS-XL', quoteOnly: true, stock: 20, unitPrice: 10 },
    ],
  };
}
function wrap({ children }) {
  return (
    <MemoryRouter initialEntries={['/cart']}>
      <CartProvider>
        {children}
        <CartPage />
        <CartDrawer />
      </CartProvider>
    </MemoryRouter>
  );
}
async function mount() {
  const root = renderHook(() => ({ cart: useCart(), route: useLocation().pathname }), {
    wrapper: wrap,
  });
  await waitFor(() => expect(root.result.current.cart.hydrated).toBe(true));
  return root;
}
function write(key, lines) {
  localStorage.setItem(key, JSON.stringify(lines));
}
function stored(key = guestKey) {
  return JSON.parse(localStorage.getItem(key));
}
function notify(key, newValue = null) {
  act(() => window.dispatchEvent(new StorageEvent('storage', { key, newValue })));
}
const page = () => within(document.querySelector('.cc-cart-page'));
const drawer = () => within(screen.getByRole('dialog', { name: 'Cart panel' }));
beforeEach(() => {
  auth = { loading: false, user: null };
  lang = 'en';
  commerce = { countryCode: 'LY', format: (value) => '$' + value.toFixed(2), usdToLydRate: 9 };
  wishlist = { has: vi.fn(() => false), toggle: vi.fn() };
  catalog = {
    products: [product()],
    status: 'ready',
    capabilities: { cart: true, checkout: true },
    readyToShipProducts: () =>
      catalog.products.filter((p) => p.variants?.some((v) => v.readyToShip)),
    getProduct: (slug) => catalog.products.find((p) => p.slug === slug),
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

it('clamps pooled variants and wholesale minima, preserves the original line on merge, and allows removal', async () => {
  catalog.status = 'static';
  const { result } = await mount();
  const pool = {
    ...item,
    inventoryPoolKey: 'shared',
    inventoryPoolStock: 4,
    quantity: 1,
    minQuantity: 2,
  };
  act(() => result.current.cart.addItem(pool, { openDrawer: false }));
  const first = result.current.cart.items[0];
  expect(first).toMatchObject({ quantity: 2 });
  expect(first).not.toHaveProperty('productRevision');
  expect(result.current.cart.drawerOpen).toBe(false);
  act(() => result.current.cart.addItem({ ...pool, key: 'medium', minQuantity: 1 }));
  act(() => result.current.cart.addItem({ ...pool, quantity: 20 }));
  expect(result.current.cart.items[0]).toMatchObject({ quantity: 3, lineId: first.lineId });
  expect(result.current.cart.count).toBe(4);
  expect(stored().map((line) => line.quantity)).toEqual([3, 1]);
  act(() => result.current.cart.addItem({ ...pool, key: 'third' }));
  expect(result.current.cart.items).toHaveLength(2);
  act(() => result.current.cart.updateQuantity(pool.key, 1));
  expect(result.current.cart.count).toBe(3);
  act(() => result.current.cart.removeItem('medium'));
  act(() => result.current.cart.updateQuantity(pool.key, 100));
  expect(stored()[0].quantity).toBe(4);
  act(() => result.current.cart.clearCart());
  expect(stored()).toEqual([]);
  expect(result.current.cart.subtotal).toBe(0);
  expect(drawer().getByText('Empty bag')).toBeVisible();
});

it('accepts a lower live wholesale quantity and new price only after review', async () => {
  const line = {
    ...item,
    purchaseMode: 'wholesale',
    price: 9,
    quantity: 20,
    maxStock: 20,
    lineId: 'unchanged',
  };
  write(guestKey, [line, training]);
  const { result } = await mount();
  expect(result.current.cart.items[0]).toMatchObject({
    unavailable: true,
    maxStock: 4,
    minQuantity: 2,
    quantity: 20,
    price: 9,
    offer: { quantity: 4, price: 8 },
  });
  expect(page().queryByRole('link', { name: 'Checkout' })).toBeNull();
  expect(stored()[0]).toEqual(line);
  fireEvent.click(page().getByText('Accept changes'));
  expect(result.current.cart.items[0]).toMatchObject({
    unavailable: false,
    quantity: 4,
    price: 8,
    offer: null,
    lineId: 'unchanged',
  });
  expect(result.current.cart.items[0]).not.toHaveProperty('productRevision');
  expect(result.current.cart.subtotal).toBe(47);
  expect(page().getByRole('link', { name: 'Checkout' })).toHaveAttribute('href', '/checkout');
  expect(page().getByRole('button', { name: 'Add one' })).toBeDisabled();
  fireEvent.click(page().getByRole('button', { name: 'Subtract one' }));
  expect(stored()[0].quantity).toBe(3);
  fireEvent.click(page().getByRole('button', { name: 'Subtract one' }));
  expect(page().getByRole('button', { name: 'Subtract one' })).toBeDisabled();
  expect(stored()[0].quantity).toBe(2);
  expect(stored()[1]).toMatchObject({ quantity: 1 });
  fireEvent.click(page().getAllByRole('button', { name: 'Remove' })[0]);
  expect(stored().map((i) => i.id)).toEqual([training.id]);
});

it('uses live wholesale limits and forbids an invalid or understocked replacement', () => {
  const wholesale = { ...item, purchaseMode: 'wholesale', price: 8, quantity: 2 };
  const base = product(),
    variant = base.variants[0];
  const review = (line, changes = {}, variantChanges = {}) =>
    reviewCart([line], [{ ...base, variants: [{ ...variant, ...variantChanges }], ...changes }])[0];
  expect(review(wholesale, {}, { wholesaleMin: 3 })).toMatchObject({
    unavailable: true,
    offer: { quantity: 3 },
  });
  expect(review(wholesale, {}, { wholesaleMin: 5 })).toMatchObject({
    unavailable: true,
    offer: null,
  });
  expect(
    review(wholesale, { wholesaleMin: 3, wholesalePrice: 7 }, { wholesalePrice: undefined }),
  ).toMatchObject({ offer: { quantity: 3, price: 7 } });
  for (const invalid of [
    review(wholesale, { quoteOnly: true }),
    review(wholesale, { wholesaleAvailable: false }),
    review(wholesale, { variants: null }),
    review(wholesale, {}, { wholesalePrice: 0 }),
    review(item, {}, { active: false }),
    review(item, {}, { unitPrice: NaN }),
    review(item, {}, { stock: 0 }),
    review(item, {}, { unitPrice: 0 }),
  ])
    expect(invalid).toMatchObject({ unavailable: true, offer: null });
  expect(
    review(
      item,
      { wholesalePrice: null },
      { unitPrice: null, wholesalePrice: null, readyToShip: false },
    ),
  ).toMatchObject({ unavailable: false, deliveryProfile: 'standard', wholesalePrice: null });
});

it('changes a variant, preserves the revised line against old receipts, and saves it for later', async () => {
  write(guestKey, [{ ...item, lineId: 'original' }]);
  const { result } = await mount();
  const snapshot = snapshotCart(result.current.cart.items, 'guest', crypto.randomUUID());
  expect(page().getByText('Ready to ship · 24–72h')).toBeVisible();
  expect(page().getByText('Green')).toBeVisible();
  fireEvent.click(page().getByText('Change size or color'));
  const select = page().getByLabelText('Size and color');
  expect(Array.from(select.options, (o) => o.value)).toEqual(['', 'SOCKS-M']);
  expect(page().getByText('Update bag')).toBeDisabled();
  fireEvent.change(select, { target: { value: 'SOCKS-M' } });
  fireEvent.click(page().getByText('Update bag'));
  expect(stored()[0]).toMatchObject({
    sku: 'SOCKS-M',
    price: 12,
    size: 'M',
    reservationAvailable: true,
  });
  expect(stored()[0].lineId).not.toBe('original');
  expect(page().getByText('Reservation · 14–18 days')).toBeVisible();
  act(() => result.current.cart.settleCheckout(snapshot, number));
  expect(stored()[0].sku).toBe('SOCKS-M');
  fireEvent.click(page().getByText('Save for later'));
  expect(wishlist.toggle).toHaveBeenCalledWith(item.id);
  expect(stored()).toEqual([]);
  expect(page().getByText('Empty bag')).toBeVisible();
});

it('keeps cross-tab additions and never removes the same units twice or in another account', async () => {
  write(guestKey, [{ ...item, lineId: 'original' }]);
  write(signedKey, [{ ...training, lineId: 'signed' }]);
  const { result, rerender } = await mount();
  const snapshot = snapshotCart(result.current.cart.items, 'guest', crypto.randomUUID());
  write(guestKey, [{ ...item, lineId: 'original', quantity: 4 }, training]);
  notify(
    '__bc__:shababuna-cart-channel',
    JSON.stringify({
      messageId: 'other',
      originTabId: 'peer',
      type: 'cart',
      scope: 'user:account',
    }),
  );
  expect(result.current.cart.count).toBe(1);
  notify(
    '__bc__:shababuna-cart-channel',
    JSON.stringify({ messageId: 'new', type: 'cart', scope: 'guest' }),
  );
  expect(result.current.cart.count).toBe(1);
  notify(
    '__bc__:shababuna-cart-channel',
    JSON.stringify({ messageId: 'new', originTabId: 'peer', type: 'cart', scope: 'guest' }),
  );
  expect(result.current.cart.count).toBe(5);
  act(() => result.current.cart.settleCheckout(snapshot, number));
  expect(stored()[0].quantity).toBe(3);
  act(() => result.current.cart.settleCheckout(snapshot, number));
  expect(stored()[0].quantity).toBe(3);
  auth.user = { id: 'account' };
  rerender();
  await waitFor(() => expect(result.current.cart.hydrated).toBe(true));
  expect(result.current.cart.items.map((i) => i.id)).toEqual([training.id]);
  act(() => result.current.cart.settleCheckout(snapshot, number));
  expect(stored(signedKey)).toEqual([{ ...training, lineId: 'signed' }]);
  expect(stored()[0].quantity).toBe(3);
  act(() => result.current.cart.replaceItems([item, { ...training, lineId: 'kept' }]));
  expect(stored(signedKey)[0].lineId).toBeTruthy();
  expect(stored(signedKey)[1].lineId).toBe('kept');
});

it('preserves the current cart if storage is corrupt or unavailable during confirmation', async () => {
  write(guestKey, [{ ...item, lineId: 'original' }]);
  const { result } = await mount();
  const pending = snapshotCart(result.current.cart.items, 'guest', crypto.randomUUID());
  write(guestKey, { invalid: true });
  notify(guestKey);
  act(() => result.current.cart.settleCheckout(pending, number));
  expect(result.current.cart.count).toBe(1);
  write(guestKey, [{ ...item, lineId: 'original' }]);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw Error('storage disabled');
  });
  act(() => result.current.cart.settleCheckout(pending, number));
  expect(result.current.cart.count).toBe(1);
  expect(stored()[0].lineId).toBe('original');
});

it('respects empty and closed states and supports closing the cart panel with keyboard or pointer', async () => {
  catalog.products = [];
  catalog.capabilities = { cart: false, checkout: false, internationalQuote: false };
  const { result } = await mount();
  expect(within(document.querySelector('.cc-actions')).queryByText('Ready to Ship')).toBeNull();
  const open = () => act(() => result.current.cart.openDrawer());
  const overlay = () => document.querySelector('.drawer-overlay');
  open();
  expect(drawer().queryByText('Ready to Ship')).toBeNull();
  fireEvent.keyDown(overlay(), { key: 'a' });
  expect(result.current.cart.drawerOpen).toBe(true);
  fireEvent.keyDown(overlay(), { key: 'Enter' });
  expect(result.current.cart.drawerOpen).toBe(false);
  open();
  fireEvent.keyDown(overlay(), { key: 'Escape' });
  expect(result.current.cart.drawerOpen).toBe(false);
  open();
  fireEvent.click(overlay());
  expect(result.current.cart.drawerOpen).toBe(false);
  open();
  fireEvent.click(drawer().getByText('Shop'));
  expect(result.current.route).toBe('/shop');
  act(() => result.current.cart.addItem(training));
  expect(drawer().getByText('Checkout')).toBeDisabled();
  expect(page().getByText(/Checkout is currently closed/)).toBeVisible();
  fireEvent.click(drawer().getByLabelText('Close panel'));
  expect(result.current.cart.drawerOpen).toBe(false);
});

it('uses the real quantity controls and navigates to checkout without leaking Libya shipping rules abroad', async () => {
  commerce.countryCode = 'IT';
  const { result } = await mount();
  act(() => result.current.cart.addItem(item));
  expect(drawer().queryByRole('progressbar')).toBeNull();
  expect(page().queryByRole('progressbar')).toBeNull();
  expect(drawer().getByText('Ready to ship · 24–72h')).toBeVisible();
  fireEvent.click(drawer().getByRole('button', { name: 'Add one' }));
  expect(stored()[0].quantity).toBe(2);
  fireEvent.click(drawer().getByRole('button', { name: 'Subtract one' }));
  expect(stored()[0].quantity).toBe(1);
  fireEvent.click(drawer().getByText('Checkout'));
  expect(result.current.route).toBe('/checkout');
  expect(result.current.cart.drawerOpen).toBe(false);
});

it.each([
  ['en', [event], 'Event registration confirmation', 'No physical shipping'],
  ['en', [training], 'Digital delivery', 'Digital delivery'],
  ['en', [training, event], 'Digital training delivery', 'Digital delivery'],
  ['ar', [event], 'تأكيد تسجيل الفعالية', 'لا يوجد شحن مادي'],
  ['ar', [training], 'توصيل رقمي', 'توصيل رقمي'],
  ['ar', [training, event], 'توصيل التدريب رقمياً', 'توصيل رقمي'],
])(
  'renders non-physical line summaries in %s for %j',
  async (language, lines, summary, shipping) => {
    lang = language;
    const { result } = await mount();
    act(() => {
      for (const line of lines) result.current.cart.addItem(line);
      result.current.cart.addItem(lines[0]);
    });
    expect(result.current.cart.count).toBe(lines.length);
    expect(result.current.cart.digitalOnly).toBe(true);
    expect(drawer().getByText(new RegExp(summary))).toBeVisible();
    expect(page().getByText(new RegExp(shipping))).toBeVisible();
    expect(drawer().queryByRole('progressbar')).toBeNull();
    fireEvent.click(drawer().getAllByText('Remove')[0]);
    expect(result.current.cart.count).toBe(lines.length - 1);
  },
);

it('exposes a safe empty cart outside a mounted store without writing an order or bag', () => {
  const { result } = renderHook(() => useCart());
  const cart = result.current;
  cart.addItem(item);
  cart.acceptOffer(item);
  cart.updateQuantity(item.key, 2);
  cart.removeItem(item.key);
  cart.replaceItems([item]);
  cart.settleCheckout(snapshotCart([item], 'guest', crypto.randomUUID()), number);
  cart.openDrawer();
  cart.closeDrawer();
  cart.clearCart();
  expect(cart.items).toEqual([]);
  expect(cart.hydrated).toBe(false);
  expect(cart.drawerOpen).toBe(false);
  expect(localStorage.length).toBe(0);
  expect(cartKey('training', training.id)).toBe('training:lesson:');
});

it.each([[true], [false]])(
  'ignores a superseded legacy cart migration when the replacement is valid (%s)',
  async (valid) => {
    write(guestKey, [item]);
    const get = Storage.prototype.getItem;
    let first = true;
    const replacement = valid ? [{ ...training, lineId: 'newer' }] : { invalid: true };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (key) {
      const raw = get.call(this, key);
      if (first && key === guestKey) {
        first = false;
        write(guestKey, replacement);
      }
      return raw;
    });
    const { result } = await mount();
    expect(result.current.cart.items).toEqual(valid ? replacement : []);
    expect(stored()).toEqual(replacement);
  },
);

it('defers hydration until the account resolves and never overwrites a malformed saved record', async () => {
  auth.loading = true;
  write(guestKey, [item]);
  write(signedKey, 'invalid');
  const { result, rerender } = renderHook(() => useCart(), { wrapper: wrap });
  expect(result.current.hydrated).toBe(false);
  auth = { loading: false, user: { id: 'account' } };
  rerender();
  await waitFor(() => expect(result.current.hydrated).toBe(true));
  expect(result.current.items).toEqual([]);
  expect(stored(signedKey)).toBe('invalid');
  expect(stored()).toEqual([item]);
});

it('uses fallback variant labels and refuses an unreviewable line when stock is withdrawn', async () => {
  commerce.countryCode = '';
  catalog.products[0].colors = undefined;
  catalog.products[0].variants[0].stock = 0;
  write(guestKey, [{ ...item, price: 0, quantity: 0, lineId: 'unavailable' }]);
  const { result } = await mount();
  expect(page().getByText('green')).toBeVisible();
  expect(page().getByText(/no longer available/)).toBeVisible();
  expect(page().queryByRole('link', { name: 'Checkout' })).toBeNull();
  act(() => result.current.cart.openDrawer());
  expect(drawer().getByText(/green/)).toBeVisible();
  expect(drawer().getByText('Checkout')).toBeDisabled();
  act(() => result.current.cart.acceptOffer(result.current.cart.items[0]));
  expect(stored()[0].quantity).toBe(0);
  expect(result.current.cart.subtotal).toBe(0);
});

it('does not republish unchanged or failed local writes to other tabs', async () => {
  write(guestKey, [{ ...item, lineId: 'original' }]);
  const { result } = await mount();
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw Error('quota');
  });
  act(() => result.current.cart.replaceItems(stored()));
  expect(set).not.toHaveBeenCalled();
  act(() => result.current.cart.addItem(item, { openDrawer: false }));
  expect(set).toHaveBeenCalledOnce();
  expect(set.mock.calls[0][0]).toBe(guestKey);
  expect(result.current.cart.count).toBe(2);
  expect(stored()[0].quantity).toBe(1);
});

it('requires fresh consent after a same-price republication and blocks removed variants', async () => {
  const published = { ...product(), id: 'cv-SOCKS', revision: 1 };
  catalog.products = [published];
  const { result, rerender } = await mount();
  act(() => result.current.cart.addItem({ ...item, id: published.id }, { openDrawer: false }));
  expect(stored()[0].productRevision).toBe(1);
  expect(result.current.cart.items[0].unavailable).toBe(false);
  catalog.products = [{ ...published, revision: 2 }];
  rerender();
  expect(result.current.cart.items[0]).toMatchObject({
    unavailable: true,
    offer: { price: 10, productRevision: 2 },
  });
  act(() => result.current.cart.addItem({ ...item, id: published.id }, { openDrawer: false }));
  expect(stored()[0]).toMatchObject({ productRevision: 1, quantity: 1 });
  fireEvent.click(page().getByText('Accept changes'));
  expect(stored()[0].productRevision).toBe(2);
  expect(result.current.cart.items[0].unavailable).toBe(false);
  catalog.products = [{ ...published, revision: 3, variants: published.variants.slice(1) }];
  rerender();
  expect(result.current.cart.items[0]).toMatchObject({ unavailable: true, offer: null });
  expect(page().queryByRole('link', { name: 'Checkout' })).toBeNull();
});
