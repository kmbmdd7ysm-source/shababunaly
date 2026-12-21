import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi, expect } from 'vitest';
import { UserDataProvider, useUserData } from '../../src/context/UserDataContext';
import { STORAGE_KEYS } from '../../src/config';
import { readScoped, writeScoped } from '../../src/services/sync/storage';
import { checkpointKey } from '../../src/services/sync/resolveChanges';
import { enqueueMutation, queueRead } from '../../src/services/sync/offlineQueue';

const state = vi.hoisted(() => ({}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => state.auth }));
vi.mock('../../src/context/CartContext', () => ({ useCart: () => state.cart }));
vi.mock('../../src/context/CompareContext', () => ({ useCompare: () => state.compare }));
const owner = 'test-owner';
const profile = {
  displayName: 'Private buyer',
  avatar_url: 'data:image/private',
  avatarUrl: 'private-preview',
};
const wrapper = UserDataProvider;
const mount = () => renderHook(useUserData, { wrapper });
const tick = async (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const saved = (fields = {}) => Response.json({ state: { user_id: owner, version: 3, ...fields } });
const failed = () => Response.json({ error: 'offline' }, { status: 503 });
const send = (scope, type, payload, messageId = crypto.randomUUID()) =>
  act(() =>
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: '__bc__:shababuna-user-data-channel',
        newValue: JSON.stringify({ messageId, originTabId: 'test-peer', scope, type, payload }),
      }),
    ),
  );
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('BroadcastChannel', undefined);
  state.online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  state.auth = { loading: false, user: { id: owner }, signOut: vi.fn() };
  state.cart = { items: [], replaceItems: vi.fn() };
  state.compare = { ids: [], replace: vi.fn() };
  state.writes = [];
  state.fetch = vi.fn(async (path, init) => {
    if (path !== '/api/customer-state') throw new Error('unexpected call');
    const body = init.body ? JSON.parse(init.body) : null;
    if (body) state.writes.push(body);
    return saved(body?.action === 'state' ? body.state : { profile, wishlist: [{ id: 'saved' }] });
  });
  vi.stubGlobal('fetch', state.fetch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

test('provider-free consumers have inert actions and cannot mutate a real customer', async () => {
  const { result } = renderHook(useUserData);
  const api = result.current;
  api.toggleWishlist('item');
  api.recordViewed('item');
  expect(api.hasWishlist('item')).toBe(false);
  expect(api.wishlist).toEqual([]);
  expect(await api.saveProfile(profile)).toEqual(profile);
  api.clearNotices();
  api.clearPersonalization();
  api.clearAuthenticatedState();
  await api.flush();
  await api.retrySync();
  expect(state.fetch).not.toHaveBeenCalled();
  expect(localStorage).toHaveLength(0);
});

test('guest and owner cross-tab events stay compartmentalized, deduplicate, cap recent views and revoke only an active account', async () => {
  state.auth.user = null;
  const hook = mount();
  const { result } = hook;
  send(owner, 'wishlist', ['private']);
  expect(result.current.wishlist).toEqual([]);
  send('guest', 'wishlist', ['local'], 'message-1');
  send('guest', 'wishlist', ['duplicate'], 'message-1');
  send(
    'guest',
    'recent',
    Array.from({ length: 30 }, (_, i) => 'product-' + i),
  );
  send('guest', 'auth-signout', null);
  expect(state.auth.signOut).not.toHaveBeenCalled();
  expect(result.current.wishlist).toEqual(['local']);
  expect(result.current.recentlyViewed).toHaveLength(24);
  expect(result.current.hasWishlist('local')).toBe(true);
  act(() => result.current.toggleWishlist('local'));
  expect(result.current.wishlist).toEqual([]);
  act(() => result.current.recordViewed('product-5'));
  expect(result.current.recentlyViewed.slice(0, 2)).toEqual(['product-5', 'product-0']);
  await act(async () => {
    await result.current.saveProfile(profile);
    await result.current.retrySync();
    await result.current.flush();
  });
  expect(state.fetch).not.toHaveBeenCalled();
  act(() => window.dispatchEvent(new Event('offline')));
  expect(result.current.status).toBe('local');
  act(() => result.current.clearPersonalization());
  expect(result.current.recentlyViewed).toEqual([]);
  act(() => result.current.clearAuthenticatedState());
  state.auth.user = { id: owner };
  hook.rerender();
  await tick();
  expect(result.current.status).toBe('synced');
  send('guest', 'auth-signout', null);
  expect(state.auth.signOut).not.toHaveBeenCalled();
  send(owner, 'unknown', null);
  send(owner, 'wishlist', ['A', 'B']);
  send(owner, 'recent', ['B']);
  send(owner, 'auth-signout', null);
  expect(state.auth.signOut).toHaveBeenCalledOnce();
  expect(result.current.wishlist).toEqual(['A', 'B']);
  expect(result.current.recentlyViewed).toEqual(['B']);
});

test('offline state queues one owner snapshot without the avatar, then retry removes only superseded state and retains unrelated mutations', async () => {
  const { result } = mount();
  await tick();
  expect(result.current.profile).toEqual(profile);
  expect(result.current.hasWishlist('saved')).toBe(true);
  expect(readScoped(checkpointKey, owner, null)).not.toHaveProperty('profile');
  state.online.mockReturnValue(false);
  act(() => window.dispatchEvent(new Event('offline')));
  expect(result.current.status).toBe('offline');
  act(() => result.current.toggleWishlist('offline-choice'));
  await tick(749);
  expect(queueRead(owner)).toHaveLength(0);
  await tick(1);
  const snapshot = queueRead(owner)[0];
  expect(snapshot).toMatchObject({ userId: owner, type: 'state' });
  expect(snapshot.payload.preferences).toEqual({ displayName: 'Private buyer' });
  expect(snapshot.payload.wishlist[0].id).toBe('offline-choice');
  enqueueMutation(owner, { id: 'not-state', type: 'address' });
  enqueueMutation(owner, { id: 'different', userId: 'someone-else', type: 'state' });
  enqueueMutation('other', { id: 'other-state', type: 'state' });
  state.online.mockReturnValue(true);
  act(() => window.dispatchEvent(new Event('online')));
  await tick();
  expect(result.current.status).toBe('synced');
  expect(queueRead(owner).map((v) => v.id)).toEqual(['not-state', 'different']);
  expect(queueRead('other')).toHaveLength(1);
  expect(result.current.wishlist).toContain('offline-choice');
  expect(
    state.fetch.mock.calls.every(
      ([path, init]) =>
        path === '/api/customer-state' &&
        init.headers['X-Shababuna-Account'] === owner &&
        init.cache === 'no-store',
    ),
  ).toBe(true);
  act(() => result.current.clearNotices());
  expect(result.current.notices).toEqual([]);
});

test.each([true, false])(
  'a failed initial fetch and failed retry report connectivity, then recover without overwriting another identity (%s)',
  async (online) => {
    state.online.mockReturnValue(online);
    state.fetch
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(saved({ profile }))
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(failed());
    const { result } = mount();
    await tick();
    const status = online ? 'error' : 'offline';
    expect(result.current.status).toBe(status);
    await act(async () => {
      await expect(result.current.retrySync()).rejects.toThrow('offline');
    });
    expect(result.current.status).toBe(status);
    act(() => window.dispatchEvent(new Event('online')));
    await tick();
    expect(result.current.status).toBe(status);
    state.online.mockReturnValue(true);
    await act(async () => {
      await result.current.retrySync();
    });
    expect(result.current.status).toBe('synced');
    expect(result.current.wishlist).toContain('saved');
  },
);

test('a delayed owner retry cannot clobber a newer wishlist and a superseded write cannot roll back the acknowledged revision', async () => {
  const { result } = mount();
  await tick();
  let resolveRead;
  state.fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveRead = resolve;
      }),
  );
  let retry;
  act(() => {
    retry = result.current.retrySync();
  });
  act(() => result.current.toggleWishlist('newer'));
  await act(async () => {
    resolveRead(saved({ wishlist: ['remote'] }));
    await retry;
  });
  expect(result.current.wishlist).toContain('newer');
  let resolvePost;
  state.fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePost = resolve;
      }),
  );
  let old;
  act(() => {
    old = result.current.flush();
  });
  await act(async () => {
    await result.current.flush();
  });
  const current = readScoped(checkpointKey, owner, null);
  await act(async () => {
    resolvePost(saved({ version: 1 }));
    await old;
  });
  expect(readScoped(checkpointKey, owner, null)).toEqual(current);
  expect(result.current.status).toBe('synced');
});

