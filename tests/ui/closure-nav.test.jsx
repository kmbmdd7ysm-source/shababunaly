import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes, StaticRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/App';
import MainHeader from '../../src/components/layout/MainHeader';
import { SITE, STORAGE_KEYS } from '../../src/config';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { UserDataProvider } from '../../src/context/UserDataContext';
import DiscoverPage from '../../src/pages/DiscoverPage';
import FaqPage from '../../src/pages/FaqPage';
import FavoritesPage from '../../src/pages/FavoritesPage';
import HomePage from '../../src/pages/HomePage';
import { writeScoped } from '../../src/services/sync/storage';
import { isReadyToShipEligible } from '../../src/utils/productEligibility';

// Provide only the shopper identity, market and catalogue data. Keep the real
// page, product cards, router, language, wishlist and sync implementation.
const shopper = vi.hoisted(() => ({ user: null, products: [] }));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: shopper.user, loading: false }),
}));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ countryCode: 'LY', currency: 'USD', format: (n) => '$' + n }),
}));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({
    products: shopper.products,
    capabilities: { cart: false },
    isLowStock: () => false,
    featuredProducts: () => shopper.products.filter((p) => p.featured && !p.legacyLha),
    newArrivals: () => shopper.products.filter((p) => p.newArrival && !p.legacyLha),
    bestSellers: () => shopper.products.filter((p) => p.bestSeller && !p.legacyLha),
    readyToShipProducts: () => shopper.products.filter((p) => isReadyToShipEligible(p, 'LY')),
  }),
}));

function product(id, flags = {}) {
  return {
    id,
    slug: id,
    sku: 'TEST-' + id,
    name: { en: 'Item ' + id },
    image: '/media/' + id + '.webp',
    mediaStatus: 'approved',
    price: 25,
    status: 'active',
    category: 'footwear',
    ...flags,
  };
}

function Path() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}
const page = (content, path = '/') => (
  <MemoryRouter initialEntries={[path]}>
    <LanguageProvider>{content}</LanguageProvider>
    <Path />
  </MemoryRouter>
);
const link = (name, root = screen) => root.getByRole('link', { name });
const button = (name, root = screen) => root.getByRole('button', { name });
const region = (name) => within(screen.getByRole('region', { name }));
const ids = (root) => root.getAllByRole('article').map((card) => card.dataset.productId);

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  shopper.user = null;
  shopper.products = [];
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Header navigation', () => {
  it('renders solid navigation and default accessible names in a server preview', () => {
    let markup;
    try {
      vi.stubGlobal('document', undefined);
      vi.stubGlobal('window', undefined);
      markup = renderToStaticMarkup(
        <StaticRouter location="/shop">
          <MainHeader />
        </StaticRouter>,
      );
    } finally {
      vi.unstubAllGlobals();
    }
    const dom = document.createElement('div');
    dom.append(document.createRange().createContextualFragment(markup));
    const banner = within(dom).getByRole('banner');
    expect(banner).toHaveAttribute('data-solid', 'yes');
    const nav = within(banner).getByRole('navigation', { name: 'Main navigation' });
    expect(link('Shop', within(nav))).toHaveAttribute('aria-current', 'page');
    expect(button('Search', within(banner))).toBeEnabled();
    const trigger = button('Open menu', within(banner));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    const panel = dom.querySelector('#' + trigger.getAttribute('aria-controls'));
    expect(panel).toHaveAttribute('aria-hidden', 'true');
    expect(panel.querySelector('nav')).toHaveAttribute('aria-label', 'Mobile navigation');
    expect(panel.querySelector('button')).toHaveAttribute('aria-label', 'Close menu');
  });

  it('keeps Shop open between its links and closes it when keyboard focus leaves', async () => {
    const user = userEvent.setup();
    render(page(<MainHeader />));
    await user.tab();
    expect(link(SITE.name)).toHaveFocus();
    await user.tab();
    expect(link('New')).toHaveFocus();
    await user.tab();
    expect(link('Shop')).toHaveFocus();
    await user.tab();
    expect(link('New this week')).toHaveFocus();
    await user.tab();
    expect(link('Trending now')).toHaveFocus();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(link('Shop')).toHaveFocus();
    await user.tab({ shift: true });
    expect(link('New')).toHaveFocus();
    expect(screen.queryByRole('link', { name: 'Trending now' })).toBeNull();
  });

  it('allows the pointer to enter a submenu link before closing on departure', async () => {
    const user = userEvent.setup();
    render(page(<MainHeader />));
    const shop = link('Shop');
    await user.hover(shop);
    const item = link('New this week');
    // Supply the real destination as relatedTarget when crossing between siblings.
    fireEvent.mouseOut(shop, { relatedTarget: item });
    fireEvent.mouseOver(item, { relatedTarget: shop });
    expect(item).toBeVisible();
    expect(item).toHaveAttribute('href', '/discover/new-this-week');
    fireEvent.mouseOut(item, { relatedTarget: document.body });
    expect(item).not.toBeInTheDocument();
  });

  it('follows mobile category and home links, restoring scroll and focus after both', async () => {
    const user = userEvent.setup();
    render(page(<MainHeader />, '/discover'));
    const trigger = button('Open menu');
    const panel = document.getElementById(trigger.getAttribute('aria-controls'));
    for (const [destination, path] of [
      ['Court essentials', '/discover/court-essentials'],
      [SITE.name, '/'],
    ]) {
      await user.click(trigger);
      const menu = within(panel);
      await waitFor(() => expect(link(SITE.name, menu)).toHaveFocus());
      expect(document.body).toHaveClass('scroll-locked');
      await user.keyboard('{ArrowDown}');
      await user.tab();
      expect(button('Close menu', menu)).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await user.click(link(destination, menu));
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(screen.getByTestId('location').textContent).toBe(path);
      expect(panel).toHaveAttribute('aria-hidden', 'true');
      expect(document.body).not.toHaveClass('scroll-locked');
    }
  });

  it('keeps region settings open during tabbing and switches Arabic back to English', async () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    const user = userEvent.setup();
    render(page(<MainHeader />));
    await user.click(button('اللغة والعملة'));
    await user.tab();
    expect(screen.getByRole('combobox')).toHaveFocus();
    await user.click(button(/English/));
    expect(document.documentElement.dir).toBe('ltr');
    expect(localStorage.getItem(STORAGE_KEYS.language)).toBe('en');
    expect(button('Language and currency')).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(button('Language and currency')).toHaveAttribute('aria-expanded', 'false');
  });
});

