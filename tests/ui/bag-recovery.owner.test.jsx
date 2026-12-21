import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { vi, expect, it, beforeEach, afterEach } from 'vitest';
import { CartProvider, useCart } from '../../src/context/CartContext';
import { storeProducts } from '../../src/context/CatalogContext';
import { products } from '../../src/data/products';
import CartPage from '../../src/pages/CartPage';
import CartDrawer from '../../src/components/layout/CartDrawer';
const c = vi.hoisted(() => ({
  lang: 'en',
  country: 'LY',
  wishlist: { toggle: vi.fn(), has: vi.fn() },
}));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ loading: false, user: null }),
}));
vi.mock('../../src/context/CatalogContext', async (real) => ({
  ...(await real()),
  useCatalog: () => ({
    status: 'ready',
    products: c.products,
    capabilities: c.capabilities,
    readyToShipProducts: () => c.products.filter((p) => p.readyToShip),
    getProduct: (slug) => c.products.find((p) => p.slug === slug),
  }),
}));
vi.mock('../../src/hooks/useWishlist', () => ({ useWishlist: () => c.wishlist }));
vi.mock('../../src/context/LanguageContext', () => ({
  useLanguage: () => ({
    lang: c.lang,
    pick: (x) => x?.[c.lang] || x?.en || x,
    t: {
      common: { size: 'Size', color: 'Color', close: 'Close' },
      cart: {
        title: 'Shopping Bag',
        empty: 'Empty bag',
        emptyHint: 'Choose products',
        startShopping: 'Shop now',
        digital: 'Digital',
        event: 'Event',
        remove: 'Remove line',
        qty: 'Quantity',
        checkout: 'Checkout',
        shippingCalc: 'Shipping estimated at checkout',
        viewBag: 'View bag',
        subtotal: 'Subtotal',
      },
      nav: { cart: 'Cart' },
      a11y: { increase: 'More', decrease: 'Less', cartDialog: 'Basket', closeCart: 'Close basket' },
    },
  }),
}));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({
    format: (v) => 'USD ' + Number(v).toFixed(2),
    countryCode: c.country,
    usdToLydRate: 9,
  }),
}));
vi.mock('../../src/utils/analytics.ts', () => ({ trackEvent: vi.fn() }));
const home = 'shababuna-cart:guest';
const base = products.find((p) => p.slug === 'nike-kobe-3-protro-halo');
const size = (n) => base.variants.find((v) => String(v.size) === String(n));
const offer = (n, o = {}) => ({
  slug: base.slug,
  sku: size(n).sku,
  price: 135,
  preorder: true,
  available: null,
  ...o,
});
const line = (n = 9, patch = {}) => ({
  lineId: 'original-' + n,
  key: 'key-' + n,
  id: base.id,
  slug: base.slug,
  sku: size(n).sku,
  size: String(n),
  color: size(n).color,
  name: base.name,
  image: base.image,
  reservationAvailable: true,
  type: 'product',
  price: 135,
  quantity: 1,
  maxStock: 99,
  ...patch,
});
const saved = () => JSON.parse(localStorage.getItem(home));
const digital = (type) => ({
  key: type,
  id: type,
  name: { en: type + ' item', ar: type + ' عنصر' },
  price: 5,
  quantity: 1,
  type,
  lineId: 'digital-' + type,
});
function UI({ drawer }) {
  const vm = useCart();
  const route = useLocation();
  return (
    <>
      <output data-testid="route">{route.pathname}</output>
      {vm.hydrated && <button onClick={() => vm.openDrawer()}>Display basket</button>}
      {drawer ? <CartDrawer /> : <CartPage />}
    </>
  );
}
async function mount(items, drawer = false) {
  localStorage.setItem(home, JSON.stringify(items));
  const view = render(
    <MemoryRouter initialEntries={['/cart']}>
      <CartProvider>
        <UI drawer={drawer} />
      </CartProvider>
    </MemoryRouter>,
  );
  const launcher = await screen.findByRole('button', { name: 'Display basket' });
  if (drawer) {
    launcher.focus();
    fireEvent.click(launcher);
    await screen.findByRole('dialog');
  }
  return view;
}
beforeEach(() => {
  c.lang = 'en';
  c.country = 'LY';
  c.capabilities = { cart: true, checkout: true, internationalQuote: true };
  c.products = storeProducts([base], [offer(9), offer(10)]);
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});
it('persists quantity and a replacement size with a new line ID, then saves the same item for later', async () => {
  await mount([line()]);
  expect(screen.getByRole('button', { name: 'Less' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  expect(saved()[0].quantity).toBe(2);
  expect(screen.getByText('Change size or color')).toBeVisible();
  fireEvent.click(screen.getByText('Change size or color'));
  const select = screen.getByRole('combobox', { name: 'Size and color' });
  expect(select.options).toHaveLength(2);
  fireEvent.change(select, { target: { value: size(10).sku } });
  fireEvent.click(screen.getByRole('button', { name: 'Update bag' }));
  expect(saved()[0]).toMatchObject({
    quantity: 2,
    price: 135,
    sku: size(10).sku,
    reservationAvailable: true,
  });
  expect(saved()[0].lineId).not.toBe('original-9');
  fireEvent.click(screen.getByRole('button', { name: 'Save for later' }));
  expect(c.wishlist.toggle).toHaveBeenCalledWith(base.id);
  expect(saved()).toEqual([]);
  expect(screen.getByRole('link', { name: 'Shop now' })).toHaveAttribute('href', '/shop');
});
it('prevents substituting a second existing SKU and leaves an existing favorite marked when removed from cart', async () => {
  c.wishlist.has.mockReturnValue(true);
  await mount([line(), line(10)]);
  expect(screen.queryByText('Change size or color')).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: 'Save for later' })[0]);
  expect(c.wishlist.toggle).not.toHaveBeenCalled();
  expect(saved().map((i) => i.sku)).toEqual([size(10).sku]);
  fireEvent.click(screen.getByRole('button', { name: 'Remove line' }));
  expect(saved()).toEqual([]);
});
it('cannot continue after a price change until acceptance, including the domestic shipping threshold', async () => {
  c.lang = 'ar';
  await mount([line(9, { price: 45 })]);
  expect(screen.getByRole('progressbar').value).toBeLessThan(100);
  expect(screen.queryByRole('link', { name: 'Checkout' })).toBeNull();
  expect(saved()[0].price).toBe(45);
  fireEvent.click(screen.getByRole('button', { name: 'قبول التغييرات' }));
  expect(saved()[0].price).toBe(135);
  expect(screen.getByRole('link', { name: 'Checkout' })).toHaveAttribute('href', '/checkout');
  expect(screen.getByRole('progressbar').value).toBe(100);
});
it('does not show a Libyan free-shipping offer on an international quote', async () => {
  c.country = 'US';
  c.capabilities.checkout = false;
  await mount([line()]);
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('link', { name: 'Checkout' })).toHaveAttribute('href', '/checkout');
  expect(screen.getByText(/Estimated 14–18 days/)).toBeVisible();
});
it('honours an out-of-stock withdrawal arriving in a second tab and does not rewrite the cart', async () => {
  await mount([line()]);
  expect(screen.getByRole('link', { name: 'Checkout' })).toBeVisible();
  localStorage.setItem(home, JSON.stringify([line(8)]));
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: home })));
  expect(screen.queryByRole('link', { name: 'Checkout' })).toBeNull();
  expect(screen.getByText(/no longer available/)).toBeVisible();
  expect(saved()[0].size).toBe('8');
});
it('blocks checkout on channel shutdown without erasing items', async () => {
  c.capabilities = { cart: false, checkout: false, internationalQuote: false };
  await mount([line()]);
  expect(screen.queryByRole('link', { name: 'Checkout' })).toBeNull();
  expect(screen.queryByText('Change size or color')).toBeNull();
  expect(saved()).toHaveLength(1);
});
it('presents both fulfillment promises on a mixed ready and reservation basket', async () => {
  const second = products.find(
    (p) => p.reservationAvailable && p.slug !== base.slug && p.available && !p.legacyLha,
  );
  const v = second.variants[0];
  const [stock] = storeProducts(
    [second],
    [{ slug: second.slug, sku: v.sku, price: 90, preorder: false, available: 2 }],
  );
  c.products.push(stock);
  await mount([
    line(),
    line(10, {
      id: second.id,
      sku: v.sku,
      slug: second.slug,
      color: v.color,
      size: v.size,
      price: 90,
      reservationAvailable: false,
    }),
  ]);
  expect(screen.getByText(/Libya delivery in 24–72/)).toBeVisible();
  expect(screen.getByText(/Estimated 14–18 days/)).toBeVisible();
  expect(screen.getByText(/Ready to ship · 24/)).toBeVisible();
});
it('does not apply reservation lead times or physical shipping to a pure event booking', async () => {
  await mount([digital('event')]);
  expect(screen.getByText(/No physical shipping/)).toBeVisible();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
});
it('restores focus when closing the drawer and retains its quantity when reopening', async () => {
  await mount([line()], true);
  const box = screen.getByRole('dialog');
  expect(box).toHaveFocus();
  fireEvent.click(within(box).getByRole('button', { name: 'More' }));
  expect(saved()[0].quantity).toBe(2);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  const reopen = screen.getByRole('button', { name: 'Display basket' });
  expect(reopen).toHaveFocus();
  fireEvent.click(reopen);
  expect(screen.getByText(/Reservation items/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Checkout' }));
  expect(screen.getByTestId('route')).toHaveTextContent('/checkout');
  expect(saved()[0].quantity).toBe(2);
});
it('blocks an unavailable drawer line and returns to browsing after removal', async () => {
  c.country = 'FR';
  await mount([line(8)], true);
  expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
  expect(screen.queryByRole('progressbar')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove line' }));
  expect(saved()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Shop now' }));
  expect(screen.getByTestId('route')).toHaveTextContent('/shop');
});
it('limits a ready quantity to the new balance and leaves the second unit uncharged', async () => {
  c.products = storeProducts([base], [offer(9, { price: 49, preorder: false, available: 1 })]);
  await mount([line(9, { price: 49, quantity: 2, reservationAvailable: false })], true);
  expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Accept changes' }));
  expect(saved()[0].quantity).toBe(1);
  expect(screen.getByRole('button', { name: 'More' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled();
  expect(screen.getByText(/Ready-to-ship delivery in Libya/)).toBeVisible();
});
it.each([
  ['en', ['training'], /Digital delivery/],
  ['ar', ['event'], /تأكيد تسجيل الفعالية/],
  ['en', ['event', 'training'], /Digital training delivery and event registration/],
  ['ar', ['training', 'event'], /توصيل التدريب رقمياً/],
])('explains non-physical delivery in the %s drawer for %s', async (lang, types, msg) => {
  c.lang = lang;
  await mount(types.map(digital), true);
  expect(screen.getByText(msg)).toBeVisible();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
});
