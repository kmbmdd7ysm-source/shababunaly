import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/config';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { CompareProvider } from '../../src/context/CompareContext';
import { writeScoped } from '../../src/services/sync/storage';
import ProductPage from '../../src/pages/ProductPage';
import ProductPlinth from '../../src/components/shop/ProductPlinth';
import MediaLightbox from '../../src/components/media/MediaLightbox';
import PremiumPlaceholderStage from '../../src/components/product/PremiumPlaceholderStage';
import Accordion from '../../src/components/common/Accordion';
import Icon from '../../src/components/icons/Icon';
import ProductCard from '../../src/components/shop/ProductCard';
import SortSelect from '../../src/components/shop/SortSelect';
import Filters from '../../src/components/shop/Filters';
import BagOptions from '../../src/components/shop/BagOptions';
import SmartImage from '../../src/components/common/SmartImage';
import EditorialMedia from '../../src/components/common/EditorialMedia';
import SizeGuideTable from '../../src/components/product/SizeGuideTable';
import ProductMediaViewer from '../../src/components/product/ProductMediaViewer';
import StaticMediaEngine from '../../src/components/product/engines/StaticMediaEngine';
import MultiAngleEngine from '../../src/components/product/engines/MultiAngleEngine';
import VideoGalleryEngine from '../../src/components/product/engines/VideoGalleryEngine';
import ShopPage from '../../src/pages/ShopPage';
import SearchPage from '../../src/pages/SearchPage';
import { reviewCart } from '../../src/utils/cartReview';
import {
  enforceInventoryPools,
  getInventoryPoolUsage,
  getMaxInventoryPoolQuantity,
} from '../../src/utils/inventoryPools';
import {
  getSearchFacets,
  getSearchSuggestions,
  localizedValues,
  searchSite,
  suggestionCandidates,
} from '../../src/utils/search';
import { applySiteRatePricing, getSiteRateStorePrice } from '../../src/utils/siteRatePricing';
import {
  products,
  isLowStock,
  normalizeCatalogProduct,
  relatedProducts,
} from '../../src/data/products';
import HelpPage from '../../src/pages/HelpPage';
import LegalPage from '../../src/pages/LegalPage';
import ReleasesPage from '../../src/pages/ReleasesPage';
import ShoeFinderPage from '../../src/pages/ShoeFinderPage';
import ComparePage from '../../src/pages/ComparePage';
import PerformanceProfile from '../../src/components/product/PerformanceProfile';
import { errorText, mapError } from '../../src/utils/errors';
import {
  getPerformanceProfile,
  hasVerifiedPerformanceData,
  isBasketballPerformanceShoe,
  rankBasketballShoes,
} from '../../src/utils/productIntelligence';
import {
  getCompareAction,
  getPurchasableVariants,
  productRequiresOptionChoice,
} from '../../src/utils/productOptions';
import { getRelatedProducts } from '../../src/utils/relatedProducts';
import { isReadyToShipEligible } from '../../src/utils/productEligibility';
import { availabilityLabel, resolveAvailabilityState } from '../../src/domain/availability';

// Limit doubles to browser and context boundaries. Use real routing, localization,
// comparison state, pricing decisions, release parsing and product rendering.
const store = vi.hoisted(() => ({
  auth: {},
  catalog: {},
  cart: { addItem: vi.fn(), replaceItems: vi.fn(), removeItem: vi.fn() },
  userData: {},
  countryCode: 'LY',
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => store.auth }));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => store.catalog }));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({
    countryCode: store.countryCode,
    format: (amount) => amount.toFixed(2) + ' USD',
  }),
}));
vi.mock('../../src/context/UserDataContext', () => ({ useUserData: () => store.userData }));
vi.mock('../../src/context/CartContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useCart: () => store.cart,
}));

