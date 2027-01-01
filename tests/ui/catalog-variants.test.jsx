import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogProvider, useCatalog } from '../../src/context/CatalogContext';
import { LanguageProvider } from '../../src/context/LanguageContext';
import ProductPage from '../../src/pages/ProductPage';
import SizeGuidePage from '../../src/pages/SizeGuidePage';
import MediaLightbox from '../../src/components/media/MediaLightbox';
import QuantitySelector from '../../src/components/common/QuantitySelector';
import ShopPage from '../../src/pages/ShopPage';
import QuickAddSheet from '../../src/components/shop/QuickAddSheet';

// Isolate the approved local assortment and its upstream feeds. CatalogProvider
// still reconciles the two sources, validates offers and applies editorial order.
vi.mock('../../src/data/products', () => ({
  allBrands: ['Court'],
  allSizes: ['40', '42'],
  allProductTypes: ['Footwear'],
  allColors: [{ key: 'red' }, { key: 'blue' }],
  products: [
    {
      id: 'guard',
      slug: 'guard',
      sku: 'COURT-GUARD',
      sourceSku: 'COURT 100',
      name: { en: 'Guard shoe', ar: 'حذاء' },
      brand: 'Court',
      category: 'footwear',
      subcategory: 'in-court',
      image: '/images/guard.webp',
      gallery: ['/images/guard-side.webp'],
      related: ['ball'],
      mediaStatus: 'approved',
      status: 'active',
      inventoryTracking: true,
      lowStockThreshold: 5,
      price: 95,
      sizes: ['40'],
      colors: [
        { key: 'red', name: { en: 'Red' } },
        { key: 'blue', name: { en: 'Blue' } },
      ],
      variants: [
        { sku: 'GUARD-RED-40', size: '40', color: 'red' },
        { sku: 'GUARD-BLUE-40', size: '40', color: 'blue' },
      ],
      sourceMarketplace: 'Local',
    },
  ],
}));
// This fixture is local, and supplied independently of the primary brand list.
vi.mock('../../src/data/spaldingOfficialProducts', () => ({
  spaldingOfficialProducts: [
    {
      id: 'ball',
      slug: 'training-ball',
      sku: 'BALL-OS',
      brand: 'Arena',
      category: 'basketballs',
      subcategory: 'indoor',
      name: { en: 'Practice ball' },
      image: '/images/ball.webp',
      mediaStatus: 'approved',
      status: 'active',
      price: 35,
      sizes: ['OS'],
      variants: [{ sku: 'BALL-OS', size: 'OS' }],
    },
  ],
}));
const boundary = vi.hoisted(() => ({
  commerce: {
    acceptPolicy: vi.fn(),
    usdToLydRate: 9,
    rateReady: true,
    countryCode: 'LY',
    format: (n) => n.toFixed(2) + ' USD',
  },
  addItem: vi.fn(),
}));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => boundary.commerce }));
vi.mock('../../src/context/CartContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useCart: () => ({ addItem: boundary.addItem }),
}));

const productPath = '/products/guard';
function feed(redStock = 0, blueStock = 4) {
  const common = { slug: 'guard', preorder: false, price: 95, wholesale: 75, minimum: 2 };
  return {
    ok: true,
    policy: { version: 1 },
    capabilities: { cart: true, checkout: true },
    variants: [
      { ...common, sku: 'GUARD-RED-40', available: redStock },
      { ...common, sku: 'GUARD-BLUE-40', available: blueStock },
      { slug: 'training-ball', sku: 'BALL-OS', preorder: false, price: 35, available: 2 },
    ],
    site: {
      revision: 1,
      blocks: [
        {
          kind: 'feature',
          path: '/',
          link: '/products/training-ball',
          en: 'Featured ball',
          ar: 'كرة مميزة',
        },
      ],
    },
  };
}
let currentFeed, idleCallbacks, unexpected;
beforeEach(() => {
  currentFeed = feed();
  idleCallbacks = [];
  unexpected = [];
  history.replaceState({}, '', productPath);
  vi.stubGlobal('requestIdleCallback', (fn) => idleCallbacks.push(fn));
  vi.stubGlobal('cancelIdleCallback', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      if (url === '/api/store-catalog') return Response.json(currentFeed);
      if (url === '/api/kobe-stockx-catalog')
        return Response.json({
          items: [
            // An unmatched record without identity metadata must not create a listing.
            { id: 'unmatched', price: 1 },
            // Matching by normalized SKU does not allow price or media replacement.
            { id: 'enrichment', sourceSku: 'court-100', image: '/images/external.webp', price: 1 },
            { id: 'second-source', sourceSku: 'court-100', sourceMarketplace: 'Secondary' },
          ],
        });
      if (/^\/api\/kobe-marketplace-catalog\?series=\d+&source=goat$/.test(url))
        return Response.json({ items: [] });
      unexpected.push(url);
      throw new Error('Unexpected request');
    }),
  );
  window.matchMedia.mockImplementation((media) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState({}, '', '/');
  expect(unexpected).toEqual([]);
});

