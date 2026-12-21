import {
  render,
  screen,
  within,
  fireEvent,
  waitFor,
  act,
  renderHook,
} from '@testing-library/react';
import { vi, it, beforeEach, afterEach, expect } from 'vitest';
import { Suspense, useState } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { CommerceProvider, useCommerce } from '../../src/context/CommerceContext';
import {
  readCountryPreference,
  readCurrencyPreference,
  readPendingCommercePreference,
  writeCountryPreference,
  writeCurrencyPreference,
} from '../../src/services/commercePreferences';
import { STORAGE_KEYS } from '../../src/config';
import CountrySelect from '../../src/components/common/CountrySelect';
import MainHeader from '../../src/components/layout/MainHeader';

const data = vi.hoisted(() => ({
  auth: { user: null },
  cart: { count: 3, openDrawer: vi.fn() },
  stock: [],
  get: vi.fn(),
  save: vi.fn(),
  rate: vi.fn(),
  rates: vi.fn(),
  geo: vi.fn(),
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => data.auth }));
vi.mock('../../src/context/CartContext', () => ({ useCart: () => data.cart }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ readyToShipProducts: () => data.stock, products: [] }),
}));
vi.mock('../../src/context/UserDataContext', () => ({
  useUserData: () => ({ wishlist: ['top', 'bag'] }),
}));
vi.mock('../../src/services/commerceSettings', () => ({
  fetchUsdToLydRate: data.rate,
  fetchPublicShippingRates: data.rates,
}));
const key = (node, key, extra = {}) => fireEvent.keyDown(node, { key, ...extra });
const type = (node, value) => fireEvent.change(node, { target: { value } });
const button = (name, root = screen) => root.getByRole('button', { name });
const click = (name, root) => fireEvent.click(button(name, root));
const response = (country) => new Response(JSON.stringify({ country }), { status: 200 });
function pending() {
  let finish;
  const promise = new Promise((resolve) => {
    finish = resolve;
  });
  return { resolve: finish, promise };
}
const tick = async (ms) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
beforeEach(() => {
  localStorage.clear();
  data.auth = { user: null };
  data.stock = [];
  data.get.mockResolvedValue({});
  data.save.mockResolvedValue({});
  data.rate.mockResolvedValue(8);
  data.rates.mockResolvedValue({ US: 25, TN: 6 });
  data.geo.mockImplementation(() => Promise.resolve(response('US')));
  vi.stubGlobal('fetch', async (url, options) => {
    if (url === '/api/geo') return data.geo(url, options);
    if (url !== '/api/customer-state') throw new Error('Unexpected request: ' + url);
    const userId = options.headers['X-Shababuna-Account'];
    const profile =
      options.method === 'GET'
        ? await data.get(userId)
        : await data.save(userId, JSON.parse(options.body));
    return new Response(JSON.stringify({ state: { user_id: userId, profile } }));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.cinematicOpen;
});
const commerce = () => renderHook(() => useCommerce(), { wrapper: CommerceProvider });
it('finishes syncing for a new customer without a saved cloud profile', async () => {
  data.auth = { user: { id: 'new' } };
  data.get.mockResolvedValueOnce(null);
  const { result } = commerce();
  await waitFor(() => expect(result.current.rateReady).toBe(true));
  expect(result.current.preferenceStatus).toBe('local');
  expect(data.save).not.toHaveBeenCalled();
});
it('never lets late IP geolocation override an account delivery preference', async () => {
  data.auth = { user: { id: 'away' } };
  const geo = pending();
  data.geo.mockReturnValueOnce(geo.promise);
  data.get.mockResolvedValueOnce({ preferred_currency: 'USD', preferred_country: 'TN' });
  const { result } = commerce();
  fireEvent.pointerDown(document);
  await waitFor(() => expect(result.current.countryCode).toBe('TN'));
  expect(data.geo).toHaveBeenCalledTimes(1);
  await act(async () => geo.resolve(response('LY')));
  expect(result.current.countryCode).toBe('TN');
  expect(result.current.currency).toBe('USD');
  expect(readCountryPreference('away')).toBe('TN');
});
it('keeps a completed profile load from reporting an unconfirmed edit as synchronized', async () => {
  vi.useFakeTimers();
  data.auth = { user: { id: 'member' } };
  const profile = pending();
  data.get.mockReturnValueOnce(profile.promise);
  const { result } = commerce();
  act(() => result.current.setCurrency('LYD'));
  await act(async () => profile.resolve({ preferred_currency: 'USD', preferred_country: 'TN' }));
  expect(result.current.currency).toBe('LYD');
  expect(result.current.countryCode).toBe('TN');
  expect(result.current.preferenceStatus).toBe('syncing');
  await tick(805);
  expect(data.save).toHaveBeenCalledWith('member', {
    action: 'preferences',
    preferences: { preferredCurrency: 'LYD' },
  });
  expect(result.current.preferenceStatus).toBe('synced');
});
it('does not let a late preference save from a previous user change the current account status', async () => {
  vi.useFakeTimers();
  const save = pending();
  data.save.mockReturnValueOnce(save.promise);
  data.auth = { user: { id: 'alice' } };
  const { result, rerender } = commerce();
  await tick(1);
  act(() => result.current.setCountryCode('TN'));
  await tick(810);
  expect(data.save).toHaveBeenCalledTimes(1);
  data.auth = { user: null };
  rerender();
  expect(result.current.preferenceStatus).toBe('local');
  await act(async () => save.resolve({ preferredCountry: 'TN' }));
  expect(result.current.preferenceStatus).toBe('local');
  expect(result.current.countryCode).toBe('US');
});

it('coalesces country and currency into the same settings request without rewriting profile details', async () => {
  vi.useFakeTimers();
  data.auth = { user: { id: 'buyer' } };
  data.get.mockResolvedValueOnce({
    full_name: 'Buyer',
    preferred_currency: 'USD',
    preferred_country: 'US',
  });
  const { result } = commerce();
  await tick(5);
  act(() => {
    result.current.setCurrency('LYD');
    result.current.setCountryCode('LY');
  });
  await tick(850);
  expect(data.save).toHaveBeenCalledTimes(1);
  expect(data.save).toHaveBeenCalledWith('buyer', {
    action: 'preferences',
    preferences: { preferredCurrency: 'LYD', preferredCountry: 'LY' },
  });
});
it('resumes an offline country change on reconnection, without sending unrelated preferences', async () => {
  vi.useFakeTimers();
  data.auth = { user: { id: 'buyer' } };
  const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
  const { result } = commerce();
  await tick(10);
  act(() => result.current.setCountryCode('EG'));
  expect(result.current.preferenceStatus).toBe('offline');
  expect(readPendingCommercePreference('buyer')).toMatchObject({ preferredCountry: 'EG' });
  expect(data.save).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  fireEvent(window, new Event('online'));
  await tick(900);
  expect(data.save).toHaveBeenCalledWith('buyer', {
    action: 'preferences',
    preferences: { preferredCountry: 'EG' },
  });
  expect(readPendingCommercePreference('buyer')).toBeNull();
  expect(result.current.preferenceStatus).toBe('synced');
});
it('keeps offline choices after reopening and syncs exactly those fields when online again', async () => {
  vi.useFakeTimers();
  data.auth = { user: { id: 'buyer' } };
  const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
  data.get.mockResolvedValue({ preferred_currency: 'USD', preferred_country: 'TN' });
  const first = commerce();
  await tick(10);
  act(() => first.result.current.setCurrency('LYD'));
  first.unmount();
  const { result } = commerce();
  await tick(10);
  expect(result.current.currency).toBe('LYD');
  expect(result.current.countryCode).toBe('TN');
  online.mockReturnValue(true);
  fireEvent(window, new Event('online'));
  await tick(810);
  expect(data.save).toHaveBeenCalledWith('buyer', {
    action: 'preferences',
    preferences: { preferredCurrency: 'LYD' },
  });
  expect(readPendingCommercePreference('buyer')).toBeNull();
});

it('retries a failed account read without uploading guessed local defaults on reconnection', async () => {
  data.auth = { user: { id: 'offline' } };
  data.get
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ preferred_currency: 'LYD', preferred_country: 'LY' });
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { result } = commerce();
  await waitFor(() => expect(result.current.preferenceStatus).toBe('offline'));
  online.mockReturnValue(true);
  fireEvent(window, new Event('online'));
  await waitFor(() => expect(result.current.preferenceStatus).toBe('synced'));
  expect(result.current.countryCode).toBe('LY');
  expect(result.current.currency).toBe('LYD');
  expect(data.save).not.toHaveBeenCalled();
});
it('serializes cloud edits so that late completion cannot undo the newest preference', async () => {
  vi.useFakeTimers();
  data.auth = { user: { id: 'visitor' } };
  const first = pending();
  data.save.mockReturnValueOnce(first.promise);
  const { result } = commerce();
  await tick(5);
  act(() => result.current.setCountryCode('LY'));
  await tick(805);
  expect(data.save).toHaveBeenCalledTimes(1);
  act(() => result.current.setCountryCode('TN'));
  await tick(805);
  expect(data.save).toHaveBeenCalledTimes(1);
  await act(async () => first.resolve({ preferred_country: 'LY' }));
  expect(data.save).toHaveBeenLastCalledWith('visitor', {
    action: 'preferences',
    preferences: { preferredCountry: 'TN' },
  });
  expect(result.current.preferenceStatus).toBe('synced');
});
it('keeps an unsuccessful save queued and retries on reconnect', async () => {
  vi.useFakeTimers();
  data.auth = { user: { id: 'visitor' } };
  data.save.mockRejectedValueOnce(new Error('transient'));
  const { result } = commerce();
  await tick(5);
  act(() => result.current.setCurrency('LYD'));
  await tick(805);
  expect(result.current.preferenceStatus).toBe('error');
  expect(readPendingCommercePreference('visitor')).toMatchObject({ preferredCurrency: 'LYD' });
  fireEvent(window, new Event('online'));
  await tick(805);
  expect(readPendingCommercePreference('visitor')).toBeNull();
  expect(result.current.preferenceStatus).toBe('synced');
});