beforeEach(() => {
  localStorage.clear();
  store.auth = { user: null, loading: false };
  store.cart.items = [];
  store.catalog = {
    products: [],
    relatedProducts: (product) => getRelatedProducts(product, store.catalog.products),
    getProduct: (slug) => store.catalog.products.find((p) => p.slug === slug),
    featuredProducts: () => store.catalog.products.filter((p) => p.featured),
    newArrivals: () => store.catalog.products.filter((p) => p.newArrival),
    capabilities: { cart: true },
    isLowStock: () => false,
  };
  store.userData = { wishlist: [], hasWishlist: () => false, toggleWishlist: vi.fn() };
  store.countryCode = 'LY';
  // Exercise only jsdom storage, with no channel outside the test.
  vi.stubGlobal('BroadcastChannel', undefined);
  window.matchMedia.mockImplementation((media) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function Location() {
  const { pathname, search, hash } = useLocation();
  return (
    <span data-testid="route">
      {pathname}
      {search}
      {hash}
    </span>
  );
}
function page(children, { lang = 'en', path = '/' } = {}) {
  localStorage.setItem(STORAGE_KEYS.language, lang);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LanguageProvider>
        <CompareProvider>{children}</CompareProvider>
        <Location />
      </LanguageProvider>
    </MemoryRouter>,
  );
}
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const change = (input, value) => fireEvent.change(input, { target: { value } });

function shoe(id, overrides = {}) {
  return {
    id,
    slug: id,
    sku: 'S-' + id,
    name: { en: id, ar: 'حذاء ' + id },
    price: 90,
    category: 'footwear',
    subcategory: 'in-court',
    brand: 'Court',
    status: 'active',
    image: '/images/products/' + id + '.webp',
    mediaStatus: 'approved',
    variants: [{ sku: id + '-40', size: '40', color: 'red', stock: 4 }],
    ...overrides,
  };
}

describe('Account error copy', () => {
  it.each([
    ['INVALID CREDENTIALS', 'auth_invalid', 'Email or password is incorrect.'],
    [
      'User already exists',
      'email_exists',
      'An account with this email already exists. Sign in instead.',
    ],
    [
      'Signups not allowed',
      'signup_disabled',
      'Account creation is temporarily unavailable. Please try again later.',
    ],
    [
      'Error saving new user',
      'signup_database',
      'We could not create the account right now. Please try again shortly.',
    ],
    [
      'Email address not authorized',
      'email_delivery',
      'Your account was created, but the verification email could not be sent. Please resend it in a moment.',
    ],
    [
      'Missing publishable key',
      'cloud_config',
      'Account service is temporarily unavailable. Please try again shortly.',
    ],
    [
      'Network request failed',
      'auth_network',
      'The account service could not be reached. Check your connection and try again.',
    ],
    ['weak_password', 'weak_password', 'Choose a stronger password with at least 8 characters.'],
    ['too many requests', 'rate_limit', 'Too many attempts. Wait a minute, then try again.'],
    ['email not confirmed', 'auth_unverified', 'Please verify your email before continuing.'],
    [
      'invalid otp',
      'auth_callback',
      'This verification link is invalid or expired. Request a new verification email.',
    ],
    ['invalid session', 'session_expired', 'Your session expired. Please sign in again.'],
  ])('maps %s to safe localized feedback', (input, code, expected) => {
    expect(mapError(new Error(input))).toMatchObject({
      code,
      message: { en: expected, ar: expect.stringMatching(/[ا-ي]/) },
    });
    expect(errorText(input)).toBe(expected);
    expect(errorText(input, 'fr')).toBe(expected);
  });
  it('falls back safely for missing messages and keeps known account errors when offline', () => {
    expect(errorText({ message: null })).toBe('Something went wrong. Please try again.');
    expect(errorText(undefined, 'ar')).toBe('حدث خطأ ما. حاول مرة أخرى.');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(mapError(null).code).toBe('offline');
    expect(errorText('Invalid login', 'ar')).toBe('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
    expect(mapError('token has expired').code).toBe('auth_callback');
  });
});

describe('Shoe evidence and rankings', () => {
  const tested = shoe('Tested', {
    performanceProfile: {
      positions: [' PG ', '', 'SG'],
      courtTypes: ['indoor'],
      playStyles: ['transition'],
      traction: { value: 11, verified: true, source: 'Lab report' },
      cushioning: { value: -1, verified: true },
      stability: { value: 5, verified: false },
      support: 9,
      durability: { value: 'unknown', verified: true },
      wideFoot: true,
      weightGrams: '320',
      provenance: 'Test record',
    },
  });
  const unknown = shoe('Incomplete', { playStyles: ['transition'], price: 60 });
  const other = shoe('Different', {
    positions: ['C'],
    courtTypes: ['outdoor'],
    wideFoot: false,
    price: 70,
    newArrival: true,
  });
  it('clamps verified scores, trims labels and excludes unverified or nonnumeric claims from the UI', () => {
    expect(getPerformanceProfile(tested)).toEqual({
      positions: ['PG', 'SG'],
      courtTypes: ['indoor'],
      playStyles: ['transition'],
      wideFoot: true,
      weightGrams: 320,
      provenance: 'Test record',
      traction: { value: 10, verified: true, source: 'Lab report' },
      cushioning: { value: 0, verified: true, source: undefined },
    });
    const { rerender } = render(<PerformanceProfile product={tested} />);
    expect(screen.getAllByRole('progressbar')).toHaveLength(2);
    expect(screen.getByRole('progressbar', { name: 'Traction 10 / 10' })).toHaveAttribute(
      'value',
      '10',
    );
    expect(screen.getByText('Lab report')).toBeVisible();
    expect(screen.queryByText('Stability')).toBeNull();
    rerender(<PerformanceProfile product={shoe('Plain')} />);
    expect(screen.getByRole('note')).toHaveTextContent('Not verified');
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
  it('scores verified matches separately from known mismatches and incomplete evidence', () => {
    const ranked = rankBasketballShoes(
      [
        unknown,
        other,
        tested,
        shoe('Too costly', { price: 91, positions: ['PG'] }),
        shoe('No evidence', { performanceProfile: { traction: 10 } }),
        shoe('Street', { subcategory: 'lifestyle', positions: ['PG'] }),
      ],
      { position: 'PG', court: 'indoor', priority: 'traction', foot: 'wide', maxPrice: 90 },
    );
    expect(ranked).toEqual([
      {
        product: tested,
        score: 20,
        matched: ['position', 'court', 'traction', 'wideFoot'],
        unverified: [],
      },
      { product: other, score: 0.15, matched: [], unverified: ['traction'] },
      {
        product: unknown,
        score: 0,
        matched: [],
        unverified: ['position', 'court', 'traction', 'wideFoot'],
      },
    ]);
    expect(isBasketballPerformanceShoe(null)).toBe(false);
    expect(isBasketballPerformanceShoe({})).toBe(false);
    expect(isBasketballPerformanceShoe({ category: 'footwear' })).toBe(false);
    expect(hasVerifiedPerformanceData({ performanceProfile: [] })).toBe(false);
  });
  it('orders equal scores by price and keeps the original order for tied unpriced listings', () => {
    const unpriced = shoe('Pending', { price: undefined, positions: ['C'] });
    const quote = shoe('Quote', { price: 0, quoteOnly: true, positions: ['C'] });
    const result = rankBasketballShoes([tested, unpriced, quote, unknown], { maxPrice: 100 });
    expect(result.map(({ product }) => product.id)).toEqual([
      'Pending',
      'Quote',
      'Incomplete',
      'Tested',
    ]);
  });
  it('explains shoe matches, toggles comparison and updates the live budget', () => {
    store.catalog.products = [unknown, tested];
    page(<ShoeFinderPage />);
    for (const label of ['PG', 'Indoor', 'Traction', 'Normal', 'Wide']) click(label);
    const budget = screen.getByRole('spinbutton');
    change(budget, '90');
    click('Show matches');
    expect(screen.getByRole('heading', { name: '2 in-court shoes' })).toBeVisible();
    expect(screen.getByText('Verified match:').parentElement).toHaveTextContent(
      'position · court · traction · wideFoot',
    );
    expect(screen.getByText(/Still unverified:/)).toHaveTextContent(
      'position · court · traction · wideFoot',
    );
    expect(screen.getByText('Catalogue match')).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add to compare' })[0]);
    expect(screen.getByRole('link', { name: 'Compare (1)' })).toHaveAttribute('href', '/compare');
    click('Remove from compare');
    expect(screen.queryByRole('link', { name: 'Compare (1)' })).toBeNull();
    change(budget, '50');
    expect(screen.getByRole('link', { name: 'Browse footwear' })).toHaveAttribute(
      'href',
      '/shop/footwear',
    );
    change(budget, '');
    expect(screen.getByRole('heading', { name: '2 in-court shoes' })).toBeVisible();
    click('Reset');
    expect(screen.queryByText('Matches')).toBeNull();
  });
});

describe('Purchase options and related products', () => {
  const red = { sku: 'R-40', size: '40', color: 'red', stock: 0, availabilityState: 'PREORDER' };
  const pending = shoe('Pending', { price: 0, reservationAvailable: true });
  it('keeps active reservation choices while supplier pricing is pending', () => {
    const product = {
      ...pending,
      variants: [
        red,
        { ...red, sku: 'R-42', size: '42', active: false },
        { ...red, sku: '' },
        { sku: 'R-43', stock: 0 },
        { ...red, sku: 'R-44', availabilityState: 'unavailable' },
      ],
    };
    expect(getPurchasableVariants(product)).toEqual([]);
    expect(productRequiresOptionChoice(product)).toBe(false);
    expect(getCompareAction(product)).toEqual({ type: 'add', variant: red });
    const blue = { ...red, sku: 'B-40', color: 'blue' };
    expect(getCompareAction({ ...product, variants: [red, blue] })).toEqual({
      type: 'choose-options',
      variant: null,
    });
    expect(getCompareAction({ ...product, quoteOnly: true })).toEqual({
      type: 'quote',
      variant: null,
    });
  });
  it('requires a sellable variant or an active preorder SKU', () => {
    for (const variants of [
      undefined,
      [],
      [{ ...red, active: false }],
      [{ ...red, sku: '' }],
      [{ sku: 'R-40' }],
    ]) {
      expect(getCompareAction({ ...pending, variants })).toEqual({
        type: 'unavailable',
        variant: null,
      });
    }
    const ordinary = shoe('Regular');
    expect(getCompareAction(ordinary)).toEqual({ type: 'add', variant: ordinary.variants[0] });
    expect(
      productRequiresOptionChoice({
        ...ordinary,
        variants: [...ordinary.variants, { sku: 'S-42', size: '42', stock: 3 }],
      }),
    ).toBe(true);
  });
  it('places curated products first, skips stale references and excludes brand-only matches', () => {
    const target = shoe('main', { related: ['missing', 'main', 'accessory', 'chosen'] });
    const catalog = [
      target,
      { id: 'brand', brand: 'Court', price: 90 },
      shoe('zeta'),
      shoe('alpha'),
      { id: 'accessory', category: 'socks' },
      shoe('chosen'),
      shoe('item', { price: undefined }),
    ];
    expect(getRelatedProducts(target, catalog).map((p) => p.id)).toEqual([
      'accessory',
      'chosen',
      'alpha',
      'zeta',
    ]);
    expect(getRelatedProducts(target, catalog, 6).map((p) => p.id)).toEqual([
      'accessory',
      'chosen',
      'alpha',
      'zeta',
      'item',
    ]);
  });
  it('distinguishes missing listings, tracked aggregate stock and country eligibility', () => {
    expect(resolveAvailabilityState(null)).toBe('OUT_OF_STOCK');
    expect(availabilityLabel('OUT_OF_STOCK')).toEqual({ label: 'Unavailable', honest: true });
    const aggregate = shoe('One-size', {
      inventoryVerified: true,
      inventoryTracking: true,
      variants: undefined,
      stock: 0,
    });
    expect(resolveAvailabilityState(aggregate)).toBe('OUT_OF_STOCK');
    expect(resolveAvailabilityState({ ...aggregate, stock: 1 })).toBe('READY_TO_SHIP');
    const local = { ...aggregate, stock: 2, inventoryLocation: 'LY', readyToShip: true };
    expect(isReadyToShipEligible(local, '')).toBe(false);
    expect(isReadyToShipEligible(local)).toBe(true);
  });
});

describe('Help centre', () => {
  it('searches guest topics by keyword and link, resets both ways, and exposes one panel at a time', () => {
    page(<HelpPage />);
    expect(screen.getByRole('link', { name: 'Create Account' })).toHaveAttribute(
      'href',
      '/account?mode=signup',
    );
    const search = screen.getByRole('searchbox');
    const count = screen.getByRole('status');
    expect(count).toHaveTextContent('8 topics');
    change(search, '  DAMAGED-item ');
    expect(count).toHaveTextContent('1 topics');
    const returns = button('Returns & Exchanges');
    expect(returns).toHaveTextContent('01');
    fireEvent.click(returns);
    expect(returns).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute(
      'href',
      '/refund-policy',
    );
    click('Clear help search');
    expect(search).toHaveValue('');
    click('Shipping & Delivery');
    expect(returns).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('link', { name: 'Order Tracking' })).toHaveAttribute(
      'href',
      '/order-tracking',
    );
    click('Shipping & Delivery');
    expect(screen.queryByRole('link', { name: 'Order Tracking' })).toBeNull();
    change(search, 'terms & conditions');
    expect(count).toHaveTextContent('1 topics');
    expect(button('Account & Privacy')).toBeVisible();
    change(search, 'unknown-help-term');
    expect(count).toHaveTextContent('0 topics');
    expect(screen.getByText('No help topics match your search.')).toBeVisible();
    click('Clear search');
    expect(count).toHaveTextContent('8 topics');
    expect(search).toHaveValue('');
  });
  it('normalizes Arabic keywords and directs signed-in customers to tracking', () => {
    store.auth.user = { id: 'customer' };
    page(<HelpPage />, { lang: 'ar' });
    expect(screen.getByRole('link', { name: 'طلباتي' })).toHaveAttribute('href', '/order-tracking');
    expect(screen.queryByText('إنشاء حساب')).toBeNull();
    change(screen.getByRole('searchbox'), 'مُنْتَـج تالف');
    expect(screen.getByRole('status')).toHaveTextContent('1 مواضيع');
    click('الإرجاع والاستبدال');
    expect(screen.getByRole('link', { name: 'سياسة الاسترداد' })).toHaveAttribute(
      'href',
      '/refund-policy',
    );
  });
});

describe('Release calendar', () => {
  const now = Date.parse('2025-04-15T12:00:00.000Z');
  function dated(id, days, overrides = {}) {
    return shoe(id, {
      releaseInfo: { verified: true, date: new Date(now + days * 86400000).toISOString() },
      ...overrides,
    });
  }
  it('includes the current instant, sorts upcoming releases, and shows only the latest twelve earlier dates', () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    store.catalog.products = [
      dated('later', 3),
      dated('today', 0),
      dated('tomorrow', 1),
      ...Array.from({ length: 13 }, (_, i) => dated('prior-' + i, i - 13)),
      shoe('unverified', { releaseInfo: { verified: false, date: '2025-06-01' } }),
      shoe('undated', { releaseInfo: { verified: true } }),
      shoe('invalid', { releaseInfo: { verified: true, date: 'TBD' } }),
      shoe('legacy', { releaseDate: '2025-04-24' }),
    ];
    page(<ReleasesPage />);
    const upcoming = within(screen.getByRole('region', { name: 'Upcoming' })).getAllByRole('link');
    expect(upcoming.map((link) => link.getAttribute('href'))).toEqual([
      '/products/today',
      '/products/tomorrow',
      '/products/later',
    ]);
    expect(upcoming[0].querySelector('time')).toHaveAttribute(
      'datetime',
      new Date(now).toISOString(),
    );
    const previous = within(screen.getByRole('region', { name: 'Previous' })).getAllByRole('link');
    expect(previous).toHaveLength(12);
    expect(previous[0]).toHaveAttribute('href', '/products/prior-12');
    expect(previous.at(-1)).toHaveAttribute('href', '/products/prior-1');
    expect(screen.queryByRole('heading', { name: 'New in the shop' })).toBeNull();
  });
  it('preserves Arabic names and avoids embedding missing optional slugs in calendar links', () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    store.catalog.products = [
      dated('archive', -2, { slug: undefined }),
      dated('next', 2, { slug: undefined }),
    ];
    page(<ReleasesPage />, { lang: 'ar' });
    for (const id of ['archive', 'next']) {
      const link = screen.getByText('حذاء ' + id).closest('a');
      expect(link).toHaveAttribute('href', '/products/');
      expect(link).toHaveTextContent('عرض');
    }
  });
  it('separates undated arrivals, caps their rail and eagerly loads the first four images in Arabic', () => {
    store.catalog.products = Array.from({ length: 9 }, (_, i) =>
      shoe('pair-' + i, { newArrival: true }),
    );
    page(<ReleasesPage />, { lang: 'ar' });
    expect(screen.getByRole('link', { name: 'شوف الجديد' })).toHaveAttribute(
      'href',
      '/discover/new-this-week',
    );
    const rail = within(screen.getByRole('region', { name: 'جديد في المتجر' }));
    expect(rail.getAllByRole('article')).toHaveLength(8);
    expect(rail.getAllByRole('img').map((image) => image.getAttribute('loading'))).toEqual([
      'eager',
      'eager',
      'eager',
      'eager',
      'lazy',
      'lazy',
      'lazy',
      'lazy',
    ]);
    const selected = rail.getAllByRole('article').map((card) => card.dataset.productId);
    expect(new Set(selected).size).toBe(8);
    for (const id of selected) {
      expect(id).toMatch(/^pair-[0-8]$/);
      expect(rail.getByAltText('حذاء ' + id)).toBeVisible();
    }
  });
});

describe('Comparison and product actions', () => {
  function compare(...entries) {
    store.catalog.products = entries;
    writeScoped(
      STORAGE_KEYS.compare,
      null,
      entries.map((item) => item.id),
    );
    return page(<ComparePage />, { path: '/compare' });
  }
  it('compares verified scores, distinguishes missing values and adds only the selected in-stock SKU', () => {
    compare(
      shoe('mesh', {
        price: 100,
        compareAt: 125,
        readyToShip: true,
        material: { en: 'Mesh' },
        fit: { en: 'Regular' },
        sizes: ['40'],
        performanceProfile: { traction: { value: 8.25, verified: true } },
        variants: [
          {
            sku: 'M-40',
            size: '40',
            color: 'red',
            stock: 3,
            unitPrice: 95,
            inventoryPoolKey: 'red',
            inventoryPoolStock: 3,
          },
        ],
      }),
      shoe('archived', {
        status: 'archived',
        image: undefined,
        price: undefined,
        category: undefined,
        variants: [],
      }),
      shoe('choices', {
        variants: [
          { sku: 'A-40', size: '40', stock: 1 },
          { sku: 'A-42', size: '42', stock: 1 },
        ],
      }),
      shoe('team', { slug: 'team & club', quoteOnly: true }),
    );
    expect(screen.getByText('Mesh')).toBeVisible();
    expect(screen.getByText('Regular')).toBeVisible();
    expect(screen.getByText('125.00 USD')).toBeVisible();
    const row = screen.getByRole('rowheader', { name: 'Traction' }).closest('tr');
    expect(
      within(row)
        .getAllByRole('cell')
        .map((td) => td.textContent),
    ).toEqual(['8.3/10', 'Not verified', 'Not verified', 'Not verified']);
    expect(button('Unavailable')).toBeDisabled();
    expect(screen.getByText('Price on request')).toBeVisible();
    click('Add to bag');
    expect(store.cart.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sku: 'M-40',
        price: 95,
        retailPrice: 95,
        wholesalePrice: null,
        inventoryPoolKey: 'red',
        inventoryPoolStock: 3,
        maxStock: 3,
        deliveryProfile: 'ready',
        href: '/products/mesh',
        quantity: 1,
      }),
    );
    click('Choose options');
    expect(screen.getByTestId('route')).toHaveTextContent('/products/choices');
    click('Request price');
    expect(screen.getByTestId('route')).toHaveTextContent(
      '/teams-wholesale?product=team%20%26%20club#team-quote',
    );
    expect(store.cart.addItem).toHaveBeenCalledTimes(1);
  });
  it('keeps generic comparison usable without sizes, colors, model slugs or shoe scores', () => {
    compare(
      shoe('ball', {
        category: 'basketballs',
        slug: undefined,
        variants: [{ sku: 'BALL', stock: 2 }],
      }),
      { id: 'team', name: 'Team equipment', quoteOnly: true },
      { id: 'shell', name: 'Jacket', category: 'clothing', price: 120, variants: [] },
    );
    expect(screen.queryByText('Verified basketball performance')).toBeNull();
    expect(screen.getByText('Jacket')).toBeVisible();
    click('Add to bag');
    expect(store.cart.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: 'ball',
        slug: '',
        sku: 'BALL',
        color: '',
        size: '',
        price: 90,
        href: '/products/',
        deliveryProfile: 'standard',
      }),
    );
    click('Request price');
    expect(screen.getByTestId('route')).toHaveTextContent('/teams-wholesale?product=#team-quote');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove from comparison' })[0]);
    expect(screen.queryByText('ball')).toBeNull();
    click('Clear all');
    expect(screen.getByRole('link', { name: 'Open Shoe Finder' })).toHaveAttribute(
      'href',
      '/basketball/shoe-finder',
    );
  });
  it('keeps pending media out of a reservation and routes multi-size listings to options', () => {
    const reserved = shoe('preorder', {
      image: undefined,
      reservationAvailable: true,
      variants: [
        {
          sku: 'PRE-41',
          size: '41',
          color: 'black',
          availabilityState: 'preorder',
          inventoryTracking: false,
          unitPrice: 120,
        },
      ],
    });
    const choices = shoe('pending', {
      slug: undefined,
      variants: [
        { sku: 'A-40', size: '40', stock: 1 },
        { sku: 'A-42', size: '42', stock: 1 },
      ],
    });
    compare(reserved, choices);
    click('Add to bag');
    expect(store.cart.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: 'preorder',
        sku: 'PRE-41',
        image: '',
        price: 120,
        inventoryTracking: false,
      }),
    );
    click('Choose options');
    expect(screen.getByTestId('route').textContent).toBe('/products/');
    expect(store.cart.addItem).toHaveBeenCalledTimes(1);
  });
  it('keeps a supplier preorder actionable before optional imagery arrives', () => {
    vi.useFakeTimers();
    const product = shoe('preorder', {
      image: undefined,
      reservationAvailable: true,
      variants: [
        {
          sku: 'PRE-41',
          size: '41',
          color: 'black',
          availabilityState: 'preorder',
          inventoryTracking: false,
          unitPrice: 120,
        },
      ],
    });
    page(<ProductCard product={product} />);
    expect(screen.getByText('Media coming soon')).toBeVisible();
    click('Order by reservation');
    expect(store.cart.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sku: 'PRE-41',
        image: '',
        deliveryProfile: 'custom',
        reservationAvailable: true,
        price: 120,
      }),
    );
    act(() => vi.advanceTimersByTime(1040));
  });
  it('handles color-only quick adds and a missing display slug on the quote link', () => {
    vi.useFakeTimers();
    const colors = shoe('colors', {
      variants: [
        { sku: 'RED', color: 'red', stock: 3 },
        { sku: 'BLUE', color: 'blue', stock: 2 },
      ],
    });
    page(
      <>
        <ProductCard product={colors} />
        <ProductCard product={{ id: 'custom', name: 'Team order', quoteOnly: true }} />
      </>,
    );
    click('Choose options');
    expect(screen.queryByRole('radiogroup', { name: 'Size' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'blue' }));
    click('Add to bag');
    expect(store.cart.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sku: 'BLUE', size: '', color: 'blue', price: 90 }),
    );
    act(() => vi.advanceTimersByTime(880));
    click('Request price');
    expect(screen.getByTestId('route').textContent).toBe('/teams-wholesale?product=#team-quote');
  });
  it('retains the quoted route in a browse-only catalog and suppresses ordinary adds', () => {
    store.catalog.capabilities.cart = false;
    page(
      <>
        <ProductCard product={shoe('standard')} />
        <ProductCard product={shoe('wholesale', { quoteOnly: true, slug: 'club & team' })} />
      </>,
    );
    expect(screen.queryByRole('button', { name: /quick add/i })).toBeNull();
    click('Request price');
    expect(screen.getByTestId('route')).toHaveTextContent(
      '/teams-wholesale?product=club%20%26%20team#team-quote',
    );
    expect(store.cart.addItem).not.toHaveBeenCalled();
  });
  it('adds a supplier order once, shows confirmation and handles missing optional display metadata', () => {
    vi.useFakeTimers();
    const product = shoe('single', {
      slug: undefined,
      compareAt: 115,
      variants: [{ sku: 'ONE', stock: 6 }],
      colors: [{ hex: '#ff0000' }, { key: 'blue' }],
    });
    page(<ProductCard product={product} />);
    expect(screen.getByRole('img', { name: '2 colours' })).toBeVisible();
    const add = button(/quick add/i);
    fireEvent.click(add);
    expect(add).toBeDisabled();
    fireEvent.click(add);
    expect(store.cart.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sku: 'ONE',
        quantity: 1,
        color: '',
        size: '',
        maxStock: 6,
        deliveryProfile: 'standard',
        price: 90,
      }),
    );
    act(() => vi.advanceTimersByTime(140));
    expect(add).toHaveTextContent('Added');
    act(() => vi.advanceTimersByTime(900));
    expect(add).toHaveTextContent(/quick add/i);
  });
  it('chooses a size-only variant with no color metadata, preserving its wholesale and stock information', () => {
    vi.useFakeTimers();
    const product = shoe('sizes', {
      slug: undefined,
      variants: [
        { sku: 'S-40', size: '40', stock: 5 },
        {
          sku: 'S-42',
          size: '42',
          stock: 2,
          wholesalePrice: 60,
          inventoryPoolKey: 'plain',
          inventoryPoolStock: 2,
        },
      ],
    });
    page(<ProductCard product={product} />);
    click('Choose options');
    const dialog = screen.getByRole('dialog', { name: 'sizes' });
    expect(dialog).toHaveFocus();
    expect(within(dialog).queryByRole('radiogroup', { name: 'Colour' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('radio', { name: '42' }));
    click('Add to bag');
    expect(store.cart.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sku: 'S-42',
        size: '42',
        color: '',
        price: 90,
        wholesalePrice: 60,
        inventoryPoolKey: 'plain',
        inventoryPoolStock: 2,
      }),
    );
    act(() => vi.advanceTimersByTime(180));
    expect(button('Added')).toBeDisabled();
    act(() => vi.advanceTimersByTime(700));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body).not.toHaveClass('scroll-locked');
  });
});

