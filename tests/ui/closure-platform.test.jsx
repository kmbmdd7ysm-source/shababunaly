import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AppErrorBoundary from '../../src/components/errors/AppErrorBoundary.tsx';
import PwaPrompt from '../../src/components/pwa/PwaPrompt.tsx';
import {
  __resetPwaStateForTests,
  applyPwaUpdate,
  onPwaEvent,
  promptInstall,
  registerPwa,
} from '../../src/utils/registerPwa.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('analytics consent and checkout reporting', () => {
  const sessionKey = 'shababuna-commerce-session';
  const providerScripts = 'script[data-shababuna-analytics], script[data-shababuna-heatmap]';

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_GA_MEASUREMENT_ID', ' G-fixture ');
    vi.stubEnv('VITE_CLARITY_PROJECT_ID', ' fixture/test ');
    for (const key of ['dataLayer', 'gtag', 'clarity', 'ga-disable-G-fixture']) {
      vi.stubGlobal(key, undefined);
    }
    // An HTML document without a browsing context cannot download provider scripts.
    vi.stubGlobal('document', document.implementation.createHTMLDocument('Test store'));
  });

  afterEach(() => {
    sessionStorage.removeItem(sessionKey);
  });

  test('skips provider scripts with missing IDs and tolerates revocation before either loads', async () => {
    vi.stubEnv('VITE_GA_MEASUREMENT_ID', undefined);
    vi.stubEnv('VITE_CLARITY_PROJECT_ID', undefined);
    const { initAnalytics, initHeatmap, revokeAnalyticsConsent } =
      await import('../../src/utils/analytics.ts');
    initAnalytics(true);
    initHeatmap(true);
    revokeAnalyticsConsent();
    expect(document.querySelectorAll('script')).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
    expect(window.clarity).toBeUndefined();
    expect(window['ga-disable-']).toBeUndefined();
  });

  test('bounds data sent to analytics and excludes unsupported nested values', async () => {
    const { sanitizePayload } = await import('../../src/utils/analytics.ts');
    expect(sanitizePayload()).toEqual({});
    const sanitized = sanitizePayload({
      label: 'a'.repeat(120),
      notes: Array(12).fill('buyer@example.test'),
      order: { customer: 'Private' },
      phone: 'Private',
      coupon: null,
    });
    expect(JSON.parse(JSON.stringify(sanitized))).toEqual({
      label: 'a'.repeat(100),
      notes: Array(10).fill('[email]'),
    });
  });

  test('loads providers once after consent, masks inputs and removes both scripts on revocation', async () => {
    const { initAnalytics, initHeatmap, revokeAnalyticsConsent, trackEvent } =
      await import('../../src/utils/analytics.ts');
    initAnalytics(false);
    initHeatmap(false);
    trackEvent('before_consent');
    expect(document.querySelectorAll(providerScripts)).toHaveLength(0);
    expect(window.gtag).toBeUndefined();
    expect(window.clarity).toBeUndefined();

    initAnalytics(true);
    initHeatmap(true);
    initAnalytics(true);
    initHeatmap(true);

    const scripts = [...document.querySelectorAll(providerScripts)];
    expect(scripts.map((script) => script.src)).toEqual([
      'https://www.googletagmanager.com/gtag/js?id=G-fixture',
      'https://www.clarity.ms/tag/fixture%2Ftest',
    ]);
    expect(scripts.every((script) => script.async)).toBe(true);
    expect(window.dataLayer).toEqual([
      ['js', expect.any(Date)],
      [
        'config',
        'G-fixture',
        {
          send_page_view: false,
          anonymize_ip: true,
          allow_google_signals: false,
        },
      ],
    ]);
    expect(window.clarity.q).toEqual([
      ['consent', true],
      ['set', 'mask-inputs', 'true'],
    ]);

    trackEvent('view_cart');
    expect(window.dataLayer.at(-1)).toEqual(['event', 'view_cart', {}]);
    expect(window.clarity.q.at(-1)).toEqual(['event', 'view_cart']);
    revokeAnalyticsConsent();
    trackEvent('after_revocation');
    expect(document.querySelectorAll(providerScripts)).toHaveLength(0);
    expect(window['ga-disable-G-fixture']).toBe(true);
    expect(window.clarity.q.at(-1)).toEqual(['consent', false]);
    expect(window.dataLayer).toHaveLength(3);
  });

  test('preserves existing providers and deduplicates by sanitized payload for 350 ms', async () => {
    const { initAnalytics, initHeatmap, trackEvent, trackPage } =
      await import('../../src/utils/analytics.ts');
    const gtag = vi.fn();
    const clarity = vi.fn();
    const queue = [['existing']];
    vi.stubGlobal('dataLayer', queue);
    vi.stubGlobal('gtag', gtag);
    vi.stubGlobal('clarity', clarity);
    initAnalytics(true);
    initHeatmap(true);
    expect(window.dataLayer).toBe(queue);
    expect(clarity).toHaveBeenCalledWith('consent', true);
    const now = vi.spyOn(Date, 'now').mockReturnValue(2000);
    const payload = { label: 'one@example.test', count: 2, coupon: null, address: 'private' };
    trackEvent('cart', payload);
    now.mockReturnValue(2349);
    trackEvent('cart', { ...payload, label: 'two@example.test' });
    trackEvent('cart', { ...payload, count: 3 });
    now.mockReturnValue(2350);
    trackEvent('cart', payload);
    expect(gtag.mock.calls.filter(([kind]) => kind === 'event')).toEqual([
      ['event', 'cart', { label: '[email]', count: 2 }],
      ['event', 'cart', { label: '[email]', count: 3 }],
      ['event', 'cart', { label: '[email]', count: 2 }],
    ]);
    trackPage('/shop');
    expect(gtag).toHaveBeenLastCalledWith('event', 'page_view', {
      page_path: '/shop',
      page_title: 'Test store',
    });
  });

  test('reuses the checkout session, increments event IDs and falls back only on failed requests', async () => {
    sessionStorage.setItem(sessionKey, 'checkout-fixture');
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockRejectedValueOnce(new TypeError('offline'));
    vi.stubGlobal('fetch', fetch);
    const { initAnalytics, trackCommerceEvent } = await import('../../src/utils/analytics.ts');
    initAnalytics(true);
    await trackCommerceEvent('begin');
    expect(window.dataLayer).toHaveLength(2);
    const params = {
      checkout_reference: 'ref-A',
      value: 18,
      currency: 'USD',
      payment_method: 'card',
      stage: 'review',
      items: ['item', 'buyer@example.test'],
      shipping_quote_required: false,
      email: 'buyer@example.test',
    };
    await trackCommerceEvent('confirm', params);
    await trackCommerceEvent('confirm', params);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenCalledWith(
      '/api/commerce-event',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const bodies = fetch.mock.calls.map(([, options]) => JSON.parse(options.body));
    expect(bodies[0]).toEqual({ eventName: 'begin', sourceEventId: 'checkout-fixture:begin:1' });
    expect(bodies[1]).toEqual({
      eventName: 'confirm',
      sourceEventId: 'checkout-fixture:confirm:2',
      checkoutReference: 'ref-A',
      valueUsd: 18,
      currency: 'USD',
      paymentMethod: 'card',
      stage: 'review',
      items: ['item', '[email]'],
      shippingQuoteRequired: false,
    });
    expect(bodies[2]).toEqual({ ...bodies[1], sourceEventId: 'checkout-fixture:confirm:3' });
    expect(window.dataLayer.slice(2)).toEqual(
      bodies
        .slice(1)
        .map(({ sourceEventId }) => [
          'event',
          'confirm',
          expect.objectContaining({ source_event_id: sourceEventId, offline: true }),
        ]),
    );
    expect(JSON.stringify(window.dataLayer)).not.toContain('buyer@example.test');
  });

  test('creates a persistent session without randomUUID and keeps the same ID after module reload', async () => {
    vi.stubGlobal('crypto', {});
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetch);
    const first = await import('../../src/utils/analytics.ts');
    await first.trackCommerceEvent('browse');
    const session = sessionStorage.getItem(sessionKey);
    expect(session).toMatch(/^\d+-[a-z0-9]+$/);
    vi.resetModules();
    const second = await import('../../src/utils/analytics.ts');
    await second.trackCommerceEvent('cart');
    expect(fetch.mock.calls.map(([, options]) => JSON.parse(options.body).sourceEventId)).toEqual([
      session + ':browse:1',
      session + ':cart:1',
    ]);
  });

  test('uses a memory session when storage is blocked and respects consent on a failed upload', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage disabled', 'SecurityError');
    });
    const fetch = vi.fn().mockRejectedValue(new TypeError('offline'));
    vi.stubGlobal('fetch', fetch);
    const gtag = vi.fn();
    vi.stubGlobal('gtag', gtag);
    const { trackCommerceEvent } = await import('../../src/utils/analytics.ts');
    await trackCommerceEvent('cart');
    const { sourceEventId } = JSON.parse(fetch.mock.calls[0][1].body);
    expect(sourceEventId).toMatch(/^\d+-memory:cart:1$/);
    expect(gtag).not.toHaveBeenCalled();
  });
});

