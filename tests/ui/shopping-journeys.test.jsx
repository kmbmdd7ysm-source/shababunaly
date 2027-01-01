import { render, screen, act, fireEvent, within, waitFor } from '@testing-library/react';
import { expect, it, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { UserDataProvider } from '../../src/context/UserDataContext';
import { CompareProvider } from '../../src/context/CompareContext';
import { STORAGE_KEYS } from '../../src/config';
import ShopPage from '../../src/pages/ShopPage';
import ProductPage from '../../src/pages/ProductPage';
import ProductCard from '../../src/components/shop/ProductCard';

const api = vi.hoisted(() => ({
  catalog: {},
  user: { loading: false, user: null },
  cart: { items: [], replaceItems: vi.fn(), addItem: vi.fn() },
  commerce: { countryCode: 'LY', format: (n) => '$' + n },
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => api.user }));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => api.catalog }));
vi.mock('../../src/context/CartContext', async (original) => ({
  ...(await original()),
  useCart: () => api.cart,
}));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => api.commerce }));

const blue = {
  key: 'blue',
  name: { en: 'Blue', ar: 'أزرق' },
  hex: '#0000ff',
  image: '/images/products/blue.webp',
};
const red = {
  key: 'red',
  name: { en: 'Red', ar: 'أحمر' },
  hex: '#ff0000',
  image: '/images/products/red.webp',
};
const sku = {
  sku: 'TOP-BLUE-S',
  color: 'blue',
  size: 'S',
  unitPrice: 40,
  stock: 12,
  readyToShip: true,
  inventoryTracking: true,
  wholesalePrice: 25,
  wholesaleMin: 5,
};
const top = {
  id: 'top',
  slug: 'club-top',
  sku: 'CLUB-1',
  name: { en: 'Club top', ar: 'قميص النادي' },
  brand: 'Court',
  category: 'clothing',
  subcategory: 'game-jerseys',
  productType: 'Jersey',
  description: { en: 'Breathable', ar: 'قطن' },
  colors: [blue, red],
  sizes: ['S', 'M', 'L'],
  variants: [
    sku,
    { ...sku, sku: 'TOP-BLUE-M', size: 'M', inventoryPoolKey: 'blue', inventoryPoolStock: 12 },
    { ...sku, sku: 'TOP-RED-M', size: 'M', color: 'red', unitPrice: 50 },
    { ...sku, sku: 'TOP-RED-L', size: 'L', color: 'red', stock: 0 },
  ],
  image: blue.image,
  gallery: ['/images/products/back.webp'],
  status: 'active',
  available: true,
  mediaStatus: 'verified',
  price: 40,
  compareAt: 60,
  wholesaleAvailable: true,
  wholesaleMin: 5,
  wholesalePrice: 25,
  inventoryTracking: true,
  inventoryVerified: true,
  stock: 24,
  inventoryLocation: 'LY',
  readyToShip: true,
  customizable: true,
  newArrival: false,
  featured: true,
  bestSeller: true,
  sizeGuide: 'tops',
  features: { en: ['Quick dry'], ar: ['سريع الجفاف'] },
};
const bag = {
  ...top,
  id: 'bag',
  slug: 'bag',
  name: { en: 'Away bag', ar: 'حقيبة' },
  category: 'accessories',
  subcategory: 'bags',
  productType: 'Bag',
  brand: 'Studio',
  price: 30,
  compareAt: null,
  inventoryLocation: 'CN',
  readyToShip: false,
  customizable: false,
  colors: [blue],
  sizes: ['OS'],
  variants: [{ ...sku, sku: 'BAG-ONE', size: 'OS', unitPrice: 30, readyToShip: false }],
  newArrival: true,
  featured: false,
  bestSeller: false,
  wholesaleAvailable: false,
};
const ball = {
  ...bag,
  id: 'ball',
  slug: 'training-ball',
  name: { en: 'Training ball', ar: 'كرة' },
  category: 'basketballs',
  subcategory: 'training',
  price: 75,
  productType: 'Ball',
  inventoryVerified: false,
  inventoryTracking: false,
  variants: [
    { ...sku, sku: 'BALL-ONE', size: 'OS', unitPrice: 75, stock: 0, inventoryTracking: false },
  ],
  newArrival: false,
};
const quote = {
  ...bag,
  id: 'quote',
  productType: 'Hoop',
  newArrival: false,
  slug: 'hoop',
  category: 'equipment',
  name: { en: 'Hoop', ar: 'سلة' },
  price: null,
  quoteOnly: true,
  variants: [],
  stock: 0,
};
function stock(products = [bag, ball, top], cart = true) {
  api.catalog = {
    products,
    capabilities: { cart },
    isLowStock: (p) => p.stock < 4,
    featuredProducts: () => [],
    getProduct: (slug) => products.find((p) => p.slug === slug),
    relatedProducts: (p) =>
      products.filter((other) => other.category === p.category && other.id !== p.id),
    allSizes: ['S', 'M', 'L', 'OS'],
    allColors: [blue, red],
    allBrands: ['Court', 'Studio'],
    allProductTypes: ['Jersey', 'Bag', 'Ball'],
  };
}
const previousScroll = Element.prototype.scrollIntoView;
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query) => ({
    media: query,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  localStorage.clear();
  sessionStorage.clear();
  stock();
  api.commerce.countryCode = 'LY';
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = previousScroll;
  localStorage.clear();
  sessionStorage.clear();
});
function Location() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="where">{pathname + search + hash}</output>;
}
function view(initial = '/shop', card) {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <LanguageProvider>
        <CompareProvider>
          <UserDataProvider>
            <Location />
            <Routes>
              <Route path="/shop/:category?/:subcategory?" element={<ShopPage />} />
              <Route path="/products/:slug" element={<ProductPage />} />
              <Route path="*" element={card || <div>Exit</div>} />
            </Routes>
          </UserDataProvider>
        </CompareProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
}
const where = () => screen.getByTestId('where').textContent;
const button = (name, root = screen) => root.getByRole('button', { name });
const click = (name, root) => fireEvent.click(button(name, root));
const change = (el, value) => fireEvent.change(el, { target: { value } });
const cards = () => screen.queryAllByRole('article').map((el) => el.dataset.productId);
const showCard = (product, options = {}) =>
  view('/card', <ProductCard product={product} {...options} />);