function InStore({ children }) {
  return (
    <MemoryRouter initialEntries={[productPath]}>
      <CatalogProvider>{children}</CatalogProvider>
    </MemoryRouter>
  );
}
function RouteStatus() {
  const { pathname, search } = useLocation();
  const { status } = useCatalog();
  return (
    <span data-testid="catalog-route">
      {status} {pathname}
      {search}
    </span>
  );
}
async function renderStore(path, { localized = true } = {}) {
  history.replaceState({}, '', path);
  const routes = (
    <>
      <RouteStatus />
      <Routes>
        <Route path="/products/:slug" element={<ProductPage />} />
        <Route path="/shop/:category?/:subcategory?" element={<ShopPage />} />
      </Routes>
    </>
  );
  render(
    <MemoryRouter initialEntries={[path]}>
      <CatalogProvider>
        {localized ? <LanguageProvider>{routes}</LanguageProvider> : routes}
      </CatalogProvider>
    </MemoryRouter>,
  );
  await act(async () => {
    for (const fn of idleCallbacks.splice(0)) fn();
  });
  await waitFor(() => expect(screen.getByTestId('catalog-route')).toHaveTextContent('ready'));
}
const button = (name) => screen.getByRole('button', { name });
const add = () =>
  fireEvent.click(screen.getAllByRole('button', { name: /^Add to (Cart|bag)$/ })[0]);