describe('review build marker', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('__SHABABUNA_BUILD__', undefined);
    vi.stubEnv('VITE_SHOW_BUILD_MARKER', '1');
    vi.stubEnv('VITE_BUILD_BRANCH', 'review');
    vi.stubEnv('VITE_BUILD_SHA', 'abcdef0123456789');
    vi.stubEnv('VITE_BUILD_TIME', '2025-01-01T00:00:00Z');
  });

  afterEach(() => {
    delete document.documentElement.dataset.buildSha;
    delete document.documentElement.dataset.buildDist;
  });

  test('uses uncached post-build metadata for both the expanded badge and browser inspection', async () => {
    const info = { distHash: 'dist-fixture', builtAt: '2025-01-01T00:00:02Z' };
    const fetch = vi.fn().mockResolvedValue(Response.json(info));
    vi.stubGlobal('fetch', fetch);
    const { default: BuildMarker } = await import('../../src/components/dev/BuildMarker.tsx');
    render(<BuildMarker />);
    const toggle = screen.getByRole('button', { name: 'REVIEW BUILD · abcdef012345' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.documentElement.dataset.buildSha).toBe('abcdef0123456789');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('dist-fixture')).toBeVisible();
    expect(screen.getByText(info.builtAt)).toBeVisible();
    expect(screen.getByText('review')).toBeVisible();
    expect(screen.getByText('abcdef0123456789')).toBeVisible();
    expect(fetch).toHaveBeenCalledWith('/build-info.json', { cache: 'no-store' });
    expect(document.documentElement.dataset.buildDist).toBe(info.distHash);
    expect(globalThis.__SHABABUNA_BUILD__).toEqual({
      branch: 'review',
      sha: 'abcdef0123456789',
      at: info.builtAt,
      dist: info.distHash,
    });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(info.distHash)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('retains the injected time when the metadata omits its time and hash', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({})));
    const { default: BuildMarker } = await import('../../src/components/dev/BuildMarker.tsx');
    render(<BuildMarker />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('unknown')).toBeVisible();
    expect(screen.getByText('2025-01-01T00:00:00Z')).toBeVisible();
    expect(document.documentElement.dataset.buildDist).toBe('unknown');
  });

  test('shows unavailable if the metadata request fails and still identifies the build', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    const { default: BuildMarker } = await import('../../src/components/dev/BuildMarker.tsx');
    render(<BuildMarker />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('unavailable')).toBeVisible();
    expect(screen.getByText('abcdef0123456789')).toBeVisible();
    expect(document.documentElement).not.toHaveAttribute('data-build-dist');
  });

  test('keeps the marker hidden and skips metadata fetch when the review flag is unset', async () => {
    for (const key of [
      'VITE_SHOW_BUILD_MARKER',
      'VITE_BUILD_SHA',
      'VITE_BUILD_TIME',
      'VITE_BUILD_BRANCH',
    ]) {
      vi.stubEnv(key, undefined);
    }
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { default: BuildMarker } = await import('../../src/components/dev/BuildMarker.tsx');
    const { container } = render(<BuildMarker />);
    expect(container).toBeEmptyDOMElement();
    expect(fetch).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.buildSha).toBe('unknown');
    expect(globalThis.__SHABABUNA_BUILD__).toMatchObject({
      sha: 'unknown',
      branch: 'unknown',
      at: 'unknown',
    });
  });
});

