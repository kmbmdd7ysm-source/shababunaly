import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter, Link } from 'react-router-dom';
import { useWishlist } from '../../src/hooks/useWishlist';
import { usePageTracking } from '../../src/hooks/usePageTracking';
import { useReducedMotion } from '../../src/hooks/useReducedMotion';
import { useCinematicOpening } from '../../src/hooks/useCinematicOpening';
import DeferredFooter from '../../src/components/layout/DeferredFooter';
import ViewportGuard from '../../src/components/layout/ViewportGuard';
import Modal from '../../src/components/common/Modal';
import { CommerceProvider, useCommerce } from '../../src/context/CommerceContext';
import { getRelatedProducts } from '../../src/utils/relatedProducts';
import { revokeAnalyticsConsent } from '../../src/utils/analytics';

const env = vi.hoisted(() => ({
  lang: 'en',
  choose: vi.fn(),
  cookies: vi.fn(),
  allow: false,
  user: {},
  rate: vi.fn(),
}));
vi.mock('../../src/context/UserDataContext', () => ({
  useUserData: () => env.user,
}));
vi.mock('../../src/context/CookieContext', () => ({
  useCookies: () => ({
    analyticsAllowed: env.allow,
    openPreferences: env.cookies,
  }),
}));
vi.mock('../../src/context/LanguageContext', () => ({
  useLanguage: () => ({
    lang: env.lang,
    pick: (x) => x[env.lang],
    t: {},
    setLang: env.choose,
  }),
}));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));
vi.mock('../../src/services/commerceSettings.ts', () => ({
  fetchUsdToLydRate: () => env.rate(),
  fetchPublicShippingRates: async () => ({}),
}));

beforeEach(() => {
  env.allow = false;
  env.lang = 'en';
  env.user = {};
  env.rate.mockResolvedValue(9);
  localStorage.clear();
  vi.stubEnv('VITE_CLARITY_PROJECT_ID', '');
  vi.stubEnv('VITE_GA_MEASUREMENT_ID', '');
});
afterEach(() => {
  cleanup();
  revokeAnalyticsConsent();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.body.scrollLeft = document.documentElement.scrollLeft = 0;
});