describe('Published variants in the storefront', () => {
  it('uses editorial order for products, the primary list for brands and only matched marketplace provenance', async () => {
    const { result } = renderHook(useCatalog, { wrapper: InStore });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.products.map((p) => p.id)).toEqual(['ball', 'guard']);
    expect(result.current.allBrands).toEqual(['Court', 'Arena']);
    expect(result.current.getProduct('guard').sourceMarketplaces).toBeUndefined();
    await act(async () => {
      for (const fn of idleCallbacks) fn();
    });
    await waitFor(() =>
      expect(result.current.getProduct('guard').sourceMarketplaces).toEqual(['Local', 'Secondary']),
    );
    expect(result.current.getProductById('unmatched')).toBeUndefined();
    expect(result.current.getProduct('guard')).toMatchObject({
      image: '/images/guard.webp',
      stock: 4,
      price: 95,
      wholesalePrice: 75,
      wholesaleMin: 2,
    });
    expect(result.current.getProduct('training-ball')).not.toHaveProperty('sourceMarketplaces');
    expect(result.current.products).toHaveLength(2);
  });
  it('prevents an out-of-stock color or excessive wholesale quantity from reaching the bag even before translations load', async () => {
    await renderStore(productPath, { localized: false });
    expect(button('40')).toBeDisabled();
    add();
    expect(boundary.addItem).not.toHaveBeenCalled();
    fireEvent.click(button('Blue'));
    expect(button('40')).toBeEnabled();
    fireEvent.click(button(/Wholesale/));
    const quantity = screen.getByRole('spinbutton', { name: 'Quantity' });
    expect(quantity).toHaveValue(2);
    expect(quantity).toHaveAttribute('max', '4');
    fireEvent.change(quantity, { target: { value: '5' } });
    add();
    expect(boundary.addItem).not.toHaveBeenCalled();
    fireEvent.change(quantity, { target: { value: '' } });
    expect(quantity).toHaveValue(2);
    add();
    expect(boundary.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sku: 'GUARD-BLUE-40',
        price: 75,
        quantity: 2,
        minQuantity: 2,
        maxStock: 4,
        purchaseMode: 'wholesale',
      }),
    );
  });
  it('rechecks the selected variant when an online refresh moves stock to the other color', async () => {
    await renderStore(productPath + '?color=blue');
    expect(button('Blue')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Only a few left')).toBeVisible();
    currentFeed = feed(3, 0);
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(button('40')).toBeDisabled());
    expect(screen.queryByText('Only a few left')).toBeNull();
    add();
    expect(screen.getByRole('alert')).toHaveTextContent('Out of Stock');
    expect(boundary.addItem).not.toHaveBeenCalled();
    fireEvent.click(button('Red'));
    expect(screen.queryByRole('alert')).toBeNull();
    add();
    expect(boundary.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sku: 'GUARD-RED-40',
        price: 95,
        maxStock: 3,
        quantity: 1,
      }),
    );
  });
  it('resets the gallery and purchase options when moving to a related item with one photo', async () => {
    await renderStore(productPath + '?color=blue');
    fireEvent.click(button('Next image'));
    expect(screen.getByAltText('Guard shoe 2')).toHaveAttribute('src', '/images/guard-side.webp');
    fireEvent.click(button(/Wholesale/));
    expect(screen.getByRole('spinbutton')).toHaveValue(2);
    fireEvent.click(screen.getByText('Practice ball'));
    await waitFor(() =>
      expect(screen.getByTestId('catalog-route').textContent).toBe('ready /products/training-ball'),
    );
    expect(screen.getByAltText('Practice ball 1')).toHaveAttribute('src', '/images/ball.webp');
    expect(screen.queryByRole('button', { name: 'Next image' })).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    add();
    expect(boundary.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: 'ball',
        sku: 'BALL-OS',
        image: '/images/ball.webp',
        price: 35,
        quantity: 1,
        purchaseMode: 'retail',
      }),
    );
  });
  it('leaves interior navigation keys alone and clears the ready filter when switching departments', async () => {
    await renderStore('/shop/ready-to-ship?ready=1');
    fireEvent.click(button('Filters'));
    const panel = within(screen.getByRole('dialog'));
    const footwear = panel.getByRole('radio', { name: 'Footwear' });
    footwear.focus();
    expect(fireEvent.keyDown(footwear, { key: 'ArrowDown' })).toBe(true);
    expect(fireEvent.keyDown(footwear, { key: 'Tab' })).toBe(true);
    expect(footwear).toHaveFocus();
    fireEvent.click(footwear);
    expect(screen.getByTestId('catalog-route').textContent).toBe('ready /shop/footwear');
    expect(panel.getByRole('checkbox', { name: 'Ready to Ship in Libya' })).not.toBeChecked();
    fireEvent.click(panel.getByRole('button', { name: 'Show 1 products' }));
    expect(screen.getByText('Guard shoe')).toBeVisible();
    expect(screen.queryByText('Practice ball')).toBeNull();
  });
});