function CheckoutPanel({ failed }) {
  if (failed) throw new Error('Checkout unavailable for shopper@example.test');
  return <h2>Cart restored</h2>;
}

describe('render error recovery', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    vi.stubGlobal('crypto', { randomUUID: () => 'fixture-error-id' });
  });

  afterEach(() => {
    document.documentElement.removeAttribute('dir');
    document.documentElement.removeAttribute('lang');
  });

  test('matches the visible reference to the redacted report and retries with the same route key', () => {
    const panel = (failed) => (
      <AppErrorBoundary scope="checkout" resetKey="cart">
        <CheckoutPanel failed={failed} />
      </AppErrorBoundary>
    );
    const onCaughtError = vi.fn();
    const { rerender } = render(panel(true), { onCaughtError });
    expect(onCaughtError).toHaveBeenCalledTimes(1);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(alert).toHaveTextContent('Something went wrong');
    expect(alert).toHaveTextContent('Error reference: fixture-error-id');
    expect(alert).not.toHaveTextContent('shopper@example.test');
    expect(screen.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      '/api/client-error',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
      }),
    );
    const report = JSON.parse(fetch.mock.calls[0][1].body);
    expect(report).toMatchObject({
      event: 'client_error',
      message: 'Checkout unavailable for [email]',
      context: {
        source: 'checkout',
        eventId: 'fixture-error-id',
        componentStack: expect.stringContaining('CheckoutPanel'),
      },
    });

    rerender(panel(false));
    expect(screen.getByRole('alert')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Cart restored')).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['ar', 'ltr'],
    ['en', 'rtl'],
  ])('offers Arabic recovery for lang=%s dir=%s without UUID support', (lang, dir) => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
    vi.stubGlobal('crypto', {});
    const panel = (failed) => (
      <AppErrorBoundary>
        <CheckoutPanel failed={failed} />
      </AppErrorBoundary>
    );
    const { rerender } = render(panel(true), { onCaughtError: vi.fn() });
    const report = JSON.parse(fetch.mock.calls[0][1].body);
    expect(report.context.source).toBe('react_error_boundary');
    expect(report.context.eventId).toMatch(/^ERR-[A-Z0-9]+$/);
    expect(screen.getByRole('alert')).toHaveTextContent('حدث خطأ غير متوقع');
    expect(screen.getByRole('alert')).toHaveTextContent(report.context.eventId);
    expect(screen.getByRole('link', { name: 'العودة للرئيسية' })).toHaveAttribute('href', '/');
    rerender(panel(false));
    fireEvent.click(screen.getByRole('button', { name: 'حاول مرة أخرى' }));
    expect(screen.getByText('Cart restored')).toBeVisible();
  });

  test.each(['home', undefined])('clears a failed route when its key changes to %s', (nextKey) => {
    const panel = (key, failed) => (
      <AppErrorBoundary resetKey={key}>
        <CheckoutPanel failed={failed} />
      </AppErrorBoundary>
    );
    const { rerender } = render(panel('cart', true), { onCaughtError: vi.fn() });
    expect(screen.getByRole('alert')).toBeVisible();
    rerender(panel(nextKey, false));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Cart restored')).toBeVisible();
  });
});