test('a suspended retry preserves the local edit made while its write is pending and honors account clearing', async () => {
  const { result } = mount();
  await tick();
  let finish;
  state.fetch.mockResolvedValueOnce(saved({ wishlist: ['remote-only'] })).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  let pending;
  act(() => {
    pending = result.current.retrySync();
  });
  await tick();
  act(() => result.current.toggleWishlist('just-changed'));
  await act(async () => {
    finish(saved());
    await pending;
  });
  expect(result.current.wishlist).toContain('just-changed');
  expect(result.current.wishlist).not.toContain('remote-only');
  state.fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => {
    pending = result.current.retrySync();
  });
  act(() => result.current.clearAuthenticatedState());
  await act(async () => {
    finish(saved({ wishlist: ['foreign'] }));
    await pending;
  });
  await act(async () => {
    await result.current.retrySync();
    await result.current.flush();
  });
  expect(result.current.wishlist).toEqual([]);
  expect(result.current.profile).toEqual({});
  expect(readScoped(checkpointKey, owner, null)).toBeNull();
});

test('background save failures queue a retry while a late failure after signout is ignored', async () => {
  state.fetch.mockResolvedValueOnce(saved()).mockResolvedValueOnce(failed());
  const { result } = mount();
  await tick();
  expect(result.current.status).toBe('synced');
  expect(result.current.profile).toEqual({});
  state.fetch.mockResolvedValueOnce(failed());
  await tick(750);
  expect(result.current.status).toBe('error');
  expect(queueRead(owner)).toHaveLength(1);
  let reject;
  state.fetch.mockImplementationOnce(
    () =>
      new Promise((_resolve, _reject) => {
        reject = _reject;
      }),
  );
  act(() => result.current.toggleWishlist('unsynced'));
  await tick(750);
  act(() => result.current.clearAuthenticatedState());
  await act(async () => reject(new Error('stale failure')));
  expect(queueRead(owner)).toHaveLength(1);
  expect(result.current.wishlist).toEqual([]);
});

test('a stale base version merges the server update but does not send the profile avatar in the state write', async () => {
  writeScoped(STORAGE_KEYS.wishlist, owner, [{ id: 'local' }]);
  const { result } = mount();
  await tick();
  state.fetch
    .mockResolvedValueOnce(Response.json({ error: 'state_conflict' }, { status: 409 }))
    .mockResolvedValueOnce(saved({ version: 12, wishlist: ['remote'] }));
  await act(async () => {
    await result.current.flush();
  });
  expect(result.current.wishlist).toContain('remote');
  const write = state.writes.at(-1).state;
  expect(write).toMatchObject({ version: 13, baseVersion: 12 });
  expect(write.preferences).not.toHaveProperty('avatarUrl');
  expect(write.preferences).not.toHaveProperty('avatar_url');
});

test('signing out with a rejected pending read suppresses stale errors and does not write an old account', async () => {
  let reject;
  state.fetch.mockImplementationOnce(
    () =>
      new Promise((_resolve, _reject) => {
        reject = _reject;
      }),
  );
  const { result, rerender } = mount();
  state.auth.user = null;
  rerender();
  await act(async () => reject(new Error('delayed error')));
  expect(result.current.status).toBe('local');
  expect(state.writes).toEqual([]);
});