it('matches Arabic product names submitted through the search link', () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  view('/shop?q=' + encodeURIComponent('قميص'));
  expect(screen.getAllByText('قميص النادي')).toHaveLength(2);
  expect(cards()).toEqual(['top', 'top']);
});
it('does not inflate verified stock when a wholesale buyer types more than the input maximum', () => {
  view('/products/club-top');
  click('M');
  click(/Wholesale/);
  const qty = screen.getByRole('spinbutton');
  change(qty, '50');
  fireEvent.click(screen.getAllByText(/Add to (bag|cart)/i)[0]);
  expect(api.cart.addItem).not.toHaveBeenCalledWith(
    expect.objectContaining({ maxStock: 50, quantity: 50 }),
  );
  expect(api.cart.addItem).not.toHaveBeenCalled();
});

it('preserves matching Arabic descriptions even when an English link recipient opens the query', () => {
  stock([top, { ...bag, description: { en: 'Travel', ar: 'سفر' } }]);
  view('/shop?q=' + encodeURIComponent('سفر'));
  expect(cards()).toEqual(['bag']);
});
it('rejects fractional wholesale units and allows a corrected quantity', () => {
  view('/products/club-top');
  click('S');
  click(/Wholesale/);
  const qty = screen.getByRole('spinbutton');
  change(qty, '5.5');
  add();
  expect(api.cart.addItem).not.toHaveBeenCalled();
  change(qty, '6');
  add();
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({ quantity: 6, maxStock: 12 }),
  );
});
it('does not treat the minimum wholesale quantity as proof of stock', () => {
  stock([{ ...top, variants: [{ ...sku, stock: 2 }] }]);
  view('/products/club-top');
  click('S');
  click(/Wholesale/);
  add();
  expect(api.cart.addItem).not.toHaveBeenCalled();
  click(/Single item/);
  add();
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({ quantity: 1, maxStock: 2, purchaseMode: 'retail' }),
  );
});
const add = () => fireEvent.click(screen.getAllByText(/Add to Cart/i)[0]);
it('updates sort in place without dropping active filters or altering the source feed', () => {
  view('/shop?color=blue');
  const sort = screen.getByRole('combobox');
  const initial = cards();
  expect([...initial].sort()).toEqual(['bag', 'ball', 'top']);
  for (const [value, expected] of [
    ['newest', ['bag', 'ball', 'top']],
    ['name-desc', ['ball', 'top', 'bag']],
    ['price-asc', ['bag', 'top', 'ball']],
    ['price-desc', ['ball', 'top', 'bag']],
    ['name-asc', ['bag', 'top', 'ball']],
    ['featured', initial],
  ]) {
    change(sort, value);
    expect(cards()).toEqual(expected);
    expect(where()).toBe('/shop?color=blue' + (value === 'featured' ? '' : '&sort=' + value));
  }
  expect(api.catalog.products.map((p) => p.id)).toEqual(['bag', 'ball', 'top']);
});
it.each([
  ['size=S&size=M&color=red&brand=Court&type=Jersey', ['top']],
  ['size=OS&brand=Studio&type=Bag', ['bag']],
  ['color=red&brand=Studio', []],
  ['min=35&max=40', ['top']],
  ['instock=1', ['top', 'top', 'bag']],
  ['ready=1', ['top', 'top']],
  ['new=1', ['bag']],
  ['best=1&custom=1', ['top', 'top']],
  ['q=bReAtHaBle&max=invalid', ['top', 'top', 'bag', 'ball', 'quote']],
  ['q=studio&custom=1', []],
])('applies bookmarked storefront filters %s', (params, expected) => {
  stock([bag, ball, top, quote]);
  view('/shop?' + params);
  expect(cards().sort()).toEqual([...expected].sort());
});
it('allows a customer to clear an empty filtered collection and find the request flow', () => {
  view('/shop/footwear/in-court?type=socks');
  expect(cards()).toEqual([]);
  expect(screen.getByRole('link', { name: 'Send a product request' })).toHaveAttribute(
    'href',
    '/special-request',
  );
  click('Shop all');
  expect(where()).toBe('/shop');
  expect(cards()).toHaveLength(4);
});
it('navigates category and subcategory rails and reveals clipped selections without moving the page', () => {
  view();
  click('Clothing');
  expect(where()).toBe('/shop/clothing');
  click('Game Jerseys');
  expect(where()).toBe('/shop/clothing/game-jerseys');
  const selected = button('Game Jerseys');
  expect(selected).toHaveAttribute('aria-current', 'true');
  const rail = selected.parentElement;
  Object.defineProperties(rail, { scrollWidth: { value: 900 }, clientWidth: { value: 300 } });
  rail.getBoundingClientRect = () => ({ left: 0, right: 300, width: 300 });
  rail.scrollBy = vi.fn();
  selected.getBoundingClientRect = () => ({ left: 330, right: 410, width: 80 });
  fireEvent(window, new Event('resize'));
  expect(rail.scrollBy).toHaveBeenCalledWith({ left: 220 });
  selected.getBoundingClientRect = () => ({ left: 80, right: 160, width: 80 });
  fireEvent(window, new Event('resize'));
  expect(rail.scrollBy).toHaveBeenCalledTimes(1);
  const all = screen.getAllByRole('button', { name: /^All/ });
  fireEvent.click(all.at(-1));
  expect(where()).toBe('/shop/clothing');
  fireEvent.click(screen.getAllByRole('button', { name: /^All/ })[0]);
  expect(where()).toBe('/shop');
});
it('shows only physically verified inventory on an international ready-to-ship deep link', () => {
  api.commerce.countryCode = 'TN';
  view('/shop/ready-to-ship');
  expect(screen.getByText(/inventory is held in Libya/i)).toBeVisible();
  expect(cards()).toEqual(['top', 'top']);
  click(/Filters/);
  expect(screen.queryByLabelText('Ready to Ship in Libya')).toBeNull();
  expect(screen.queryByRole('radio', { name: 'Ready to Ship' })).toBeNull();
});
it('keeps unavailable items out of ready inventory and restores the shop from an empty lane', () => {
  stock([bag, ball, { ...top, inventoryVerified: false }]);
  view('/shop/ready-to-ship');
  expect(screen.getByText(/No verified ready-to-ship stock/)).toBeVisible();
  click('Shop all');
  expect(cards()).toHaveLength(4);
});
const openDrawer = () => {
  click(/Filters/);
  return within(screen.getByRole('dialog'));
};
const radio = (root, name) => fireEvent.click(root.getByRole('radio', { name }));
it('preserves a query across department changes while dropping obsolete local delivery filters', () => {
  view('/shop?ready=1&sort=newest');
  const d = openDrawer();
  radio(d, 'Clothing');
  expect(where()).toBe('/shop/clothing?sort=newest');
  radio(d, 'Game Jerseys');
  expect(where()).toBe('/shop/clothing/game-jerseys?sort=newest');
  const products = within(d.getByRole('group', { name: 'Product category' }));
  radio(products, 'All');
  expect(where()).toBe('/shop/clothing?sort=newest');
  radio(d, 'Ready to Ship');
  expect(where()).toBe('/shop/ready-to-ship?sort=newest');
  radio(d, 'All');
  expect(where()).toBe('/shop?sort=newest');
  click('Clear all filters', d);
  expect(where()).toBe('/shop');
  click('Show 4 products', d);
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('builds and removes URL-backed size, colour, brand, type, price, delivery and highlight filters', () => {
  view();
  const d = openDrawer();
  const toggle = (name) => fireEvent.click(d.getByLabelText(name));
  click('M', d);
  click('S', d);
  click('M', d);
  click('Blue', d);
  toggle('Court');
  toggle('Jersey');
  change(d.getByLabelText('Min'), '40');
  change(d.getByLabelText('Max'), '40');
  toggle('Ready to Ship in Libya');
  toggle('In stock only');
  toggle('Best sellers');
  toggle('Customizable');
  expect(new URLSearchParams(where().split('?')[1]).getAll('size')).toEqual(['S']);
  expect(cards()).toEqual(['top']);
  expect(d.getByText('Show 1 products')).toBeVisible();
  toggle('New arrivals');
  expect(cards()).toEqual([]);
  toggle('New arrivals');
  change(d.getByLabelText('Min'), '');
  change(d.getByLabelText('Max'), '');
  click('S', d);
  click('Blue', d);
  toggle('Jersey');
  toggle('Court');
  for (const label of ['Ready to Ship in Libya', 'In stock only', 'Best sellers', 'Customizable'])
    toggle(label);
  expect(where()).toBe('/shop');
  click('Show 4 products', d);
  expect(button('Filters')).toHaveFocus();
});
it('traps keyboard focus inside filters and restores it on Escape, scrim and close-button dismissal', async () => {
  view();
  const trigger = button('Filters');
  const d = openDrawer();
  const [scrim, close] = d.getAllByRole('button', { name: 'Close' });
  const last = button('Show 4 products', d);
  await waitFor(() => expect(close).toHaveFocus());
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
  expect(last).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Tab' });
  expect(close).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(trigger).toHaveFocus();
  expect(scrim).not.toBeInTheDocument();
  for (const index of [0, 1]) {
    const sheet = openDrawer();
    fireEvent.click(sheet.getAllByRole('button', { name: 'Close' })[index]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
  }
});
it('allows a wishlist toggle without leaving the grid and supports a single-variant quick add', () => {
  vi.useFakeTimers();
  showCard(bag, { displayColor: 'blue' });
  expect(screen.getByText('Away bag')).toHaveAttribute('href', '/products/bag?color=blue');
  click('Add to wishlist');
  expect(button(/Remove from wishlist/i)).toHaveAttribute('aria-pressed', 'true');
  click(/Remove from wishlist/i);
  click('Quick Add');
  expect(button('Quick Add')).toBeDisabled();
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({
      sku: 'BAG-ONE',
      price: 30,
      quantity: 1,
      maxStock: 12,
      deliveryProfile: 'standard',
      href: '/products/bag?color=blue',
    }),
  );
  act(() => vi.advanceTimersByTime(150));
  expect(screen.getByText('Added')).toBeVisible();
  act(() => vi.advanceTimersByTime(950));
  expect(button('Quick Add')).toBeEnabled();
});
it('keeps a quote-only product out of the bag even when shopping is disabled', () => {
  stock([quote], false);
  showCard(quote);
  expect(screen.getByText('Price on request')).toBeVisible();
  click('Request price');
  expect(where()).toBe('/teams-wholesale?product=hoop#team-quote');
  expect(api.cart.addItem).not.toHaveBeenCalled();
});
it.each([
  [{ displayOnly: true }, true, 'Stock pending'],
  [{ comingSoon: true }, true, 'Coming soon'],
  [{ displayOnly: true }, false, 'Preview'],
  [{ stock: 0, variants: [{ ...sku, stock: 0 }] }, true, /unavailable/i],
])('suppresses buying controls for an unavailable item %#', (patch, enabled, label) => {
  stock([], enabled);
  showCard({ ...top, ...patch });
  expect(screen.getByText(label)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Choose options|Quick Add/i })).toBeNull();
});
const reservation = {
  ...top,
  reservationAvailable: true,
  readyToShip: false,
  inventoryVerified: false,
  inventoryTracking: false,
  stock: 0,
  variants: top.variants.slice(0, 3).map((v) => ({
    ...v,
    stock: 0,
    inventoryTracking: false,
    availabilityState: 'preorder',
    readyToShip: false,
  })),
};
it('updates the quick-add size list on colour changes and sends the matching SKU and price', () => {
  vi.useFakeTimers();
  showCard(top);
  click('Choose options');
  const sheet = within(screen.getByRole('dialog'));
  expect(sheet.queryByRole('radio', { name: 'L' })).toBeNull();
  radio(sheet, 'M');
  radio(sheet, 'Red');
  expect(sheet.getByRole('radio', { name: 'M' })).toHaveAttribute('aria-checked', 'true');
  expect(sheet.queryByRole('radio', { name: 'S' })).toBeNull();
  click('Add to bag', sheet);
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({
      sku: 'TOP-RED-M',
      price: 50,
      image: red.image,
      color: 'red',
      size: 'M',
      deliveryProfile: 'ready',
      reservationAvailable: false,
    }),
  );
  act(() => vi.advanceTimersByTime(250));
  expect(sheet.getByText('Added')).toBeVisible();
  act(() => vi.advanceTimersByTime(850));
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('reopens the reservation picker after dismissal and preserves preorder semantics at zero stock', () => {
  showCard(reservation);
  click('Choose reservation');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  click('Choose reservation');
  const sheet = within(screen.getByRole('dialog'));
  radio(sheet, 'Red');
  expect(sheet.getByRole('radio', { name: 'M' })).toHaveAttribute('aria-checked', 'true');
  click('Order by reservation', sheet);
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({
      sku: 'TOP-RED-M',
      maxStock: 99,
      reservationAvailable: true,
      deliveryProfile: 'custom',
    }),
  );
});

