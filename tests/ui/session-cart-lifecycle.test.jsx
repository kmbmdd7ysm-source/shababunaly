import { useLayoutEffect } from 'react';
import { renderToString } from 'react-dom/server';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/config';
import { CartProvider, useCart } from '../../src/context/CartContext';
import { CommerceProvider, useCommerce } from '../../src/context/CommerceContext';
import { CompareProvider, useCompare } from '../../src/context/CompareContext';
import { UserDataProvider, useUserData } from '../../src/context/UserDataContext';
import { checkoutOwner, snapshotCart } from '../../src/services/checkoutRecovery';
import {
  readCountryPreference,
  readCurrencyPreference,
} from '../../src/services/commercePreferences';
import { checkpointKey } from '../../src/services/sync/resolveChanges';
import { readScoped, writeScoped } from '../../src/services/sync/storage';

const auth = vi.hoisted(() => ({ user: null, loading: false }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ status: 'static', products: [] }),
}));
vi.mock('../../src/services/supabase', () => ({ getSupabase: async () => null }));

const line = (id) => ({
  id,
  key: id,
  lineId: id + '-line',
  type: 'product',
  quantity: 1,
  price: 45,
});
const saved = (owner) => readScoped(STORAGE_KEYS.cart, owner, null);
function mountCustomer() {
  return renderHook(() => ({ cart: useCart(), data: useUserData(), compare: useCompare() }), {
    wrapper: ({ children }) => (
      <CompareProvider>
        <CartProvider>
          <UserDataProvider>{children}</UserDataProvider>
        </CartProvider>
      </CompareProvider>
    ),
  });
}
afterEach(() => {
  cleanup();
  auth.user = null;
  auth.loading = false;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

it('holds a returning shopper’s receipt until their own cart has finished loading', async () => {
  auth.user = { id: 'returning' };
  writeScoped(STORAGE_KEYS.cart, 'returning', [line('jersey')]);
  writeScoped(STORAGE_KEYS.cart, 'other', [line('shoes')]);
  const { result, rerender } = renderHook(useCart, {
    reactStrictMode: true,
    wrapper: CartProvider,
  });
  await waitFor(() => expect(result.current.hydrated).toBe(true));
  const receipt = snapshotCart(result.current.items, checkoutOwner('returning'), 'request-1');
  const settle = result.current.settleCheckout;
  const order = 'SHB-20261201-0000001';

  // The original checkout finishes between two successive account loads.
  auth.user = { id: 'other' };
  rerender();
  const response = Promise.resolve(order).then((number) => settle(receipt, number));
  auth.user = { id: 'returning' };
  rerender();
  await act(async () => response);
  expect(result.current.hydrated).toBe(true);
  expect(result.current.items).toEqual([line('jersey')]);
  expect(saved('returning')).toEqual([line('jersey')]);
  act(() => result.current.settleCheckout(receipt, order));
  expect(saved('returning')).toEqual([]);
  expect(saved('other')).toEqual([line('shoes')]);
});

it.each([true, false])(
  'never displays a previous cart during an account change (loading step: %s)',
  async (loading) => {
    auth.user = { id: 'previous' };
    writeScoped(STORAGE_KEYS.cart, 'previous', [line('private-jersey')]);
    writeScoped(STORAGE_KEYS.cart, 'current', [line('socks')]);
    const displayed = [];
    const { result, rerender } = renderHook(
      () => {
        const cart = useCart();
        // Observe each committed view, including the first one after the account changes.
        useLayoutEffect(() => {
          displayed.push(cart.items.map((item) => item.id));
        }, [cart]);
        return cart;
      },
      { wrapper: CartProvider },
    );
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    expect(result.current.items).toEqual([line('private-jersey')]);
    displayed.length = 0;
    if (loading) {
      auth.user = null;
      auth.loading = true;
      rerender();
      expect(result.current).toMatchObject({ hydrated: false, items: [], count: 0, subtotal: 0 });
    }
    auth.user = { id: 'current' };
    auth.loading = false;
    rerender();
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    expect(displayed.flat()).not.toContain('private-jersey');
    expect(result.current.items).toEqual([line('socks')]);
    expect(saved('previous')).toEqual([line('private-jersey')]);
  },
);

it.each(['GET', 'POST'])(
  'preserves edits made during the initial account %s through the next save',
  async (phase) => {
    const id = 'slow-account';
    auth.user = { id };
    const initial = { version: 5, cart: [line('jersey')] };
    writeScoped(STORAGE_KEYS.cart, id, initial.cart);
    writeScoped(checkpointKey, id, initial);
    const release = Promise.withResolvers();
    const writes = [];
    const api = vi.fn(async (_, options) => {
      if (options.method === phase) await release.promise;
      if (options.method === 'GET') return Response.json({ state: { ...initial, user_id: id } });
      const { state } = JSON.parse(options.body);
      writes.push(state);
      return Response.json({ state: { ...state, user_id: id } });
    });
    vi.stubGlobal('fetch', api);
    const { result } = mountCustomer();
    await waitFor(() => {
      expect(result.current.cart.hydrated).toBe(true);
      expect(api.mock.calls.some(([, options]) => options.method === phase)).toBe(true);
    });
    act(() => {
      result.current.cart.removeItem('jersey');
      result.current.cart.addItem(line('cap'));
      result.current.data.toggleWishlist('shoes');
      result.current.data.recordViewed('shorts');
      result.current.compare.toggle('bag');
    });
    expect(saved(id)).toMatchObject([{ id: 'cap' }]);
    await act(async () => release.resolve());
    await waitFor(() => expect(result.current.data.status).toBe('synced'));
    expect(result.current.cart.items).toMatchObject([{ id: 'cap' }]);
    expect(saved(id)).toMatchObject([{ id: 'cap' }]);
    expect(result.current.data.wishlist).toEqual(['shoes']);
    expect(result.current.data.recentlyViewed).toEqual(['shorts']);
    expect(result.current.compare.ids).toEqual(['bag']);
    await act(async () => result.current.data.flush());
    expect(writes.at(-1)).toMatchObject({
      cart: [{ id: 'cap' }],
      wishlist: [{ id: 'shoes' }],
      recentlyViewed: [{ id: 'shorts' }],
      compare: [{ id: 'bag' }],
    });
  },
);

it.each(['retry', 'conflict'])(
  'keeps a remote purchase out of the cart after editing favorites during a %s',
  async (phase) => {
    const id = 'second-device';
    auth.user = { id };
    let remote = { cart: [line('jersey')], version: 1, user_id: id };
    const pending = Promise.withResolvers();
    const posting = Promise.withResolvers();
    let delay = false;
    vi.stubGlobal('fetch', async (_, options) => {
      if (options.method === 'GET') return Response.json({ state: remote });
      const { state } = JSON.parse(options.body);
      if (state.baseVersion !== remote.version)
        return Response.json({ error: 'state_conflict' }, { status: 409 });
      if (delay) {
        posting.resolve();
        await pending.promise;
      }
      remote = { ...state, user_id: id };
      return Response.json({ state: remote });
    });
    const { result } = mountCustomer();
    await waitFor(() => expect(result.current.data.status).toBe('synced'));
    expect(result.current.cart.count).toBe(1);

    // Another device checks out before this tab can send its next edit.
    remote = { ...remote, version: remote.version + 1, cart: [] };
    delay = true;
    let saving;
    await act(async () => {
      saving = phase === 'retry' ? result.current.data.retrySync() : result.current.data.flush();
      await posting.promise;
    });
    act(() => result.current.data.toggleWishlist('cap'));
    await act(async () => {
      pending.resolve();
      await saving;
    });
    expect(remote.cart).toEqual([]);
    await act(async () => result.current.data.flush());
    expect(remote.wishlist).toMatchObject([{ id: 'cap' }]);
    expect(remote.cart).toEqual([]);
    expect(result.current.cart.items).toEqual([]);
    expect(saved(id)).toEqual([]);
  },
);

it('recovers from a failed read without restoring an item bought on another device', async () => {
  const id = 'reconnecting';
  auth.user = { id };
  const cart = [line('jersey')];
  writeScoped(STORAGE_KEYS.cart, id, cart);
  writeScoped(checkpointKey, id, { version: 4, cart });
  const api = vi.fn(async () =>
    Response.json({ error: 'customer_state_unavailable' }, { status: 503 }),
  );
  vi.stubGlobal('fetch', api);
  const { result } = mountCustomer();
  await waitFor(() => expect(result.current.data.status).toBe('error'));
  act(() => result.current.cart.addItem(line('cap')));
  expect(result.current.cart.count).toBe(2);
  const added = result.current.cart.items.find((item) => item.id === 'cap');
  api.mockImplementation(async (_, options) => {
    const state =
      options.method === 'GET' ? { version: 5, cart: [] } : JSON.parse(options.body).state;
    return Response.json({ state: { ...state, user_id: id } });
  });
  await act(async () => result.current.data.retrySync());
  expect(result.current.data.status).toBe('synced');
  expect(result.current.cart.items).toMatchObject([added]);
  expect(saved(id)).toMatchObject([added]);
  const post = api.mock.calls.find(([, options]) => options.method === 'POST');
  expect(JSON.parse(post[1].body).state).toMatchObject({ baseVersion: 5, cart: [added] });
});

it('waits for interaction without a route and cancels a pending guest location hint on exit', async () => {
  vi.stubGlobal('location', undefined);
  const geo = Promise.withResolvers();
  const fetch = vi.fn(() => geo.promise);
  vi.stubGlobal('fetch', fetch);
  const { result, unmount } = renderHook(useCommerce, { wrapper: CommerceProvider });
  await waitFor(() => expect(result.current.rateStatus).toBe('fallback'));
  expect(fetch).not.toHaveBeenCalled();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
  window.dispatchEvent(new Event('pointerdown'));
  expect(fetch).toHaveBeenCalledTimes(1);
  const [path, { signal }] = fetch.mock.calls[0];
  expect(path).toBe('/api/geo');
  expect(signal.aborted).toBe(false);
  unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => geo.resolve(Response.json({ country: 'LY' })));
  expect(readCountryPreference(null)).toBe('US');
  expect(readCurrencyPreference(null)).toBe('USD');
});

it('rejects price rendering outside the commerce provider', () => {
  function Price() {
    return useCommerce().format(45);
  }
  expect(() => renderToString(<Price />)).toThrow(
    'useCommerce must be used inside CommerceProvider',
  );
});

it('keeps comparisons added on a second device while a cart edit is pending', async () => {
  const id = 'compare-reconnect';
  auth.user = { id };
  const first = { id: 'jersey', updatedAt: '2026-01-01T00:00:00Z' };
  const second = { id: 'socks', updatedAt: '2026-01-02T00:00:00Z' };
  let remote = { compare: [first], version: 1, user_id: id };
  const write = Promise.withResolvers();
  const release = Promise.withResolvers();
  let reconnect = false;
  vi.stubGlobal('fetch', async (_, options) => {
    if (options.method === 'GET') return Response.json({ state: remote });
    if (reconnect) {
      write.resolve();
      await release.promise;
    }
    const { state } = JSON.parse(options.body);
    remote = { ...state, user_id: id };
    return Response.json({ state: remote });
  });
  const { result } = mountCustomer();
  await waitFor(() => expect(result.current.data.status).toBe('synced'));
  expect(result.current.compare.ids).toEqual(['jersey']);
  remote = { ...remote, compare: [first, second], version: remote.version + 1 };
  reconnect = true;
  let saving;
  await act(async () => {
    saving = result.current.data.retrySync();
    await write.promise;
  });
  act(() => result.current.cart.addItem(line('cap')));
  await act(async () => {
    release.resolve();
    await saving;
  });
  expect(result.current.compare.ids.toSorted()).toEqual(['jersey', 'socks']);
  await act(async () => result.current.data.flush());
  expect(remote.compare.map((entry) => entry.id).toSorted()).toEqual(['jersey', 'socks']);
  expect(remote.cart).toMatchObject([{ id: 'cap' }]);
});