describe('Cart review and pooled inventory', () => {
  const base = {
    id: 'kit',
    type: 'product',
    quantity: 2,
    inventoryPoolKey: 'red',
    inventoryPoolStock: 5,
  };
  const lines = [
    { ...base, key: 'small', sku: 'KIT-S', price: 60 },
    { ...base, key: 'large', sku: 'KIT-L', price: 60, quantity: 4 },
  ];
  it('applies the remaining product-specific pool after excluding the edited line', () => {
    const other = [
      { ...base, id: 'other', key: 'other' },
      { ...base, key: 'draft', type: 'design' },
      { ...base, key: 'blue', inventoryPoolKey: 'blue' },
      { ...base, key: 'removed', quantity: 0 },
    ];
    expect(getInventoryPoolUsage(lines, { ...lines[0], inventoryPoolKey: undefined })).toBe(0);
    expect(getInventoryPoolUsage([...lines, ...other], lines[1], lines[1].key)).toBe(2);
    expect(getMaxInventoryPoolQuantity([...lines, ...other], lines[1], lines[1].key)).toBe(3);
    expect(enforceInventoryPools([...lines, { ...base, key: 'extra', quantity: 1 }])).toEqual([
      { ...lines[0], maxStock: 5, unavailable: false },
      { ...lines[1], quantity: 3, maxStock: 3, unavailable: false },
    ]);
    expect(lines[1].quantity).toBe(4);
  });
  it('drops exhausted pools, applies order minimums and respects a lower per-variant limit', () => {
    const minimum = { ...base, key: 'min', quantity: 0, minQuantity: 2, maxStock: 3 };
    expect(
      enforceInventoryPools([{ ...base, key: 'none', inventoryPoolStock: 0 }, minimum]),
    ).toEqual([{ ...minimum, quantity: 2, unavailable: false }]);
  });
  it('offers a revised wholesale quantity without silently changing saved prices or quantities', () => {
    const saved = lines.map((item) => ({
      ...item,
      purchaseMode: 'wholesale',
      image: '/images/saved.webp',
    }));
    const product = shoe('kit', {
      slug: undefined,
      wholesaleAvailable: true,
      wholesalePrice: 55,
      variants: lines.map(({ sku }) => ({
        sku,
        stock: 5,
        inventoryPoolKey: 'red',
        inventoryPoolStock: 5,
      })),
    });
    const result = reviewCart(saved, [product]);
    expect(result.map((line) => line.offer)).toEqual([
      { price: 55, quantity: 1, preorder: false },
      { price: 55, quantity: 3, preorder: false },
    ]);
    expect(
      result.every((line) => line.unavailable && line.price === 60 && line.minQuantity === 1),
    ).toBe(true);
    expect(saved.map((item) => item.quantity)).toEqual([2, 4]);
  });
  it('keeps the existing bag image when a reservation listing has pending media', () => {
    const product = shoe('kit', {
      image: undefined,
      price: 0,
      reservationAvailable: true,
      variants: [{ sku: 'KIT-S', availabilityState: 'preorder', stock: 0 }],
    });
    const [withImage] = reviewCart([{ ...lines[0], image: '/images/saved.webp' }], [product]);
    const [withoutImage] = reviewCart([lines[0]], [product]);
    expect(withImage).toMatchObject({
      image: '/images/saved.webp',
      unavailable: true,
      offer: null,
    });
    expect(withoutImage).toMatchObject({ image: '', unavailable: true, offer: null });
  });
  it('allows a color change without variant size metadata and keeps other bag lines untouched', () => {
    const item = { ...lines[0], slug: 'kit', quantity: 1 };
    const extra = { key: 'other', id: 'balls', type: 'product', quantity: 1, sku: 'BALL' };
    store.cart.items = [item, extra];
    store.catalog.products = [
      shoe('kit', {
        variants: [
          { sku: 'KIT-S', color: 'red', unitPrice: 60, stock: 3 },
          { sku: 'ALT', color: 'blue', unitPrice: 65, stock: 2 },
          { sku: 'PLAIN', size: 'OS', unitPrice: 60, stock: 2 },
          { sku: 'OLD', color: 'green', unitPrice: 55, stock: 0 },
        ],
        colors: [{ key: 'blue', name: { ar: 'أزرق' } }],
      }),
    ];
    page(<BagOptions item={item} />);
    fireEvent.click(screen.getByText('Change size or color'));
    const select = screen.getByRole('combobox', { name: 'Size and color' });
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Choose an option', 'blue · 65.00 USD', '60.00 USD']);
    change(select, 'ALT');
    click('Update bag');
    expect(store.cart.replaceItems).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        sku: 'ALT',
        price: 65,
        color: 'blue',
        quantity: 1,
        unavailable: false,
      }),
      extra,
    ]);
  });
  it('shows only the selected size and price for a size-only listing with an untranslated swatch', () => {
    const item = { ...lines[0], slug: 'kit', size: 'S', quantity: 1 };
    store.cart.items = [item];
    store.catalog.products = [
      shoe('kit', {
        variants: [
          { sku: 'KIT-S', size: 'S', unitPrice: 60, stock: 2 },
          { sku: 'KIT-M', size: 'M', unitPrice: 65, stock: 3 },
        ],
        colors: [{ name: { ar: 'موحّد' } }],
      }),
    ];
    page(<BagOptions item={item} />);
    fireEvent.click(screen.getByText('Change size or color'));
    const size = screen.getByRole('option', { name: 'M · 65.00 USD' });
    expect(size).toHaveValue('KIT-M');
    change(screen.getByRole('combobox'), size.value);
    expect(store.cart.replaceItems).not.toHaveBeenCalled();
    click('Update bag');
    expect(store.cart.replaceItems).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ sku: 'KIT-M', size: 'M', price: 65, quantity: 1 }),
    ]);
  });
  it('keeps save-for-later available without a list of variants or a wishlist provider', () => {
    store.userData = {};
    store.catalog.products = [shoe('kit', { variants: undefined })];
    page(<BagOptions item={{ ...lines[0], slug: 'kit' }} />);
    expect(screen.queryByRole('combobox')).toBeNull();
    click('Save for later');
    expect(store.cart.removeItem).toHaveBeenCalledExactlyOnceWith('small');
  });
});