it('reads a colour deep link, focuses the first available size and preserves unrelated search parameters', () => {
  view('/products/club-top?color=red&via=shop');
  expect(button('Red')).toHaveAttribute('aria-pressed', 'true');
  expect(button('S')).toBeDisabled();
  expect(button('L')).toBeDisabled();
  add();
  expect(button('M')).toHaveFocus();
  expect(api.cart.addItem).not.toHaveBeenCalled();
  click('Blue');
  expect(where()).toBe('/products/club-top?color=blue&via=shop');
  click('M');
  expect(screen.getByRole('link', { name: 'Customize' })).toHaveAttribute(
    'href',
    '/customize?product=club-top',
  );
  add();
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({
      sku: 'TOP-BLUE-M',
      inventoryPoolKey: 'blue',
      inventoryPoolStock: 12,
      deliveryProfile: 'ready',
      image: blue.image,
      price: 40,
      purchaseMode: 'retail',
    }),
  );
});
it('rejects a size left selected after switching to a colour that does not offer it', () => {
  view('/products/club-top?color=bogus');
  expect(button('Blue')).toHaveAttribute('aria-pressed', 'true');
  click('S');
  click('Red');
  add();
  expect(api.cart.addItem).not.toHaveBeenCalled();
  click('M');
  add();
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({ sku: 'TOP-RED-M', price: 50, color: 'red', image: red.image }),
  );
});
it('computes wholesale price and minimum, clamps small input, and suppresses repeated submits', () => {
  vi.useFakeTimers();
  view('/products/club-top');
  click('S');
  click(/Wholesale/);
  const qty = screen.getByRole('spinbutton');
  expect(qty).toHaveValue(5);
  change(qty, '2');
  expect(qty).toHaveValue(5);
  change(qty, '8');
  expect(screen.getByText('Wholesale price applies from 5 units.')).toBeVisible();
  const controls = screen.getAllByRole('button', { name: 'Add to Cart' });
  fireEvent.click(controls[1]);
  fireEvent.click(controls[0]);
  expect(api.cart.addItem).toHaveBeenCalledTimes(1);
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({
      sku: 'TOP-BLUE-S',
      quantity: 8,
      minQuantity: 5,
      price: 25,
      retailPrice: 40,
      purchaseMode: 'wholesale',
      deliveryProfile: 'custom',
    }),
  );
  act(() => vi.advanceTimersByTime(300));
  expect(controls[0]).toBeEnabled();
  click(/Single item/);
  expect(screen.queryByRole('spinbutton')).toBeNull();
});
it('retains a reservation instead of reporting a ready local shipment', () => {
  stock([reservation]);
  view('/products/club-top');
  expect(screen.getByText(/confirm your size and delivery date/i)).toBeVisible();
  click('S');
  fireEvent.click(screen.getAllByText('Order by reservation')[0]);
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({
      quantity: 1,
      sku: 'TOP-BLUE-S',
      inventoryTracking: false,
      maxStock: 99,
      deliveryProfile: 'custom',
      reservationAvailable: true,
    }),
  );
});
it('selects a one-size item automatically and shows international delivery guidance', () => {
  api.commerce.countryCode = 'EG';
  view('/products/bag');
  expect(screen.getByText(/Request a shipping quote at checkout/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'OS' })).toBeNull();
  add();
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({ size: 'OS', sku: 'BAG-ONE', deliveryProfile: 'standard' }),
  );
});
it('opens the correct size chart and retains the selected colour and size after dismissing it', () => {
  view('/products/club-top');
  click('Red');
  click('M');
  click('Size Guide');
  const guide = within(screen.getByRole('dialog'));
  expect(guide.getByRole('heading', { level: 2, name: 'Tops' })).toBeVisible();
  expect(guide.getByText('Chest')).toBeVisible();
  expect(guide.getByText('102').closest('tr')).toHaveTextContent('M');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(button('Red')).toHaveAttribute('aria-pressed', 'true');
  expect(button('M')).toHaveAttribute('aria-pressed', 'true');
});
it('syncs favorites from the card to product detail and back and keeps comparisons independent', () => {
  view();
  const card = within(screen.getByText('Blue').closest('article'));
  click('Add to wishlist', card);
  fireEvent.click(card.getByText('Club top'));
  expect(button('Save product')).toHaveAttribute('aria-pressed', 'true');
  click('Add to comparison');
  expect(screen.getByRole('link', { name: /Compare \(1\)/ })).toHaveAttribute('href', '/compare');
  click('Save product');
  expect(button('Save product')).toHaveAttribute('aria-pressed', 'false');
  click('Remove from comparison');
  expect(screen.queryByRole('link', { name: /Compare \(1\)/ })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Shop' }));
  expect(
    within(screen.getByText('Blue').closest('article')).getByRole('button', {
      name: 'Add to wishlist',
    }),
  ).toBeVisible();
});
it.each([
  [{ status: 'coming_soon' }, 'Coming soon'],
  [{ available: false }, 'Currently unavailable'],
  [
    { available: false, inventoryRuntimeStatus: 'cloud_required' },
    /cannot verify stock right now/i,
  ],
])('keeps non-orderable detail pages out of checkout %#', (patch, message) => {
  stock([{ ...top, ...patch }]);
  view('/products/club-top');
  expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: 'Add to Cart' })).toBeNull();
  expect(screen.queryByRole('spinbutton')).toBeNull();
});
it('uses the team quote entry point on detail pages with no direct sale price', () => {
  stock([quote]);
  view('/products/hoop');
  expect(screen.getByRole('link', { name: 'Request price' })).toHaveAttribute(
    'href',
    '/teams-wholesale?product=hoop#team-quote',
  );
  expect(screen.queryByText('Add to Cart')).toBeNull();
});
it('provides shop and search exits for an unknown product', () => {
  view('/products/missing');
  const paths = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
  expect(paths).toEqual(expect.arrayContaining(['/', '/shop', '/search']));
  expect(api.cart.addItem).not.toHaveBeenCalled();
});
it('wraps gallery navigation, carries the active index into the lightbox, and restores focus and selection', () => {
  view('/products/club-top');
  click('Previous image');
  expect(screen.getByText('3 / 3')).toBeVisible();
  click('Next image');
  click('Show image 2');
  const trigger = button('Open product gallery');
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog');
  const d = within(dialog);
  const img = dialog.querySelector('img');
  expect(img).toHaveAttribute('src', red.image);
  vi.spyOn(HTMLButtonElement.prototype, 'getClientRects').mockReturnValue([{}]);
  const first = button('Close', d);
  const last = button('Zoom in', d);
  first.focus();
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(first).toHaveFocus();
  fireEvent.keyDown(document, { key: 'ArrowRight' });
  expect(img).toHaveAttribute('src', '/images/products/back.webp');
  fireEvent.keyDown(document, { key: 'ArrowLeft' });
  expect(img).toHaveAttribute('src', red.image);
  click('Next', d);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText('3 / 3')).toBeVisible();
  expect(trigger).toHaveFocus();
});
it('prevents swipe navigation while zoomed, resets on navigation and ignores tiny swipes', () => {
  view('/products/club-top');
  click('Open product gallery');
  const modal = screen.getByRole('dialog');
  const d = within(modal);
  const img = modal.querySelector('img');
  const swipe = (from, to) => {
    fireEvent.touchStart(img, { changedTouches: [{ clientX: from }] });
    fireEvent.touchEnd(img, { changedTouches: [{ clientX: to }] });
  };
  fireEvent.doubleClick(img);
  expect(img).toHaveClass('lightbox-zoom-200');
  swipe(100, 20);
  expect(img).toHaveAttribute('src', blue.image);
  fireEvent.keyDown(img, { key: 'Enter' });
  expect(img).toHaveClass('lightbox-zoom-100');
  swipe(100, 90);
  expect(img).toHaveAttribute('src', blue.image);
  swipe(100, 30);
  expect(img).toHaveAttribute('src', red.image);
  swipe(10, 80);
  expect(img).toHaveAttribute('src', blue.image);
  fireEvent.wheel(img, { deltaY: -1 });
  expect(img).toHaveClass('lightbox-zoom-125');
  fireEvent.wheel(img, { deltaY: 1 });
  expect(img).toHaveClass('lightbox-zoom-100');
  click('Zoom out', d);
  expect(img).toHaveClass('lightbox-zoom-100');
  click('Zoom in', d);
  expect(img).toHaveClass('lightbox-zoom-125');
  click('Previous', d);
  expect(img).toHaveClass('lightbox-zoom-100');
  click('Close', d);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not imply filters removed items when the category itself is empty', () => {
  const first = view('/shop/footwear/in-court');
  expect(screen.getByText('No products found.')).toBeVisible();
  expect(screen.queryByText('Try clearing some filters.')).toBeNull();
  first.unmount();
  view('/shop/ready-to-ship?size=nonexistent');
  expect(screen.getByText('No products match your filters.')).toBeVisible();
  expect(screen.getByText('Try clearing some filters.')).toBeVisible();
});
it('finds individual SKUs in the shop and localizes published type labels', () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  stock([
    { ...bag, variants: undefined },
    { ...ball, productType: 'indoor' },
  ]);
  api.catalog.allProductTypes.push('indoor');
  view('/shop?q=ball-one');
  expect(cards()).toEqual(['ball']);
  click(/الفلاتر|فلاتر|تصفية/);
  expect(screen.getByRole('checkbox', { name: 'داخل الصالات' })).toBeVisible();
});
it('waits for the first release before treating a dynamic product link as removed', () => {
  api.catalog.status = 'static';
  view('/products/new');
  expect(document.querySelector('.loading-screen')).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Shop' })).toBeNull();
});