// Isolate listeners installed by registerPwa, which normally live for the entire page.
function workerBrowser({ controlled = true, waiting = null, standalone = false } = {}) {
  const page = new EventTarget();
  const registration = Object.assign(new EventTarget(), { waiting, installing: null });
  const worker = Object.assign(new EventTarget(), {
    controller: controlled ? {} : null,
    register: vi.fn().mockResolvedValue(registration),
  });
  const reload = vi.fn();
  vi.stubEnv('DEV', false);
  vi.stubEnv('VITE_BUILD_ID', 'review 1');
  vi.stubGlobal('navigator', { serviceWorker: worker, onLine: true, standalone });
  vi.stubGlobal('matchMedia', (media) => ({ media, matches: false }));
  vi.stubGlobal('location', { pathname: '/shop', reload });
  vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
  vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page));
  const dispatch = (type, target = page) => {
    act(() => {
      target.dispatchEvent(new Event(type));
    });
  };
  const offerInstall = (outcome = 'accepted') => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: vi.fn().mockResolvedValue(undefined),
      userChoice: Promise.resolve({ outcome }),
    });
    act(() => {
      page.dispatchEvent(event);
    });
    return event;
  };
  return { worker, registration, reload, dispatch, offerInstall };
}

describe('browser installation and update flow', () => {
  afterEach(() => {
    __resetPwaStateForTests();
  });

  test('skips registration in development and on browsers without service worker support', () => {
    const { worker, offerInstall } = workerBrowser();
    vi.stubEnv('DEV', true);
    registerPwa();
    expect(worker.register).not.toHaveBeenCalled();
    vi.stubEnv('DEV', false);
    vi.stubGlobal('navigator', {});
    registerPwa();
    expect(offerInstall().defaultPrevented).toBe(false);
    expect(applyPwaUpdate()).toBe(false);
  });

  test('dismisses an offer without prompting, then installs only on a deliberate click', async () => {
    const { worker, offerInstall, dispatch } = workerBrowser();
    const observe = vi.fn();
    const unsubscribe = onPwaEvent(observe);
    render(<PwaPrompt />);
    await act(async () => registerPwa());
    expect(worker.register).toHaveBeenCalledWith('/sw.js?v=review%201', { scope: '/' });
    const first = offerInstall();
    expect(first.defaultPrevented).toBe(true);
    expect(screen.getByText('Install Shababuna for faster access.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('button', { name: 'Install' })).not.toBeInTheDocument();
    expect(first.prompt).not.toHaveBeenCalled();
    const second = offerInstall();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Install' })).not.toBeInTheDocument(),
    );
    expect(second.prompt).toHaveBeenCalledTimes(1);
    await expect(promptInstall()).resolves.toBe(false);
    dispatch('appinstalled');
    expect(observe).toHaveBeenLastCalledWith({ type: 'installed' });
    unsubscribe();
    observe.mockClear();
    offerInstall();
    dispatch('appinstalled');
    await expect(promptInstall()).resolves.toBe(false);
    expect(observe).not.toHaveBeenCalled();
  });

  test.each([
    ['accepted', true],
    ['dismissed', false],
  ])('consumes a browser choice of %s only once', async (outcome, expected) => {
    const { offerInstall } = workerBrowser();
    await act(async () => registerPwa());
    const event = offerInstall(outcome);
    await expect(promptInstall()).resolves.toBe(expected);
    await expect(promptInstall()).resolves.toBe(false);
    expect(event.prompt).toHaveBeenCalledTimes(1);
  });

  test('shows connectivity changes in standalone mode, hides installation and allows deferring a pending update', async () => {
    const waiting = { postMessage: vi.fn() };
    const { dispatch, offerInstall } = workerBrowser({ standalone: true, waiting });
    const { container } = render(<PwaPrompt />);
    expect(container).toBeEmptyDOMElement();
    await act(async () => registerPwa());
    dispatch('offline');
    offerInstall();
    expect(screen.getByText(/You are offline/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Install' })).not.toBeInTheDocument();
    dispatch('online');
    expect(screen.queryByText(/You are offline/)).not.toBeInTheDocument();
    expect(screen.getByText('A new version is ready.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(container).toBeEmptyDOMElement();
    expect(waiting.postMessage).not.toHaveBeenCalled();
  });

  test('a first install on an uncontrolled page does not advertise an update or discard page state', async () => {
    const { worker, registration, dispatch, reload } = workerBrowser({ controlled: false });
    render(<PwaPrompt />);
    await act(async () => registerPwa());
    const installing = new EventTarget();
    registration.installing = installing;
    dispatch('updatefound', registration);
    installing.state = 'installed';
    dispatch('statechange', installing);
    expect(screen.queryByRole('button', { name: 'Update' })).not.toBeInTheDocument();
    worker.controller = installing;
    dispatch('controllerchange', worker);
    expect(reload).not.toHaveBeenCalled();
  });

  test('waits for an installed update, protects focused forms and reloads once after activation', async () => {
    const { worker, registration, dispatch, reload } = workerBrowser();
    render(
      <>
        <form>
          <input aria-label="Notes" />
        </form>
        <PwaPrompt />
      </>,
    );
    await act(async () => registerPwa());
    const installing = Object.assign(new EventTarget(), {
      state: 'installing',
      postMessage: vi.fn(),
    });
    registration.installing = installing;
    dispatch('updatefound', registration);
    dispatch('statechange', installing);
    expect(screen.queryByRole('button', { name: 'Update' })).not.toBeInTheDocument();
    installing.state = 'installed';
    registration.waiting = installing;
    dispatch('statechange', installing);
    const update = screen.getByRole('button', { name: 'Update' });
    const field = screen.getByRole('textbox');
    field.focus();
    fireEvent.click(update);
    expect(installing.postMessage).not.toHaveBeenCalled();
    field.blur();
    fireEvent.click(update);
    expect(installing.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' });
    field.focus();
    dispatch('controllerchange', worker);
    expect(reload).not.toHaveBeenCalled();
    field.blur();
    dispatch('controllerchange', worker);
    dispatch('controllerchange', worker);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('reports a failed worker registration without arming an update', async () => {
    const { worker } = workerBrowser();
    vi.stubEnv('VITE_BUILD_ID', '');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    worker.register.mockRejectedValueOnce(new Error('Worker unavailable'));
    await act(async () => registerPwa());
    expect(worker.register).toHaveBeenCalledWith('/sw.js?v=dev', { scope: '/' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      message: 'Worker unavailable',
      context: { source: 'pwa_registration' },
    });
    expect(applyPwaUpdate()).toBe(false);
  });
});