describe('Quick add during catalog updates', () => {
  const shirt = {
    id: 'shirt',
    slug: 'training-shirt',
    name: 'Training shirt',
    status: 'active',
    sku: 'SHIRT',
    price: 25,
    image: '/images/shirt.webp',
    mediaStatus: 'approved',
    variants: [
      { sku: 'SHIRT-S', size: 'S', stock: 2 },
      { sku: 'SHIRT-M', size: 'M', stock: 2 },
    ],
  };
  it('mounts the active dialog outside card stacking contexts and removes it on close', () => {
    const close = vi.fn();
    const view = (open) => (
      <article>
        <QuickAddSheet product={shirt} open={open} onClose={close} />
      </article>
    );
    const { rerender } = render(view(true));
    const dialog = screen.getByRole('dialog');
    expect(dialog.closest('article')).toBeNull();
    expect(dialog).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(close).toHaveBeenCalledOnce();
    rerender(view(false));
    expect(dialog).not.toBeInTheDocument();
  });
  it('withdraws the selected SKU when approved media disappears during a catalog refresh', () => {
    const close = vi.fn();
    const sheet = (product) => <QuickAddSheet product={product} open onClose={close} />;
    const { rerender } = render(sheet(shirt));
    fireEvent.click(screen.getByRole('radio', { name: 'M' }));
    expect(button('Add to bag')).toBeEnabled();
    rerender(sheet({ ...shirt, image: undefined }));
    expect(screen.queryByRole('radio')).toBeNull();
    expect(button('Add to bag')).toBeDisabled();
    fireEvent.click(button('Add to bag'));
    expect(boundary.addItem).not.toHaveBeenCalled();

    rerender(sheet({ ...shirt, variants: [shirt.variants[0]] }));
    expect(screen.getByRole('radio', { name: 'S' })).toBeChecked();
    fireEvent.click(button('Add to bag'));
    expect(boundary.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sku: 'SHIRT-S', image: shirt.image, quantity: 1 }),
    );
  });
  it.each([
    ['missing price', { price: undefined }],
    ['zero price', { price: 0 }],
    ['negative price', { price: -1 }],
    ['nonnumeric price', { price: 'pending' }],
    ['infinite price', { price: Infinity }],
    ['quote only', { quoteOnly: true }],
  ])('keeps the document interactive when the sheet is hidden for %s', (_reason, patch) => {
    const close = vi.fn();
    const previous = document.body.appendChild(document.createElement('button'));
    previous.focus();
    try {
      const hidden = <QuickAddSheet product={{ ...shirt, ...patch }} open onClose={close} />;
      const { rerender } = render(hidden);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(previous).toHaveFocus();
      expect(document.body).not.toHaveClass('scroll-locked');
      expect(document.documentElement).not.toHaveClass('scroll-locked');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(close).not.toHaveBeenCalled();

      rerender(<QuickAddSheet product={shirt} open onClose={close} />);
      expect(screen.getByRole('dialog')).toHaveFocus();
      expect(document.body).toHaveClass('scroll-locked');
      expect(document.documentElement).toHaveClass('scroll-locked');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(close).toHaveBeenCalledTimes(1);

      rerender(hidden);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.body).not.toHaveClass('scroll-locked');
      expect(document.documentElement).not.toHaveClass('scroll-locked');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      previous.remove();
    }
  });
  it.each([0, -5, NaN, Infinity, 'pending', true])(
    'disables a selected price of %s until a valid size is chosen',
    (unitPrice) => {
      const product = {
        ...shirt,
        variants: [
          { ...shirt.variants[0], unitPrice },
          { ...shirt.variants[1], unitPrice: 30 },
        ],
      };
      render(<QuickAddSheet product={product} open onClose={vi.fn()} />);
      const submit = button('Add to bag');
      expect(submit).toBeDisabled();
      expect(screen.queryByText(/USD/)).toBeNull();
      fireEvent.click(submit);
      expect(boundary.addItem).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('radio', { name: 'M' }));
      expect(submit).toBeEnabled();
      expect(screen.getByText('30.00 USD')).toBeVisible();
      fireEvent.click(screen.getByRole('radio', { name: 'S' }));
      expect(submit).toBeDisabled();
      fireEvent.click(screen.getByRole('radio', { name: 'M' }));
      fireEvent.click(submit);
      expect(boundary.addItem).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sku: 'SHIRT-M', price: 30 }),
      );
    },
  );
  it('cancels an in-flight confirmation if the listing becomes quote-only, then reopens cleanly', () => {
    vi.useFakeTimers();
    try {
      const close = vi.fn();
      const stocked = <QuickAddSheet product={shirt} open onClose={close} />;
      const { rerender } = render(stocked);
      fireEvent.click(button('Add to bag'));
      expect(boundary.addItem).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sku: 'SHIRT-S', price: 25 }),
      );
      expect(button('Adding…')).toBeDisabled();
      rerender(<QuickAddSheet product={{ ...shirt, quoteOnly: true }} open onClose={close} />);
      expect(document.body).not.toHaveClass('scroll-locked');
      act(() => vi.advanceTimersByTime(1000));
      expect(close).not.toHaveBeenCalled();
      rerender(stocked);
      expect(button('Add to bag')).toBeEnabled();
      expect(screen.getByRole('dialog')).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });
  it('hides choices before pricing arrives and keeps size-only stock separate from colored variants', () => {
    const product = {
      id: 'socks',
      slug: 'practice-socks',
      name: 'Practice socks',
      status: 'active',
      sku: 'SOCKS',
      image: '/images/socks.webp',
      mediaStatus: 'approved',
      variants: [
        { sku: 'PLAIN-S', size: 'S', stock: 6 },
        { sku: 'BLUE-M', color: 'blue', size: 'M', stock: 3 },
      ],
    };
    const close = vi.fn();
    const { rerender } = render(<QuickAddSheet product={product} open onClose={close} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<QuickAddSheet product={{ ...product, price: 15 }} open onClose={close} />);
    expect(screen.getByRole('dialog', { name: 'Practice socks' })).toBeVisible();
    expect(screen.queryByRole('radio', { name: 'S' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'M' })).toBeChecked();
    fireEvent.click(button('Add to bag'));
    expect(boundary.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sku: 'BLUE-M',
        size: 'M',
        color: 'blue',
        price: 15,
        maxStock: 3,
      }),
    );
  });
});