it('expands a stable shop grid with no duplicate cards or blocks of future releases', () => {
  const products = Array.from({ length: 80 }, (_, i) => ({
    ...top,
    id: 'shirt-' + i,
    slug: 'shirt-' + i,
    name: { en: 'Shirt ' + i },
    image: '/images/products/shirt-' + i + '.webp',
    colors: [blue],
    comingSoon: i >= 70,
  }));
  stock(products);
  view('/shop');
  const first = cards();
  expect(first).toHaveLength(36);
  const previews = (ids) =>
    ids.flatMap((id, i) => (products.find((p) => p.id === id).comingSoon ? [i] : []));
  expect(previews(first).length).toBeGreaterThan(0);
  click('Load More');
  const expanded = cards();
  expect(expanded.slice(0, first.length)).toEqual(first);
  // The eight remaining cards belong with the second batch, without a third click.
  expect(expanded).toHaveLength(80);
  expect(new Set(expanded).size).toBe(80);
  const positions = previews(expanded);
  expect(positions).toHaveLength(10);
  expect(positions[0]).toBeGreaterThanOrEqual(6);
  expect(positions.every((pos, i) => !i || pos - positions[i - 1] >= 7)).toBe(true);
  expect(where()).toBe('/shop');
  expect(screen.queryByRole('button', { name: 'Load More' })).toBeNull();
});