describe('Site pricing and search', () => {
  it('preserves source LYD prices and rounds every USD variant upward on a rate change', () => {
    const original = shoe('priced', {
      priceLydSource: 905,
      pricingRateSource: 'site_exchange_rate',
    });
    expect(getSiteRateStorePrice(905, 9)).toBe(105);
    expect(getSiteRateStorePrice(905, 0)).toBeNull();
    expect(applySiteRatePricing(original, undefined)).toBe(original);
    const current = applySiteRatePricing(original, 9);
    expect(current).toMatchObject({
      price: 105,
      pricingRateSnapshot: 9,
      priceLydSource: 905,
      variants: [{ unitPrice: 105 }],
    });
    expect(original.price).toBe(90);
    expect(original.variants[0]).not.toHaveProperty('unitPrice');
    const waiting = { ...original, variants: undefined };
    expect(applySiteRatePricing(waiting, 10)).toMatchObject({ price: 95, variants: undefined });
  });
  it('defaults unlabelled catalog items safely and evaluates stock against an explicit threshold', () => {
    const product = normalizeCatalogProduct({
      id: 'kit',
      sku: 'KIT',
      price: 64,
      sizes: ['M'],
      colors: [{ key: 'red' }],
    });
    expect(product).toMatchObject({
      name: { en: '', ar: '' },
      price: 65,
      mediaStatus: 'placeholder',
    });
    const tracked = { inventoryTracking: true, inventoryVerified: true, stock: 2 };
    expect(isLowStock(tracked)).toBe(false);
    expect(isLowStock({ ...tracked, lowStockThreshold: 2 })).toBe(true);
    const recommendations = relatedProducts(products[0]);
    expect(recommendations.length).toBeGreaterThan(0);
    expect(recommendations.length).toBeLessThanOrEqual(4);
    expect(recommendations.map((item) => item.id)).not.toContain(products[0].id);
  });
  it('collects only usable labels and excludes unknown colors or brands from selected filters', () => {
    const red = { name: { en: 'Red', ar: 'أحمر' } };
    const catalog = [
      shoe('right', { name: 'Court', colors: [red] }),
      shoe('foreign', { colors: [{ name: { ar: 'أحمر' } }] }),
      shoe('unlabeled', { colors: [{ name: 'Red' }] }),
      shoe('unbranded', { brand: undefined, colors: [red] }),
    ];
    expect(localizedValues('Single text')).toEqual(['Single text']);
    expect(localizedValues(['legacy'])).toEqual([]);
    expect(localizedValues({ en: ['Court', false], ar: null })).toEqual(['Court']);
    expect(getSearchFacets(catalog)).toEqual({
      types: ['products', 'pages'],
      colors: ['Red'],
      brands: ['Court'],
    });
    expect(
      searchSite('Court', 10, { types: ['products'], colors: ['Red'], brands: ['Court'] }, catalog),
    ).toEqual({ products: [catalog[0]], pages: [], total: 1 });
  });
  it('uses the static catalogue and page index by default and respects the suggestion limit', () => {
    const all = searchSite();
    expect(all.products.length).toBe(Math.min(999, products.length));
    expect(all.total).toBe(all.products.length + all.pages.length);
    expect(getSearchFacets().types).toEqual(['products', 'pages']);
    expect(suggestionCandidates()).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'page', to: '/help' })]),
    );
    const suggestions = getSearchSuggestions('help');
    expect(suggestions.length).toBeLessThanOrEqual(8);
    expect(suggestions).toContainEqual(expect.objectContaining({ type: 'page', to: '/help' }));
  });
  it('syncs page-only results with the URL and removes empty filters after clearing the search', () => {
    store.catalog.products = [shoe('Alpha')];
    page(<SearchPage />, { path: '/search?q=shipping&type=pages' });
    expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/help');
    expect(screen.queryByRole('heading', { name: 'Products' })).toBeNull();
    expect(screen.queryByText('Brands')).toBeNull();
    click('Pages');
    expect(screen.getByTestId('route').textContent).toBe('/search?q=shipping');
    change(screen.getByRole('searchbox'), '   ');
    click('Search');
    expect(screen.getByTestId('route').textContent).toBe('/search');
    expect(screen.getByRole('link', { name: 'Trending now' })).toHaveAttribute(
      'href',
      '/discover/trending-now',
    );
  });
});