describe('Product information and quantity controls', () => {
  it('keeps the size guide index and measurements usable without translated navigation labels', () => {
    render(
      <MemoryRouter>
        <SizeGuidePage />
      </MemoryRouter>,
    );
    const index = within(screen.getByRole('navigation', { name: 'On this page' }));
    const shirts = index.getByRole('link', { name: 'T-Shirts' });
    expect(shirts).toHaveAttribute('href', '#size-t-shirts');
    const section = document.getElementById(shirts.hash.slice(1));
    expect(within(section).getByRole('columnheader', { name: 'Chest' })).toBeVisible();
    expect(within(section).getByRole('row', { name: 'M 104 72' })).toBeVisible();
    expect(screen.getByText(/Measurements in centimetres/)).toBeVisible();
  });
  it('limits quantity to the default range and honors tighter variant stock', () => {
    const onChange = vi.fn();
    const { rerender } = render(<QuantitySelector value={98} onChange={onChange} />);
    const controls = within(screen.getByRole('group', { name: 'Quantity' })).getAllByRole('button');
    fireEvent.click(controls[1]);
    expect(onChange).toHaveBeenCalledWith(99);
    rerender(<QuantitySelector value={99} onChange={onChange} />);
    expect(controls[1]).toBeDisabled();
    rerender(<QuantitySelector value={3} min={2} max={3} onChange={onChange} />);
    expect(controls[1]).toBeDisabled();
    fireEvent.click(controls[0]);
    expect(onChange).toHaveBeenLastCalledWith(2);
    rerender(<QuantitySelector value={2} min={2} max={3} onChange={onChange} />);
    expect(controls[0]).toBeDisabled();
  });
  it('ignores unrelated lightbox keys and restores zoom on repeated double clicks', () => {
    const onClose = vi.fn();
    const { rerender } = render(<MediaLightbox onClose={onClose} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<MediaLightbox open onClose={onClose} items={['/images/guard.webp']} />);
    const image = screen.getByAltText('');
    const stage = image.parentElement;
    fireEvent.doubleClick(stage);
    expect(image).toHaveClass('lightbox-zoom-200');
    fireEvent.keyDown(stage, { key: 'ArrowUp' });
    expect(image).toHaveClass('lightbox-zoom-200');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.doubleClick(stage);
    expect(image).toHaveClass('lightbox-zoom-100');
    fireEvent.keyDown(stage, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledExactlyOnceWith();
  });
});

it('requires a new selection for a removed cotton color and carries the replacement photo through checkout review', async () => {
  const slug = 'psd-boxer-briefs-cotton';
  const sku = 'SH-PSD-COT-06-XXL';
  currentFeed.variants = [{ slug, sku, preorder: true, available: null, price: 10 }];
  await renderStore('/products/' + slug + '?color=retired');
  expect(screen.getByText('This color is unavailable. Select another color.')).toBeVisible();
  expect(button('Purple')).toHaveAttribute('aria-pressed', 'false');
  expect(button('XXL')).toBeDisabled();
  expect(boundary.addItem).not.toHaveBeenCalled();
  fireEvent.click(button('Purple'));
  expect(button('XXL')).toBeEnabled();
  expect(screen.getByTestId('catalog-route')).toHaveTextContent('?color=purple');
  const image = document.querySelector('.pdx-gallery-main img');
  expect(image).toHaveAttribute('src', '/images/products/psd/cot-06.webp');
  expect(image.alt).toContain('Purple');
  fireEvent.click(button('XXL'));
  fireEvent.click(document.querySelector('.pdx-add'));
  expect(boundary.addItem).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      sku,
      image: image.getAttribute('src'),
      size: 'XXL',
      color: 'purple',
      price: 10,
    }),
  );
});