it('shows both bag colourways with their own photos, prices and links without a style menu', () => {
  const navy = {
    ...bag,
    name: { en: 'Away bag — Navy' },
    id: 'navy',
    image: '/navy.jpg',
    slug: 'navy-one',
    price: 73,
  };
  const olive = {
    ...bag,
    name: { en: 'Away bag — Olive' },
    id: 'olive',
    image: '/olive.jpg',
    slug: 'olive-one',
    price: 52,
  };
  stock([navy, olive]);
  view('/shop');
  expect(screen.queryByRole('combobox', { name: /Choose style/ })).toBeNull();
  expect(cards().sort()).toEqual(['navy', 'olive']);
  for (const item of [navy, olive]) {
    const card = screen.getByText(item.name.en).closest('article');
    expect(card.querySelector('.s2-product-card__name')).toHaveAttribute(
      'href',
      '/products/' + item.slug,
    );
    expect(card.querySelector('.price-now')).toHaveTextContent(String(item.price));
    expect(card.querySelector('img').getAttribute('src').split('?')[0]).toBe(item.image);
  }
});

it('orders the photographed colour and never uses an unavailable size to price the card', () => {
  stock([top]);
  view('/shop');
  const redCard = within(screen.getByText('Red').closest('article'));
  expect(redCard.getByText('Club top')).toHaveAttribute('href', '/products/club-top?color=red');
  expect(redCard.getByText('$50')).toBeVisible();
  click(/Quick add/i, redCard);
  expect(api.cart.addItem).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 'top',
      href: '/products/club-top?color=red',
      sku: 'TOP-RED-M',
      price: 50,
      image: red.image,
      color: 'red',
      size: 'M',
    }),
  );
});

it('does not match a red photo against a size only sold in blue', () => {
  stock([top]);
  view('/shop?color=red&size=S');
  expect(cards()).toEqual([]);
});