it('replaces the previous policy and its search metadata when a withdrawn policy is requested', () => {
  function policy(key) {
    return (
      <MemoryRouter>
        <LanguageProvider>
          <LegalPage docKey={key} />
        </LanguageProvider>
      </MemoryRouter>
    );
  }
  const { rerender } = render(policy('refund-policy'));
  const heading = screen.getByRole('heading', { level: 1 });
  const canonical = () => document.head.querySelector('link[rel="canonical"]').href;
  expect(canonical()).toMatch(/\/refund-policy$/);
  rerender(policy('old-refund-policy'));
  expect(heading).not.toBeInTheDocument();
  expect(screen.getByText('404')).toBeVisible();
  expect(canonical()).toMatch(/\/404$/);
  expect(document.head.querySelector('meta[name="robots"]').content).toContain('noindex');
  expect(screen.getByRole('link', { name: /shop/i })).toHaveAttribute('href', '/shop');
});

describe('Shop routing and filtering', () => {
  function shop(path = '/shop') {
    return page(
      <Routes>
        <Route path="/shop/:category?/:subcategory?" element={<ShopPage />} />
      </Routes>,
      { path },
    );
  }
  it('renders the featured rail once, traps focus both ways and restores the trigger on dismissal', () => {
    store.catalog.products = [shoe('new', { featured: true }), shoe('regular')];
    const schedule = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn) => {
      fn(0);
      return 1;
    });
    shop();
    expect(screen.getByRole('heading', { name: 'Start here' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Explore' })).toHaveAttribute(
      'href',
      '/discover/shababuna-selects',
    );
    expect(screen.getAllByAltText('new')).toHaveLength(1);
    expect(screen.getAllByAltText('regular')).toHaveLength(1);
    const trigger = button('Filters');
    fireEvent.click(trigger);
    const dialog = within(screen.getByRole('dialog'));
    const close = dialog.getAllByRole('button', { name: 'Close' }).at(-1);
    const last = dialog.getByRole('button', { name: 'Show 2 products' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
    expect(document.body).not.toHaveClass('scroll-locked');
    schedule.mockRestore();
  });
  it('keeps the brand filter while moving between a department, its subcategory and all departments', () => {
    store.catalog.products = [shoe('Indoor'), shoe('Street', { subcategory: 'off-court' })];
    shop('/shop/footwear?brand=Court');
    click(/Filters/);
    const radio = (name) => screen.getByRole('radio', { name });
    fireEvent.click(radio('In-Court'));
    expect(screen.getByTestId('route').textContent).toBe('/shop/footwear/in-court?brand=Court');
    expect(button('Show 1 products')).toBeVisible();
    const category = within(screen.getByRole('group', { name: 'Product category' }));
    fireEvent.click(category.getByRole('radio', { name: 'All' }));
    expect(screen.getByTestId('route').textContent).toBe('/shop/footwear?brand=Court');
    const department = within(screen.getByRole('group', { name: 'Department' }));
    fireEvent.click(department.getByRole('radio', { name: 'All' }));
    expect(screen.getByTestId('route').textContent).toBe('/shop?brand=Court');
    click('Show 2 products');
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });
  it('sorts string and multilingual product names alongside listings awaiting a price', () => {
    store.catalog.products = [
      shoe('Zulu', { name: 'Zulu', price: undefined, compareAt: 100, comingSoon: true }),
      shoe('Ace', { price: 85 }),
      shoe('Arabic', { name: { ar: 'عربي' }, price: undefined, comingSoon: true }),
    ];
    shop('/shop?sort=price-asc');
    const order = () => screen.getAllByRole('article').map((item) => item.dataset.productId);
    const sort = screen.getByRole('combobox', { name: 'Sort by' });
    expect(order()).toEqual(['Zulu', 'Arabic', 'Ace']);
    change(sort, 'price-desc');
    expect(order()).toEqual(['Ace', 'Zulu', 'Arabic']);
    change(sort, 'name-asc');
    expect(order()).toEqual(['Arabic', 'Ace', 'Zulu']);
    change(sort, 'name-desc');
    expect(order()).toEqual(['Zulu', 'Ace', 'Arabic']);
    expect(store.cart.addItem).not.toHaveBeenCalled();
  });
  it('keeps an unnamed quote attached to its product when sorting a brand filter by name', () => {
    store.catalog.products = [
      shoe('Trainer'),
      shoe('custom-kit', { name: undefined, quoteOnly: true, price: 0 }),
      shoe('Other', { brand: 'Other' }),
    ];
    shop('/shop?brand=Court&sort=name-asc');
    const cards = screen.getAllByRole('article');
    expect(cards.map((card) => card.dataset.productId)).toEqual(['custom-kit', 'Trainer']);
    const quote = within(cards[0]);
    expect(quote.getByText('Price on request')).toBeVisible();
    fireEvent.click(quote.getByRole('button', { name: 'Request price' }));
    expect(screen.getByTestId('route')).toHaveTextContent(
      '/teams-wholesale?product=custom-kit#team-quote',
    );
    expect(store.cart.addItem).not.toHaveBeenCalled();
  });
  it('filters incomplete attributes out of a deep-linked search, including price boundaries', () => {
    const attributes = {
      brand: 'Court',
      productType: 'Guard',
      sizes: ['42'],
      colors: [{ key: 'blue' }],
    };
    store.catalog.products = [
      shoe('Match', attributes),
      ...Object.keys(attributes).map((field) =>
        shoe('missing-' + field, { ...attributes, [field]: undefined }),
      ),
      shoe('unpriced', { ...attributes, price: undefined, comingSoon: true }),
      shoe('premium', { ...attributes, price: 140 }),
    ];
    shop('/shop/footwear?size=42&color=blue&brand=Court&type=Guard&min=90&max=90');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Match')).toBeVisible();
    click(/Filters/);
    const [min] = screen.getAllByRole('spinbutton');
    change(min, '');
    expect(button('Show 2 products')).toBeVisible();
    expect(screen.getByTestId('route').textContent).not.toContain('min=');
  });
  it('provides an English empty state and a way back to shop without a language provider', () => {
    render(
      <MemoryRouter initialEntries={['/shop?q=missing']}>
        <ShopPage />
        <Location />
      </MemoryRouter>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('No products found.');
    click('Shop all');
    expect(screen.getByTestId('route').textContent).toBe('/shop');
  });
  it('retains sortable fallback labels and extra sort identifiers before translations are available', () => {
    const onChange = vi.fn();
    const { rerender } = render(<SortSelect value="featured" onChange={onChange} />);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Featured',
      'Newest',
      'Price ↑',
      'Price ↓',
      'Name A–Z',
      'Name Z–A',
    ]);
    rerender(
      <SortSelect value="featured" onChange={onChange} options={['featured', 'relevance']} />,
    );
    change(screen.getByRole('combobox'), 'relevance');
    expect(onChange).toHaveBeenCalledWith('relevance');
  });
  it('offers only visible facets and sends initial selection patches for absent filter arrays', () => {
    const onChange = vi.fn();
    const onClear = vi.fn();
    const { rerender } = render(<Filters filters={{}} onChange={onChange} onClear={onClear} />);
    expect(screen.getByRole('group', { name: 'Department' })).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Type' })).toBeNull();
    store.countryCode = 'US';
    Object.assign(store.catalog, {
      allSizes: ['40', '42', '44'],
      allProductTypes: ['Guard', 'Center', 'Other'],
      allBrands: ['Court', 'Other'],
      allColors: [
        { key: 'blue', name: { en: 'Blue' } },
        { key: 'red', name: { en: 'Red' }, hex: '#f00' },
      ],
    });
    const products = [
      shoe('One', {
        productType: 'Guard',
        sizes: ['40', '42'],
        colors: [{ key: 'red' }, { key: 'blue' }],
      }),
      shoe('Two', { productType: 'Center', colors: [{ hex: '#fafafa' }] }),
      shoe('Pending'),
    ];
    rerender(
      <Filters filters={{}} onChange={onChange} onClear={onClear} visibleProducts={products} />,
    );
    expect(screen.queryByText('Ready to Ship in Libya')).toBeNull();
    expect(screen.queryByText('Other')).toBeNull();
    expect(screen.queryByText('44')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Court' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Guard' }));
    click('42');
    click('Blue');
    expect(onChange.mock.calls).toEqual([
      [{ brands: ['Court'] }],
      [{ productTypes: ['Guard'] }],
      [{ sizes: ['42'] }],
      [{ colors: ['blue'] }],
    ]);
  });
});