describe('Access, navigation and privacy', () => {
  it('releases the cinematic document flag when navigating between ordinary and editorial views', () => {
    const html = document.documentElement;
    const v = renderHook((on) => useCinematicOpening(on), {
      initialProps: true,
    });
    expect(html.dataset.cinematicOpen).toBe('yes');
    v.rerender(false);
    expect(html).not.toHaveAttribute('data-cinematic-open');
    v.rerender(true);
    expect(html.dataset.cinematicOpen).toBe('yes');
    v.unmount();
    expect(html).not.toHaveAttribute('data-cinematic-open');
  });
  it('handles a missing motion API and unregisters the legacy listener when leaving', () => {
    const original = window.matchMedia;
    try {
      window.matchMedia = undefined;
      const first = renderHook(useReducedMotion);
      expect(first.result.current).toBe(false);
      first.unmount();
      const legacy = {
        matches: true,
        addListener: vi.fn(),
        removeListener: vi.fn(),
      };
      window.matchMedia = () => legacy;
      const view = renderHook(useReducedMotion);
      expect(view.result.current).toBe(true);
      const change = legacy.addListener.mock.calls[0][0];
      act(() => change({ matches: false }));
      expect(view.result.current).toBe(false);
      view.unmount();
      expect(legacy.removeListener).toHaveBeenCalledWith(change);
    } finally {
      window.matchMedia = original;
    }
  });
  it('keeps a guest wishlist safely empty until user data is present', () => {
    const hook = renderHook(useWishlist);
    expect(hook.result.current.ids).toEqual([]);
    hook.result.current.toggle('item');
    expect(hook.result.current.has('item')).toBe(false);
    env.user = {
      wishlist: ['item'],
      hasWishlist: (id) => id === 'item',
      toggleWishlist: vi.fn(),
    };
    hook.rerender();
    expect(hook.result.current.has('item')).toBe(true);
    hook.result.current.toggle('item');
    expect(env.user.toggleWishlist).toHaveBeenCalledWith('item');
  });
  it('reports a route with its filters only after consent and stops after revocation', () => {
    const send = vi.fn();
    vi.stubGlobal('gtag', send);
    function Tracked() {
      usePageTracking();
      return <Link to="/shop?size=XL">Filtered</Link>;
    }
    const view = () => (
      <MemoryRouter initialEntries={['/discover']}>
        <Tracked />
      </MemoryRouter>
    );
    const v = render(view());
    expect(send).not.toHaveBeenCalled();
    env.allow = true;
    v.rerender(view());
    v.rerender(view());
    expect(send).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Filtered'));
    expect(send).toHaveBeenLastCalledWith(
      'event',
      'page_view',
      expect.objectContaining({ page_path: '/shop?size=XL' }),
    );
    env.allow = false;
    v.rerender(view());
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('resets horizontal scroll on mobile without losing the vertical position, then releases listeners', () => {
    const visual = new EventTarget(),
      scroll = vi.fn(),
      cancel = vi.fn();
    vi.stubGlobal('scrollX', 12);
    vi.stubGlobal('scrollY', 175);
    vi.stubGlobal('scrollTo', scroll);
    vi.stubGlobal('requestAnimationFrame', () => 91);
    vi.stubGlobal('cancelAnimationFrame', cancel);
    vi.stubGlobal('visualViewport', visual);
    document.body.scrollLeft = 3;
    document.documentElement.scrollLeft = 7;
    const v = render(
      <MemoryRouter>
        <ViewportGuard />
      </MemoryRouter>,
    );
    expect(document.documentElement.scrollLeft).toBe(0);
    expect(document.body.scrollLeft).toBe(0);
    expect(scroll).toHaveBeenCalledWith({
      left: 0,
      top: 175,
      behavior: 'auto',
    });
    visual.dispatchEvent(new Event('resize'));
    expect(scroll).toHaveBeenCalledTimes(2);
    vi.stubGlobal('scrollX', 0);
    document.body.scrollLeft = 4;
    window.dispatchEvent(new Event('orientationchange'));
    expect(document.body.scrollLeft).toBe(0);
    expect(scroll).toHaveBeenCalledTimes(2);
    v.unmount();
    expect(cancel).toHaveBeenCalledWith(91);
    document.body.scrollLeft = 8;
    visual.dispatchEvent(new Event('resize'));
    expect(document.body.scrollLeft).toBe(8);
  });
  it('retains keyboard focus while dialog controls are temporarily disabled and returns it after dismissal', () => {
    const view = (open) => (
      <>
        <button>Launch</button>
        <Modal open={open} onClose={vi.fn()} title="Details" />
      </>
    );
    const v = render(view(false));
    const launch = screen.getByText('Launch');
    launch.focus();
    v.rerender(view(true));
    const modal = screen.getByRole('dialog');
    screen.getByRole('button', { name: 'Close' }).disabled = true;
    launch.focus();
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(false);
    expect(modal).toHaveFocus();
    v.rerender(view(false));
    expect(launch).toHaveFocus();
  });
  it.each([
    ['ar', 'English', 'en'],
    ['en', 'العربية', 'ar'],
  ])('shows the %s footer even without lazy intersection support', async (lang, button, target) => {
    env.lang = lang;
    const observer = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
    try {
      delete globalThis.IntersectionObserver;
      const send = vi.fn();
      vi.stubGlobal('gtag', send);
      env.allow = true;
      function Shell() {
        usePageTracking();
        return <DeferredFooter />;
      }
      render(
        <MemoryRouter>
          <CommerceProvider>
            <Shell />
          </CommerceProvider>
        </MemoryRouter>,
      );
      const footer = await screen.findByRole('contentinfo');
      fireEvent.click(screen.getByRole('button', { name: button }));
      expect(env.choose).toHaveBeenCalledWith(target);
      fireEvent.click(
        screen.getByRole('button', {
          name: lang === 'ar' ? 'إعدادات الكوكيز' : 'Cookie settings',
        }),
      );
      expect(env.cookies).toHaveBeenCalledOnce();
      const outbound = footer.querySelectorAll('.s2-footer__social a')[lang === 'ar' ? 0 : 1];
      outbound.addEventListener('click', (e) => e.preventDefault());
      fireEvent.click(outbound);
      expect(send).toHaveBeenCalledWith('event', 'outbound_social', {
        source: 'footer',
        network: outbound.getAttribute('aria-label'),
      });
    } finally {
      if (observer) Object.defineProperty(globalThis, 'IntersectionObserver', observer);
    }
  });
});
describe('Price and catalog contracts', () => {
  it('applies the exact LYD calculation under a versioned policy and refuses superseded terms', async () => {
    const view = renderHook(useCommerce, { wrapper: CommerceProvider });
    await waitFor(() => expect(view.result.current.rateStatus).toBe('ready'));
    const terms = { version: 7, rate: 8, deliveryLyd: 2000, freeUsd: 7000 };
    act(() => {
      view.result.current.acceptPolicy(terms);
      view.result.current.setCurrency('LYD');
    });
    expect(view.result.current.convert('10.25', 'USD')).toBe(82);
    expect(view.result.current.format('10.25', 'ar', 'USD')).toContain('82');
    expect(view.result.current.format('10.27', 'en', 'USD')).toContain('82.16');
    expect(() => view.result.current.acceptPolicy({ ...terms, version: 6 })).toThrow(
      'outdated_policy',
    );
    for (const change of [
      { deliveryLyd: 0 },
      { freeUsd: 1 },
      { version: 0 },
      { rate: Infinity },
      { rate: '9' },
      { rate: 0 },
    ])
      expect(() => view.result.current.acceptPolicy({ ...terms, ...change })).toThrow(
        'unsupported_store_terms',
      );
    expect(view.result.current.convert('10.25')).toBe(82);
  });
  it('keeps a curated cross-category choice, excludes missing entries and self, then ranks actual matches', () => {
    const seed = {
      id: 'seed',
      category: 'tops',
      price: 100,
      brand: 'sh',
      related: ['bad', 'seed', 'special'],
    };
    const entries = [
      seed,
      { id: 'special', category: 'kit' },
      { id: 'brand', brand: 'sh', category: 'kit' },
      { id: 'far', category: 'tops', price: 160 },
      { id: 'near', brand: 'sh', category: 'tops', price: 130 },
    ];
    expect(getRelatedProducts(seed, entries).map((p) => p.id)).toEqual(['special', 'near', 'far']);
    expect(getRelatedProducts(null, entries)).toEqual([]);
    expect(getRelatedProducts({ ...seed, price: 0 }, entries, 1).map((p) => p.id)).toEqual([
      'special',
    ]);
  });
});