it('keeps USD prices fail-closed until a verified site rate is available, preserving a previous one through a brief outage', async () => {
  vi.useFakeTimers();
  data.rate
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce(8.5)
    .mockRejectedValueOnce(new Error('down'));
  const { result } = commerce();
  await tick(1);
  expect(result.current.rateStatus).toBe('fallback');
  expect(result.current.rateReady).toBe(false);
  await tick(300001);
  expect(result.current.rateStatus).toBe('ready');
  expect(result.current.usdToLydRate).toBe(8.5);
  await tick(300001);
  expect(result.current.rateStatus).toBe('stale');
  expect(result.current.rateReady).toBe(true);
  expect(result.current.usdToLydRate).toBe(8.5);
});
it('uses authoritative store terms for exact localized totals and rejects rollbacks and unsupported terms', async () => {
  const rate = pending();
  data.rate.mockReturnValueOnce(rate.promise);
  const { result } = commerce();
  const policy = { rate: 8, version: 5, deliveryLyd: 2000, freeUsd: 7000 };
  act(() => {
    result.current.setCurrency('LYD');
    result.current.acceptPolicy(policy);
  });
  await act(async () => rate.resolve(9));
  expect(result.current.convert(3.25)).toBe(26);
  expect(result.current.format(3.25)).toMatch(/26/);
  expect(result.current.format(3.27, 'ar')).toMatch(/26.16/);
  expect(() => result.current.acceptPolicy({ ...policy, version: 4 })).toThrow('outdated_policy');
  for (const bad of [
    { version: 0 },
    { version: 1.5 },
    { rate: '8' },
    { rate: 0 },
    { rate: NaN },
    { deliveryLyd: 0 },
    { freeUsd: 1 },
  ])
    expect(() => result.current.acceptPolicy({ ...policy, ...bad })).toThrow(
      'unsupported_store_terms',
    );
  expect(result.current.policyVersion).toBe(5);
  expect(result.current.usdToLydRate).toBe(8);
});
it('uses Libyan guest defaults once, while honoring a later explicit country choice', async () => {
  data.geo.mockImplementationOnce(() => Promise.resolve(response('LY')));
  const { result } = commerce();
  expect(data.geo).not.toHaveBeenCalled();
  fireEvent.touchStart(document);
  await waitFor(() => expect(result.current.currency).toBe('LYD'));
  expect(readCountryPreference(null)).toBe('LY');
  act(() => result.current.setCountryCode('TN'));
  fireEvent.pointerDown(document);
  expect(data.geo).toHaveBeenCalledTimes(1);
  expect(readCountryPreference(null)).toBe('TN');
  await waitFor(() => expect(result.current.shippingRatesStatus).toBe('ready'));
  expect(result.current.shippingRates).toMatchObject({ TN: 6 });
});
it('ignores a pending location hint after an explicit selection and clears stale shipping rates on a failed request', async () => {
  const geo = pending(),
    rates = pending();
  data.geo.mockReturnValueOnce(geo.promise);
  data.rates.mockReturnValueOnce(rates.promise).mockRejectedValueOnce(new Error('offline'));
  const { result } = commerce();
  key(document, 'ArrowDown');
  act(() => result.current.setCountryCode('EG'));
  await act(async () => {
    geo.resolve(response('LY'));
    rates.resolve({ US: 9 });
  });
  expect(result.current.currency).toBe('USD');
  expect(result.current.countryCode).toBe('EG');
  expect(result.current.shippingRatesStatus).toBe('error');
  expect(result.current.shippingRates).toEqual({});
});
it('respects scoped storage broadcasts and prevents duplicate or cross-account updates', async () => {
  writeCountryPreference(null, 'TN');
  writeCurrencyPreference(null, 'LYD');
  const { result } = commerce();
  const notify = (scope, type, payload, id) =>
    fireEvent(
      window,
      new StorageEvent('storage', {
        key: '__bc__:shababuna-commerce-channel',
        newValue: JSON.stringify({ messageId: id, originTabId: 'other', scope, type, payload }),
      }),
    );
  notify('member', 'currency', 'USD', '1');
  expect(result.current.currency).toBe('LYD');
  notify('guest', 'currency', 'USD', 2);
  expect(result.current.currency).toBe('LYD');
  notify('guest', 'currency', 'USD', '2');
  notify('guest', 'country', 'EG', '3');
  notify('guest', 'country', 'US', '3');
  expect(result.current.countryCode).toBe('EG');
  expect(result.current.currency).toBe('USD');
  key(document, 'Enter');
  expect(data.geo).not.toHaveBeenCalled();
  await waitFor(() => expect(result.current.rateReady).toBe(true));
});
function Shipping({ initial = 'LY', ...props }) {
  const [value, setValue] = useState(initial);
  return (
    <LanguageProvider>
      <form aria-label="Shipping">
        <CountrySelect
          id="shipping"
          name="destination"
          value={value}
          onChange={setValue}
          required
          {...props}
        />
      </form>
    </LanguageProvider>
  );
}
const destination = () => new FormData(screen.getByRole('form')).get('destination');
const countrySearch = () => {
  fireEvent.click(screen.getByRole('button'));
  return screen.getByRole('combobox');
};
it('normalizes the selected code, searches Arabic diacritics and restores focus after a choice', async () => {
  render(<Shipping initial=" tn " aria-invalid="true" aria-describedby="notice" />);
  expect(destination()).toBe('TN');
  const opener = button('Tunisia');
  expect(opener).toHaveAttribute('aria-invalid', 'true');
  expect(opener).toHaveAttribute('aria-describedby', 'notice');
  const search = countrySearch();
  await waitFor(() => expect(search).toHaveFocus());
  expect(document.documentElement).toHaveClass('country-picker-open');
  type(search, 'مِصْر');
  expect(screen.getByRole('option', { name: /Egypt/ })).toHaveAttribute('tabindex', '0');
  key(search, 'Enter');
  expect(destination()).toBe('EG');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.documentElement).not.toHaveClass('country-picker-open');
  await waitFor(() => expect(opener).toHaveFocus());
});
it('wraps country navigation, respects Home and End and gives an exact country code priority', () => {
  render(<Shipping />);
  const search = countrySearch();
  type(search, 'in');
  const options = screen.getAllByRole('option');
  expect(options[0]).toHaveTextContent('India');
  expect(options.length).toBeGreaterThan(1);
  const active = () => document.getElementById(search.getAttribute('aria-activedescendant'));
  key(search, 'Home');
  expect(active()).toBe(options[0]);
  key(search, 'ArrowUp');
  expect(active()).toBe(options.at(-1));
  key(search, 'ArrowDown');
  expect(active()).toBe(options[0]);
  key(search, 'End');
  expect(active()).toBe(options.at(-1));
  key(search, 'Enter');
  expect(destination()).toBe('IN');
});
it('chooses from Arabic search results by pointer or space and handles an empty result list', () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  render(<Shipping />);
  let search = countrySearch();
  type(search, 'nothing-matching');
  expect(screen.getByText('لا توجد دول مطابقة')).toBeVisible();
  key(search, 'Enter');
  expect(destination()).toBe('LY');
  type(search, 'Tunisia');
  const tunisia = screen.getByRole('option', { name: /تونس/ });
  fireEvent.mouseEnter(tunisia);
  fireEvent.mouseDown(tunisia);
  fireEvent.click(tunisia);
  expect(destination()).toBe('TN');
  search = countrySearch();
  type(search, 'canada');
  const canada = screen.getByRole('option', { name: /كندا/ });
  key(canada, 'Tab');
  expect(destination()).toBe('TN');
  expect(screen.getByRole('dialog')).toBeVisible();
  key(canada, ' ');
  expect(destination()).toBe('CA');
});
it('supports cancellation by Escape, backdrop or close and disables reopening when locked', () => {
  const { rerender } = render(<Shipping />);
  const search = countrySearch();
  type(search, 'India');
  key(search, 'Escape');
  expect(destination()).toBe('LY');
  const reopened = countrySearch();
  expect(reopened).toHaveValue('');
  fireEvent.mouseDown(reopened);
  expect(screen.getByRole('dialog')).toBeVisible();
  fireEvent.mouseDown(screen.getByRole('dialog').parentElement);
  expect(screen.queryByRole('dialog')).toBeNull();
  countrySearch();
  click('Close country picker');
  expect(destination()).toBe('LY');
  rerender(<Shipping disabled />);
  expect(button('Libya')).toBeDisabled();
});
function CurrentRoute() {
  const loc = useLocation();
  return <output data-testid="route">{loc.pathname + loc.search}</output>;
}
async function header() {
  writeCountryPreference(null, 'LY');
  render(
    <MemoryRouter>
      <LanguageProvider>
        <CommerceProvider>
          <MainHeader />
          <CurrentRoute />
        </CommerceProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
  await act(async () => {});
}
const route = () => screen.getByTestId('route').textContent;
it.each(['menu', 'search'])(
  'leaves Tab available to the loading view while the open %s is suspended',
  async (panel) => {
    const loading = pending();
    function Waiting() {
      throw loading.promise;
    }
    const view = (suspend) => (
      <MemoryRouter>
        <LanguageProvider>
          <CommerceProvider>
            <Suspense fallback={<button>Cancel loading</button>}>
              <MainHeader />
              {suspend && <Waiting />}
            </Suspense>
            <CurrentRoute />
          </CommerceProvider>
        </LanguageProvider>
      </MemoryRouter>
    );
    const { rerender, unmount } = render(view(false));
    click('Open ' + panel);
    const overlay =
      panel === 'search'
        ? await screen.findByRole('dialog')
        : document.getElementById('s2-mobile-menu');
    await waitFor(() => expect(overlay).toContainElement(document.activeElement));
    rerender(view(true));
    const fallback = button('Cancel loading');
    fallback.focus();
    expect(overlay).not.toBeVisible();
    expect(key(fallback, 'Tab')).toBe(true);
    expect(key(fallback, 'Tab', { shiftKey: true })).toBe(true);
    expect(fallback).toHaveFocus();
    expect(route()).toBe('/');
    unmount();
    expect(document.body).not.toHaveClass('scroll-locked');
  },
);
it('shows current bag and favorite totals, opens the drawer, and navigates to account', async () => {
  await header();
  expect(screen.getByRole('link', { name: 'Favorites, 2' })).toHaveAttribute('href', '/favorites');
  click('Bag, 3 items');
  expect(data.cart.openDrawer).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('link', { name: 'Account' }));
  expect(route()).toBe('/account');
});
it('keeps unavailable stock shortcuts out of the desktop menu and supports mouse and keyboard dismissal', async () => {
  await header();
  const shop = screen.getByRole('link', { name: 'Shop' });
  fireEvent.mouseEnter(shop.parentElement);
  expect(screen.getByRole('link', { name: 'Trending now' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Ready to Ship' })).toBeNull();
  fireEvent.mouseLeave(shop.parentElement);
  expect(screen.queryByText('Start here')).toBeNull();
  act(() => shop.focus());
  expect(screen.getByText('Start here')).toBeVisible();
  key(shop, 'Escape');
  expect(screen.queryByText('Start here')).toBeNull();
  fireEvent.mouseEnter(shop.parentElement);
  fireEvent.click(screen.getByRole('link', { name: 'Accessories' }));
  expect(route()).toBe('/shop/accessories');
});
it('opens the ready-to-ship shortcut when qualifying stock exists and hides the menu after navigation', async () => {
  data.stock = [{ sku: 'verified' }];
  await header();
  const shop = screen.getByRole('link', { name: 'Shop' });
  fireEvent.mouseEnter(shop.parentElement);
  fireEvent.click(screen.getByRole('link', { name: 'Ready to Ship' }));
  expect(route()).toBe('/shop/ready-to-ship');
  expect(screen.queryByText('Start here')).toBeNull();
});
it('switches display currency and language independently, then dismisses by Escape or outside interaction', async () => {
  await header();
  click('Language and currency');
  const group = screen.getByRole('group', { name: 'Language and currency' });
  fireEvent.mouseDown(group);
  const picker = within(group).getByRole('combobox');
  type(picker, 'LYD');
  expect(readCurrencyPreference(null)).toBe('LYD');
  click(/Language/, within(group));
  expect(document.documentElement.dir).toBe('rtl');
  expect(picker).toHaveValue('LYD');
  key(document, 'Escape');
  expect(group).not.toBeInTheDocument();
  click('اللغة والعملة');
  fireEvent.touchStart(document.body);
  expect(screen.queryByRole('group', { name: 'اللغة والعملة' })).toBeNull();
});
it('keeps keyboard navigation inside the mobile menu, restores focus and closes on a destination', async () => {
  await header();
  const trigger = button('Open menu');
  fireEvent.click(trigger);
  const menu = document.getElementById(trigger.getAttribute('aria-controls') || 's2-mobile-menu');
  const first = menu.querySelector('a');
  const last = button('العربية', within(menu));
  await waitFor(() => expect(first).toHaveFocus());
  key(first, 'Tab', { shiftKey: true });
  expect(last).toHaveFocus();
  key(last, 'Tab');
  expect(first).toHaveFocus();
  key(document, 'Escape');
  await waitFor(() => expect(trigger).toHaveFocus());
  for (const [name, path] of [
    ['Track order', '/order-tracking'],
    ['Help', '/help'],
    ['Favorites', '/favorites'],
    ['Sign in', '/account'],
    ['Custom', '/customize'],
  ]) {
    click('Open menu');
    fireEvent.click(within(menu).getAllByRole('link', { name })[0]);
    expect(route()).toBe(path);
    expect(menu).toHaveAttribute('aria-hidden', 'true');
  }
  click('Open menu');
  click('Close menu');
  expect(menu).toHaveAttribute('aria-hidden', 'true');
});
it('reacts to scrolling a cinematic page and mounts search only on demand', async () => {
  document.documentElement.dataset.cinematicOpen = 'yes';
  await header();
  const banner = screen.getByRole('banner');
  expect(banner).toHaveAttribute('data-solid', 'no');
  vi.stubGlobal('scrollY', 60);
  fireEvent.scroll(window);
  fireEvent.scroll(window);
  await waitFor(() => expect(banner).toHaveAttribute('data-solid', 'yes'));
  expect(screen.queryByRole('dialog')).toBeNull();
  click('Open search');
  const dialog = await screen.findByRole('dialog');
  click('Close search', within(dialog));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
});