describe('Catalog media and sizing', () => {
  it('preserves the source query, retries the original on optimization failure and resets for a new image', () => {
    const src = '/images/products/compression-shorts-black.png?style=black';
    const { rerender } = render(<SmartImage src={src} alt="Shorts" width={1200} height={600} />);
    const current = () => screen.getByRole('img', { name: 'Shorts' });
    expect(current().getAttribute('src')).toMatch(
      /^\/images\/products\/compression-shorts-black\.opt\.webp\?style=black&v=/,
    );
    fireEvent.error(current());
    expect(current().getAttribute('src')).toMatch(
      /^\/images\/products\/compression-shorts-black\.png\?style=black&v=/,
    );
    fireEvent.error(current());
    expect(current()).toHaveClass('ratio-16-9');
    expect(current()).toHaveTextContent('Media coming soon');
    rerender(<SmartImage src="blob:local-preview" alt="Shorts" />);
    expect(current()).toHaveAttribute('src', 'blob:local-preview');
    fireEvent.error(current());
    rerender(<SmartImage alt="Shorts" width={400} height={400} />);
    expect(current()).toHaveClass('ratio-1-1');
  });
  it('switches a mobile webm preview to a still on a legacy reduced-motion change and unsubscribes', () => {
    const query = { matches: false, addListener: vi.fn(), removeListener: vi.fn() };
    window.matchMedia.mockReturnValue(query);
    const { container, unmount } = render(
      <EditorialMedia
        mobileVideo="/media/mobile.webm?rev=1"
        desktopMedia="/images/still.webp"
        alt="Court session"
      />,
    );
    const video = container.querySelector('video');
    expect(video).toHaveAttribute('poster', '/images/still.webp');
    expect(video).toHaveAttribute('preload', 'metadata');
    expect(video).not.toHaveAttribute('aria-hidden');
    expect(video.querySelector('source')).toHaveAttribute('type', 'video/webm');
    const listener = query.addListener.mock.calls[0][0];
    act(() => listener({ matches: true }));
    expect(screen.getByRole('img', { name: 'Court session' })).toHaveAttribute(
      'src',
      '/images/still.webp',
    );
    expect(container.querySelector('video')).toBeNull();
    unmount();
    expect(query.removeListener).toHaveBeenCalledWith(listener);
  });
  it('keeps version queries on local image references that omit the pathname', () => {
    render(<SmartImage alt="Preview" src="?preview=red" />);
    expect(screen.getByAltText('Preview').getAttribute('src')).toMatch(/^\?preview=red&v=/);
  });
  it('renders single-source media and a picture without a mobile asset when media queries are absent', () => {
    const original = window.matchMedia;
    window.matchMedia = undefined;
    try {
      const { container, rerender } = render(<EditorialMedia desktopVideo="/media/feature.mp4" />);
      expect(container.querySelectorAll('source')).toHaveLength(1);
      expect(container.querySelector('video')).not.toHaveAttribute('poster');
      expect(container.querySelector('video')).toHaveAttribute('aria-hidden', 'true');
      rerender(<EditorialMedia desktopMedia="/media/feature.webp" alt="Feature" />);
      expect(screen.getByAltText('Feature')).toHaveAttribute('loading', 'lazy');
      expect(container.querySelector('source')).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });
  it('shows a concept presentation for missing product photography and a real eager image when available', () => {
    const { rerender } = render(
      <MemoryRouter>
        <ProductMediaViewer />
      </MemoryRouter>,
    );
    expect(screen.getByText('Concept presentation')).toBeVisible();
    expect(screen.queryByRole('tablist')).toBeNull();
    rerender(
      <MemoryRouter>
        <ProductMediaViewer
          eager
          product={{ id: 'single', image: '/images/item.webp', alt: 'Real item' }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByAltText('Real item')).toHaveAttribute('loading', 'eager');
    expect(screen.queryByText('Concept presentation')).toBeNull();
  });
  it('keeps empty media lists inert and gives the image stage a readable fallback', () => {
    const props = {
      pick: (value) => value.en,
      listId: 'view',
      setIndex: vi.fn(),
      index: 0,
      onKeyDown: vi.fn(),
    };
    const { rerender } = render(<VideoGalleryEngine videos={[]} label="Demo" pick={props.pick} />);
    expect(screen.queryByLabelText('Demo')).toBeNull();
    rerender(<MultiAngleEngine {...props} alt="Training kit" sources={[]} />);
    expect(screen.getByRole('group', { name: 'Product views' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByText('Training kit')).toBeVisible();
    expect(screen.queryByRole('tab')).toBeNull();
    rerender(<StaticMediaEngine />);
    expect(screen.getByText('Shababuna')).toBeVisible();
    rerender(<StaticMediaEngine src="/images/kit.webp" />);
    expect(screen.getByAltText('')).toHaveAttribute('loading', 'lazy');
  });
  it('localizes an Arabic size chart and clears stale headings and cells when the guide is absent', () => {
    const guide = {
      title: { en: 'Sizes', ar: 'المقاسات' },
      columns: [
        { en: 'Size', ar: 'المقاس' },
        { en: 'Chest', ar: 'الصدر' },
      ],
      rows: [
        ['M', '100'],
        ['', '105'],
      ],
    };
    const { rerender } = render(<SizeGuideTable guide={guide} lang="ar" />);
    expect(screen.getByRole('heading', { name: 'المقاسات' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'الصدر' })).toHaveAttribute('scope', 'col');
    expect(screen.getByRole('cell', { name: '105' })).toBeVisible();
    expect(screen.getByRole('table').parentElement.parentElement).toHaveAttribute('dir', 'rtl');
    rerender(<SizeGuideTable guide={{}} lang="fr" />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('columnheader')).toBeNull();
    expect(screen.queryByRole('cell')).toBeNull();
    expect(screen.getByText(/Measurements in centimetres/)).toBeVisible();
  });
});

describe('Product detail options', () => {
  const routed = (
    <Routes>
      <Route path="/products/:slug" element={<ProductPage />} />
    </Routes>
  );
  function detail(product) {
    store.catalog.products = [product];
    return page(routed, { path: '/products/' + product.slug });
  }
  it('blocks an unassigned color until the shopper switches to a configured variant', () => {
    vi.useFakeTimers();
    detail(
      shoe('kit', {
        sizes: ['40'],
        colors: [
          { key: '', name: { en: 'Unassigned' } },
          { key: 'blue', name: { en: 'Blue' } },
        ],
        variants: [{ sku: 'KIT-40', color: 'blue', size: '40', stock: 4, unitPrice: 65 }],
      }),
    );
    const add = () => fireEvent.click(screen.getAllByRole('button', { name: 'Add to Cart' })[0]);
    add();
    expect(screen.getByRole('alert')).toHaveTextContent('Please choose a colour.');
    expect(store.cart.addItem).not.toHaveBeenCalled();
    click('Blue');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('route').textContent).toBe('/products/kit?color=blue');
    add();
    expect(store.cart.addItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sku: 'KIT-40',
        color: 'blue',
        size: '40',
        quantity: 1,
        price: 65,
      }),
    );
    act(() => vi.advanceTimersByTime(250));
  });
  it('preserves basic purchase controls and stock validation before translations are available', () => {
    store.catalog.products = [
      shoe('guard', {
        sizes: ['40', '42'],
        sizeGuide: 't-shirts',
        newArrival: true,
        compareAt: 120,
        wholesaleAvailable: true,
        wholesalePrice: 0,
        colors: [{ key: 'red' }],
        variants: [
          { sku: 'RED-40', size: '40', color: 'red', stock: 1 },
          { sku: 'RED-42', size: '42', color: 'red', stock: 0 },
        ],
      }),
    ];
    render(<MemoryRouter initialEntries={['/products/guard']}>{routed}</MemoryRouter>);
    expect(screen.getByText('New')).toBeVisible();
    expect(screen.getByText('Sale')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Shop' })).toHaveAttribute('href', '/shop');
    expect(screen.getByRole('group', { name: 'Size' })).toBeVisible();
    expect(screen.getByRole('group', { name: 'Color' })).toBeVisible();
    expect(button('42')).toBeDisabled();
    const first = button('40');
    first.scrollIntoView = vi.fn();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add to bag' })[0]);
    expect(first).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a size');
    expect(store.cart.addItem).not.toHaveBeenCalled();
    fireEvent.click(first);
    expect(screen.queryByRole('alert')).toBeNull();
    click('Size guide');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('T-Shirts');
    expect(screen.getByRole('columnheader', { name: 'Chest' })).toBeVisible();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    click(/Wholesale/);
    expect(screen.getByRole('spinbutton')).toHaveValue(1);
  });
  it('shows an unavailable notice when the requested color and size do not have any stock', () => {
    detail(
      shoe('empty', {
        sizes: ['40'],
        colors: [{ key: 'red' }],
        variants: [{ sku: 'RED-40', color: 'red', size: '40', stock: 0 }],
      }),
    );
    expect(button('40')).toBeDisabled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add to Cart' })[0]);
    expect(screen.getByRole('alert')).toHaveTextContent('Out of Stock');
    expect(store.cart.addItem).not.toHaveBeenCalled();
  });
  it('shows a route recovery page when no product identifier is supplied', () => {
    render(
      <MemoryRouter>
        <ProductPage />
      </MemoryRouter>,
    );
    expect(screen.getByText('404')).toBeVisible();
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/',
      '/shop',
      '/search',
    ]);
    expect(store.cart.addItem).not.toHaveBeenCalled();
  });
  it('keeps a partial quote-only listing out of the purchase flow and does not invent product media', () => {
    detail({ id: 'special', slug: 'special', quoteOnly: true });
    expect(screen.getByText('Price on request')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Request price' })).toHaveAttribute(
      'href',
      '/teams-wholesale?product=special#team-quote',
    );
    expect(screen.queryByRole('button', { name: 'Open product gallery' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to Cart' })).toBeNull();
    expect(store.cart.addItem).not.toHaveBeenCalled();
  });
  it('keeps first-colorway media, editorial labels and sales prices consistent on the featured product', () => {
    const featured = shoe('model', {
      category: undefined,
      compareAt: 0,
      colors: [{ image: '/images/blue.webp' }],
    });
    page(<ProductPlinth product={featured} index={1} eager />);
    expect(screen.getByAltText('')).toHaveAttribute('src', '/images/blue.webp');
    expect(screen.getByText('Multi-angle')).toBeVisible();
    expect(screen.getByText('90.00 USD')).toBeVisible();
    expect(screen.queryByText('0.00 USD')).toBeNull();
    expect(screen.getByRole('link', { name: /Open product/ })).toHaveAttribute(
      'href',
      '/products/model',
    );
  });
});

describe('Product media interactions', () => {
  it('wraps lightbox tab navigation and ignores incomplete swipes while preserving zoom', () => {
    const onClose = vi.fn();
    const onIndexChange = vi.fn();
    render(
      <MediaLightbox
        open
        items={['/images/front.webp', '/images/back.webp']}
        onClose={onClose}
        onIndexChange={onIndexChange}
      />,
    );
    const box = screen.getByRole('dialog', { name: 'Media viewer' });
    expect(box).toHaveFocus();
    const buttons = within(box).getAllByRole('button');
    for (const control of buttons)
      vi.spyOn(control, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 40, 40)]);
    fireEvent.keyDown(box, { key: 'Tab' });
    expect(buttons[0]).toHaveFocus();
    fireEvent.keyDown(buttons[0], { key: 'Tab', shiftKey: true });
    expect(buttons.at(-1)).toHaveFocus();
    fireEvent.keyDown(buttons.at(-1), { key: 'Tab' });
    expect(buttons[0]).toHaveFocus();
    buttons[1].focus();
    const tab = fireEvent.keyDown(buttons[1], { key: 'Tab' });
    expect(tab).toBe(true);
    const image = screen.getByAltText('');
    const stage = image.parentElement;
    fireEvent.touchStart(stage, { changedTouches: [] });
    fireEvent.touchEnd(stage, { changedTouches: [{ clientX: 10 }] });
    fireEvent.touchStart(stage, { changedTouches: [{ clientX: 100 }] });
    fireEvent.touchEnd(stage, { changedTouches: [] });
    expect(onIndexChange).not.toHaveBeenCalled();
    fireEvent.keyDown(stage, { key: ' ' });
    expect(image).toHaveClass('lightbox-zoom-200');
    fireEvent.touchStart(stage, { changedTouches: [{ clientX: 120 }] });
    fireEvent.touchEnd(stage, { changedTouches: [{ clientX: 10 }] });
    expect(onIndexChange).not.toHaveBeenCalled();
    fireEvent.keyDown(stage, { key: 'Enter' });
    fireEvent.touchStart(stage, { changedTouches: [{ clientX: 120 }] });
    fireEvent.touchEnd(stage, { changedTouches: [{ clientX: 10 }] });
    expect(onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
    expect(image).toHaveAttribute('src', '/images/back.webp');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('shows a labelled concept by default and allows a custom square presentation', () => {
    const { rerender } = render(<PremiumPlaceholderStage name="Proposed kit" />);
    expect(screen.getByText('Concept presentation')).toBeVisible();
    const stage = screen.getByText('Proposed kit').closest('[data-category]');
    expect(stage).toHaveAttribute('data-category', 'general');
    expect(stage).toHaveClass('gw-ph-stage--portrait');
    rerender(
      <PremiumPlaceholderStage
        name="Draft"
        aspect="square"
        category="training"
        conceptLabel={false}
      />,
    );
    expect(screen.getByText('Draft')).toBeVisible();
    expect(stage).toHaveClass('gw-ph-stage--square');
    expect(screen.queryByText('Concept presentation')).toBeNull();
  });
  it('keeps development spinsets visibly separate from real catalog photography', () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={['/products/guard?fixture=spin']}>
        <ProductMediaViewer product={{ slug: 'guard' }} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('group', { name: 'guard 360 viewer' })).toHaveTextContent(
      /DEVELOPMENT SPINSET/,
    );
    rerender(
      <MemoryRouter>
        <ProductMediaViewer />
      </MemoryRouter>,
    );
    expect(screen.getByRole('group', { name: 'Product 360 viewer' })).toHaveTextContent(
      /not catalogue photography/,
    );
  });
});

describe('Shared catalog controls', () => {
  it('expands multiple answers independently and collapses an already selected answer in single mode', () => {
    const items = [
      { title: 'Sizing', content: 'Size up' },
      { title: 'Care', content: 'Wash cold' },
    ];
    const { rerender } = render(<Accordion items={items} />);
    click('Sizing');
    click('Care');
    expect(screen.getAllByRole('region')).toHaveLength(2);
    click('Sizing');
    expect(screen.getByRole('region', { name: 'Care' })).toHaveTextContent('Wash cold');
    rerender(<Accordion single items={items} />);
    click('Sizing');
    expect(screen.queryByRole('region', { name: 'Care' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Sizing' })).toHaveTextContent('Size up');
    click('Sizing');
    expect(screen.queryByRole('region')).toBeNull();
  });
  it('uses a visible fallback glyph for unrecognized icon names and omits an absent icon', () => {
    const { container, rerender } = render(<Icon name="unknown-category" />);
    expect(container.querySelector('svg')).toHaveAttribute('data-icon', 'grid');
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    rerender(<Icon />);
    expect(container).toBeEmptyDOMElement();
  });
});