it('loads the development-only lab route with search indexing disabled', async () => {
  vi.stubGlobal('scrollTo', vi.fn());
  render(page(<App />, '/lab/home'));
  const main = within(screen.getByRole('main'));
  expect(await main.findByRole('heading', { level: 1 })).toHaveTextContent(/BUILT\s*DIFFERENT/);
  expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
    'content',
    'noindex, nofollow',
  );
  expect(document.head.querySelector('link[rel="canonical"]').href).toBe(
    SITE.storefrontOrigin + '/lab/home',
  );
  expect(main.getByRole('table', { name: 'Delivery specification' })).toBeVisible();
});

it('retains the FAQ breadcrumb and working questions without a language provider', async () => {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/faq']}>
      <FaqPage />
    </MemoryRouter>,
  );
  expect(screen.getByText('FAQ')).toHaveAttribute('aria-current', 'page');
  const name = 'Can I buy one piece?';
  const question = button(name);
  expect(question).toHaveAttribute('aria-expanded', 'false');
  await user.click(question);
  expect(screen.getByRole('region', { name })).toHaveTextContent('can be purchased by the piece');
  await user.click(question);
  expect(screen.queryByRole('region', { name })).toBeNull();
});

describe('Signed-in favorites with an unavailable cloud service', () => {
  const account = 'local-test-shopper';
  function session({ online, saved }) {
    const connection = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
    shopper.user = { id: account };
    shopper.products = [product('local'), product('remote')];
    if (saved) writeScoped(STORAGE_KEYS.wishlist, account, [{ id: 'local' }]);
    const api = vi.fn(async () => Response.json({ error: 'store_unavailable' }, { status: 503 }));
    vi.stubGlobal('fetch', api);
    render(
      page(
        <UserDataProvider>
          <FavoritesPage />
        </UserDataProvider>,
        '/favorites',
      ),
    );
    return { api, connection };
  }
  it('shows a loading state while pending and offers a second retry after another service failure', async () => {
    const user = userEvent.setup();
    const { api } = session({ online: true, saved: false });
    expect(screen.getByRole('heading', { name: 'Loading saved items…' })).toBeVisible();
    expect(screen.queryByText('Nothing saved yet')).toBeNull();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('Favorites sync is temporarily unavailable')).toBeVisible();
    const before = api.mock.calls.length;
    await user.click(retry);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(api.mock.calls.length).toBeGreaterThan(before);
    expect(api).toHaveBeenLastCalledWith(
      '/api/customer-state',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(screen.getByText('Nothing saved yet')).toBeVisible();
  });

  it('retains offline items and merges the remote list after a successful retry', async () => {
    const user = userEvent.setup();
    const { api, connection } = session({ online: false, saved: true });
    const notice = await screen.findByText('Favorites are available offline');
    expect(screen.getByText('Item local')).toHaveAttribute('href', '/products/local');
    expect(screen.queryByText('Item remote')).toBeNull();
    const response = Promise.withResolvers();
    connection.mockReturnValue(true);
    api
      .mockImplementationOnce(() => response.promise)
      .mockImplementation(async () => Response.json({ state: { user_id: account, version: 7 } }));
    await user.click(button('Retry'));
    expect(notice).not.toBeInTheDocument();
    expect(screen.getByText('Item local')).toBeVisible();
    expect(screen.queryByText('Loading saved items…')).toBeNull();
    await act(async () => {
      response.resolve(
        Response.json({ state: { user_id: account, version: 6, wishlist: [{ id: 'remote' }] } }),
      );
    });
    expect(await screen.findByText('Item remote')).toHaveAttribute('href', '/products/remote');
    expect(screen.getByText('Item local')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    const write = api.mock.calls.find(([, options]) => options.method === 'POST');
    expect(write[0]).toBe('/api/customer-state');
    expect(write[1].headers['X-Shababuna-Account']).toBe(account);
    const body = JSON.parse(write[1].body);
    expect(body.state.wishlist.map((p) => p.id).sort()).toEqual(['local', 'remote']);
    expect(body.state.baseVersion).toBe(6);
  });
});

function stocked(id, flags = {}) {
  return product(id, {
    inventoryTracking: true,
    inventoryVerified: true,
    readyToShip: true,
    inventoryLocation: 'LY',
    variants: [{ sku: id + '-S', size: 'S', stock: 2, inventoryTracking: true, readyToShip: true }],
    ...flags,
  });
}

describe('Home product selection', () => {
  it('prioritizes editorial picks, removes overlapping best sellers and separates verified inventory', () => {
    shopper.products = [
      product('curated', { featured: true, editorialRank: 0, bestSeller: true }),
      product('fresh', { newArrival: true }),
      product('both', { bestSeller: true, featured: true }),
      product('popular', { bestSeller: true }),
      product('featured', { featured: true }),
      stocked('verified'),
      stocked('pending', { inventoryVerified: false }),
    ];
    render(page(<HomePage />));
    const latest = region('Latest products');
    expect(ids(latest)).toEqual(['curated']);
    expect(link('Shop new', latest)).toHaveAttribute('href', '/discover/new-this-week');
    const picks = region('Performance picks');
    expect(ids(picks).sort()).toEqual(['both', 'featured', 'popular']);
    expect(link('Explore', picks)).toHaveAttribute('href', '/discover/performance-picks');
    const ready = region('Ready now');
    expect(ids(ready)).toEqual(['verified']);
    expect(link('Shop ready', ready)).toHaveAttribute('href', '/shop/ready-to-ship');
    expect(screen.queryByText('Item pending')).toBeNull();
  });

  it('offers twelve new arrivals when there are no editorial selections', () => {
    shopper.products = [
      product('classic', { featured: true }),
      ...Array.from({ length: 15 }, (_, i) => product('new-' + i, { newArrival: true })),
    ];
    render(page(<HomePage />));
    const selected = ids(region('Latest products'));
    expect(selected).toHaveLength(12);
    expect(new Set(selected).size).toBe(12);
    expect(selected.every((id) => /^new-[0-9]+$/.test(id))).toBe(true);
    expect(ids(region('Performance picks'))).toEqual(['classic']);
    expect(screen.queryByRole('region', { name: 'Ready now' })).toBeNull();
  });

  it('uses featured picks without arrivals and leaves discovery links usable for an empty catalog', () => {
    shopper.products = [product('ordinary'), product('classic', { featured: true })];
    const view = render(page(<HomePage />));
    const picks = region('Basketball picks');
    expect(ids(picks)).toEqual(['classic']);
    expect(link('View all', picks)).toHaveAttribute('href', '/shop');
    expect(screen.queryByRole('region', { name: 'Performance picks' })).toBeNull();
    shopper.products = [];
    view.rerender(page(<HomePage />));
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Basketball picks' })).toBeNull();
    expect(link('View all', region('Trending now'))).toHaveAttribute('href', '/discover');
    expect(link('Start customizing')).toHaveAttribute('href', '/customize');
  });
});

function discover(slug) {
  return render(
    page(
      <Routes>
        <Route path="/discover" element={<DiscoverPage />} />
        <Route path="/discover/:slug" element={<DiscoverPage />} />
      </Routes>,
      '/discover/' + slug,
    ),
  );
}

describe('Discovery routes', () => {
  it('continues a large curated collection past the first 36 cards without reshuffling', async () => {
    const user = userEvent.setup();
    shopper.products = Array.from({ length: 50 }, (_, i) => product('shoe-' + i));
    discover('performance-picks');
    const selection = region('Shop the selection');
    const first = ids(selection);
    expect(first).toHaveLength(36);
    await user.click(selection.getByRole('button', { name: 'Load More' }));
    expect(ids(selection).slice(0, first.length)).toEqual(first);
    expect(new Set(ids(selection)).size).toBe(50);
    expect(selection.queryByRole('button', { name: 'Load More' })).toBeNull();
  });
  it('redirects an unknown collection and hides the ready shortcut without verified stock', async () => {
    discover('retired-collection');
    expect(await screen.findByRole('heading', { name: 'Discover' })).toBeVisible();
    expect(screen.getByTestId('location').textContent).toBe('/discover');
    expect(link(/Court essentials/)).toHaveAttribute('href', '/discover/court-essentials');
    expect(screen.queryByRole('link', { name: /Ready now/ })).toBeNull();
  });

  it('shows each qualified product once and excludes pending, foreign and depleted stock', async () => {
    const user = userEvent.setup();
    shopper.products = [
      stocked('shoe'),
      stocked('unverified', { inventoryVerified: false }),
      stocked('foreign', { inventoryLocation: 'US' }),
      stocked('depleted', { variants: [{ sku: 'depleted-S', inventoryTracking: true, stock: 0 }] }),
      stocked('shoe'),
      product('new', { newArrival: true }),
    ];
    discover('');
    await user.click(link(/Ready now/));
    expect(await screen.findByRole('heading', { name: 'Ready now' })).toBeVisible();
    expect(ids(region('Shop the selection'))).toEqual(['shoe']);
    expect(screen.getByText('Item shoe')).toHaveAttribute('href', '/products/shoe');
    expect(screen.getByText('1')).toBeVisible();
  });

  it('never substitutes unverified featured items on a direct visit to an empty ready collection', () => {
    shopper.products = [
      product('featured', { featured: true }),
      product('new', { newArrival: true }),
    ];
    discover('ready-now');
    const selection = region('Shop the selection');
    expect(selection.getByRole('status')).toHaveTextContent('Nothing verified here yet.');
    expect(selection.queryByRole('article')).toBeNull();
    expect(link('Browse shop', selection)).toHaveAttribute('href', '/shop');
  });

  it.each([
    ['court-essentials', ['ball']],
    ['performance-picks', ['shoe', 'tee']],
  ])('uses the category and optional type fields for %s', (slug, expected) => {
    shopper.products = [
      product('unknown', { category: undefined }),
      product('ball', { category: 'basketballs' }),
      product('shoe'),
      product('tee', { category: undefined, productType: 'Performance training' }),
    ];
    discover(slug);
    expect(ids(region('Shop the selection')).sort()).toEqual([...expected].sort());
    expect(screen.queryByText('Item unknown')).toBeNull();
  });
});

it('dismisses the desktop menu on Escape from a nested link', async () => {
  const user = userEvent.setup();
  render(page(<MainHeader />));
  await user.tab();
  await user.tab();
  await user.tab();
  await user.tab();
  expect(link('New this week')).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(link('Shop')).toHaveFocus();
  expect(screen.queryByRole('link', { name: 'New this week' })).toBeNull();
});
