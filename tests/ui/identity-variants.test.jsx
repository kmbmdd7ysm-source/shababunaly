import { act, cleanup, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MfaSecurityPanel from '../../src/components/account/MfaSecurityPanel';
import { STORAGE_KEYS } from '../../src/config';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { UserDataProvider, useUserData } from '../../src/context/UserDataContext';
import AccountPage from '../../src/pages/AccountPage';
import { queueRead } from '../../src/services/sync/offlineQueue';
import { checkpointKey } from '../../src/services/sync/resolveChanges';
import { readScoped, scopeKey } from '../../src/services/sync/storage';

const identity = vi.hoisted(() => ({ user: null }));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: identity.user, loading: false, cloudConfigured: false }),
}));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ currency: 'USD', countryCode: 'LY' }),
}));

const owner = 'local-shopper';
const customer = (state = {}) => Response.json({ state: { user_id: owner, ...state } });
const advance = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const mount = () => renderHook(useUserData, { wrapper: UserDataProvider });

beforeEach(() => {
  identity.user = { id: owner };
  localStorage.clear();
  vi.stubGlobal('BroadcastChannel', undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Owner-scoped data synchronization', () => {
  let request;
  let online;
  beforeEach(() => {
    vi.useFakeTimers();
    online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    request = vi.fn(async (path, init) => {
      if (path !== '/api/customer-state' || init.headers['X-Shababuna-Account'] !== owner)
        throw new Error('Unexpected account request');
      if (init.method === 'GET')
        return customer({ version: 4, profile: null, wishlist: ['saved'] });
      const { state } = JSON.parse(init.body);
      return customer({ version: state.version });
    });
    vi.stubGlobal('fetch', request);
  });

  it('keeps guest edits usable when storage is full and publishes the whole list after recovery', () => {
    identity.user = null;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    });
    const { result } = mount();
    act(() => result.current.toggleWishlist('ball'));
    expect(result.current.wishlist).toEqual(['ball']);
    expect(localStorage.getItem(scopeKey(STORAGE_KEYS.wishlist, null))).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
    act(() => result.current.toggleWishlist('shoe'));
    expect(readScoped(STORAGE_KEYS.wishlist, null, []).map((row) => row.id)).toEqual([
      'shoe',
      'ball',
    ]);
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps a profile edit made while the initial profile is still loading', async () => {
    const read = Promise.withResolvers();
    request
      .mockImplementationOnce(() => customer({ version: 1 }))
      .mockImplementationOnce(() => read.promise)
      .mockImplementationOnce(() => customer({ profile: { displayName: 'New name' } }));
    const { result } = mount();
    await advance();
    await act(async () => {
      await result.current.saveProfile({ displayName: 'New name' });
    });
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({
      action: 'profile',
      profile: { displayName: 'New name' },
    });
    await act(async () =>
      read.resolve(customer({ profile: { displayName: 'Old name', preferredSize: 'M' } })),
    );
    await advance();
    expect(result.current.profile).toEqual({ displayName: 'New name', preferredSize: 'M' });
    expect(result.current.status).toBe('synced');
    expect(JSON.stringify(readScoped(checkpointKey, owner, null))).not.toContain('New name');
  });

  it('keeps guest state local when a pending initial write fails after sign-out', async () => {
    const write = Promise.withResolvers();
    request
      .mockImplementationOnce(() => customer({ version: 1, wishlist: ['private'] }))
      .mockImplementationOnce(() => customer({ profile: { displayName: 'Owner' } }))
      .mockImplementationOnce(() => write.promise);
    const { result, rerender } = mount();
    await advance();
    expect(request.mock.calls[2][1].method).toBe('POST');
    identity.user = null;
    rerender();
    await act(async () => write.reject(new Error('offline')));
    expect(result.current.status).toBe('local');
    expect(result.current.profile).toEqual({});
    expect(result.current.wishlist).toEqual([]);
    expect(queueRead(null)).toEqual([]);
    expect(readScoped(checkpointKey, owner, null)).toBeNull();
  });

  it('queues a failed in-flight save under the original owner if connectivity drops', async () => {
    const { result } = mount();
    await advance();
    expect(result.current.profile).toEqual({});
    expect(result.current.status).toBe('synced');
    const save = Promise.withResolvers();
    request.mockImplementationOnce(() => save.promise);
    act(() => result.current.toggleWishlist('shoe'));
    await advance(750);
    expect(result.current.status).toBe('syncing');
    expect(request).toHaveBeenLastCalledWith(
      '/api/customer-state',
      expect.objectContaining({ method: 'POST' }),
    );
    online.mockReturnValue(false);
    await act(async () => save.reject(new TypeError('Connection interrupted')));
    expect(result.current.status).toBe('offline');
    expect(queueRead(owner)).toMatchObject([
      { userId: owner, type: 'state', payload: { wishlist: [{ id: 'shoe' }, { id: 'saved' }] } },
    ]);
    expect(queueRead(null)).toEqual([]);
    online.mockReturnValue(true);
    await act(async () => result.current.retrySync());
    expect(result.current.status).toBe('synced');
    expect(result.current.hasWishlist('shoe')).toBe(true);
    expect(queueRead(owner)).toEqual([]);
  });

  it('discards a retry failure after sign-out without surfacing it in guest state', async () => {
    const view = mount();
    await advance();
    expect(view.result.current.wishlist).toEqual(['saved']);
    const retryRead = Promise.withResolvers();
    request.mockImplementationOnce(() => retryRead.promise);
    let pending;
    act(() => {
      pending = view.result.current.retrySync();
    });
    expect(view.result.current.status).toBe('syncing');
    identity.user = null;
    view.rerender();
    await act(async () => {
      retryRead.reject(new TypeError('Previous account unavailable'));
      await pending;
    });
    expect(view.result.current.status).toBe('local');
    expect(view.result.current.wishlist).toEqual([]);
    expect(queueRead(null)).toHaveLength(0);
    expect(queueRead(owner)).toHaveLength(0);
  });

  it.each([
    ['initial load', 'success'],
    ['initial load', 'failure'],
    ['initial load', 'state_conflict'],
    ['initial read', 'success'],
    ['conflict read', 'success'],
    ['manual retry', 'success'],
  ])('ignores a late %s (%s) after a newer reconnect succeeds', async (phase, outcome) => {
    const previous = Promise.withResolvers();
    const profile = { displayName: 'Local shopper' };
    const oldRead = () => customer({ version: 4, wishlist: ['old'] });
    const conflict = () => Response.json({ error: 'state_conflict' }, { status: 409 });
    const delayedRead = phase === 'initial read' || phase === 'conflict read';
    const firstRead = () => {
      if (phase === 'initial read') return previous.promise;
      return phase === 'manual retry' ? customer({ version: 2 }) : oldRead();
    };
    request.mockImplementationOnce(firstRead).mockImplementationOnce(() => customer({ profile }));
    if (phase === 'initial load') request.mockImplementationOnce(() => previous.promise);
    if (phase === 'conflict read')
      request.mockImplementationOnce(conflict).mockImplementationOnce(() => previous.promise);
    const { result } = mount();
    await advance();
    let pending;
    if (phase === 'manual retry') {
      request.mockImplementationOnce(oldRead).mockImplementationOnce(() => previous.promise);
      act(() => {
        pending = result.current.retrySync();
      });
      await advance();
    }
    expect(result.current.status).toBe('syncing');
    expect(request).toHaveBeenLastCalledWith(
      '/api/customer-state',
      expect.objectContaining({ method: delayedRead ? 'GET' : 'POST' }),
    );

    // A connection event starts a second read while the first request is pending.
    request.mockImplementationOnce(() => customer({ version: 8, wishlist: ['current'] }));
    act(() => window.dispatchEvent(new Event('online')));
    await advance();
    expect(result.current.wishlist).toEqual(['current']);
    expect(result.current.status).toBe('synced');

    const callsAfterReconnect = request.mock.calls.length;
    await act(async () => {
      if (outcome === 'failure') previous.reject(new TypeError('Earlier connection lost'));
      else if (outcome === 'state_conflict') previous.resolve(conflict());
      else previous.resolve(delayedRead ? oldRead() : customer({ version: 5 }));
      await pending;
    });
    expect(request).toHaveBeenCalledTimes(callsAfterReconnect);
    expect(result.current.status).toBe('synced');
    expect(result.current.wishlist).toEqual(['current']);
    expect(result.current.profile).toEqual(profile);
    expect(readScoped(checkpointKey, owner, null)).toMatchObject({
      version: 9,
      wishlist: [{ id: 'current' }],
    });
    expect(queueRead(owner)).toEqual([]);

    // The next edit must still be persisted, both locally and on the server.
    const sent = request.mock.calls.length;
    act(() => result.current.toggleWishlist('later'));
    await advance(749);
    expect(request).toHaveBeenCalledTimes(sent);
    await advance(1);
    const local = readScoped(STORAGE_KEYS.wishlist, owner, []);
    expect(local.map((entry) => entry.id)).toEqual(['later', 'current']);
    expect(request).toHaveBeenCalledTimes(sent + 1);
    const [url, init] = request.mock.calls.at(-1);
    expect(url).toBe('/api/customer-state');
    expect(init.method).toBe('POST');
    expect(init.headers['X-Shababuna-Account']).toBe(owner);
    expect(JSON.parse(init.body)).toMatchObject({
      action: 'state',
      state: { baseVersion: 9, version: 10, wishlist: local },
    });
    expect(result.current.status).toBe('synced');
  });
});

it('does not request private orders or addresses for a legacy local profile without an owner ID', async () => {
  // A legacy development profile can supply metadata without a usable account ID.
  identity.user = { email: 'previous@example.invalid' };
  const network = vi.fn(async () => Response.json({}, { status: 503 }));
  vi.stubGlobal('fetch', network);
  render(
    <MemoryRouter initialEntries={['/account?section=addresses']}>
      <LanguageProvider>
        <UserDataProvider>
          <AccountPage />
        </UserDataProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByRole('heading', { name: 'No saved addresses' })).toBeVisible();
  expect(network).not.toHaveBeenCalled();
});

const english = (text) => text.en;
const button = (name) => screen.getByRole('button', { name });
function panel(methods) {
  render(<MfaSecurityPanel auth={{ cloudConfigured: true, ...methods }} pick={english} />);
  return userEvent.setup();
}

describe('Authenticator provider responses', () => {
  it('reports unavailable enrollment when the connected provider has no MFA methods', async () => {
    const user = panel({});
    await user.click(await screen.findByRole('button', { name: 'Add authenticator' }));
    expect(screen.getByRole('alert')).toHaveTextContent('MFA unavailable');
    expect(screen.getByText('AAL1')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(button('Add authenticator')).toBeEnabled();
  });

  it('accepts a level-only result and leaves enrollment available after cancellation', async () => {
    const user = panel({
      listMfaFactors: async () => ({ aal: { currentLevel: 'aal2' } }),
      enrollMfaTotp: async () => {
        throw new DOMException('', 'AbortError');
      },
    });
    expect(await screen.findByText('AAL2')).toBeVisible();
    expect(screen.queryByRole('article')).toBeNull();
    await user.click(button('Add authenticator'));
    expect(screen.getByRole('alert')).toHaveTextContent('AbortError');
    expect(button('Add authenticator')).toBeEnabled();
    expect(screen.getByText('AAL2')).toBeVisible();
  });

  it('allows cancellation when a provider returns a partial pending authenticator record', async () => {
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal('confirm', confirm);
    const remove = vi.fn();
    const user = panel({
      listMfaFactors: async () => ({ factors: [{ status: 'unverified' }] }),
      unenrollMfaFactor: remove,
    });
    const row = within(await screen.findByRole('article'));
    expect(row.getByText('unverified')).toBeVisible();
    await user.click(row.getByRole('button', { name: 'Remove' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(row.getByText('Authenticator')).toBeVisible();
    expect(screen.getByText('AAL1')).toBeVisible();
  });

  it('keeps an unnamed authenticator visible after a failed confirmed removal', async () => {
    const confirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    const remove = vi.fn().mockRejectedValue(new DOMException('', 'NetworkError'));
    const list = vi.fn().mockResolvedValue({ factors: [{ id: 'test-factor' }] });
    const user = panel({ listMfaFactors: list, unenrollMfaFactor: remove });
    const row = within(await screen.findByRole('article'));
    expect(row.getByText('Authenticator')).toBeVisible();
    await user.click(row.getByRole('button', { name: 'Remove' }));
    expect(confirm).toHaveBeenCalledWith('Remove this authenticator factor?');
    expect(remove).toHaveBeenCalledExactlyOnceWith('test-factor');
    expect(screen.getByRole('alert')).toHaveTextContent('NetworkError');
    expect(row.getByRole('button', { name: 'Remove' })).toBeEnabled();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('keeps assurance unchanged when discovery and then verification are interrupted', async () => {
    const list = vi.fn().mockRejectedValue(new DOMException('', 'TimeoutError'));
    const verify = vi.fn().mockRejectedValue(new DOMException('', 'AbortError'));
    const user = panel({
      listMfaFactors: list,
      enrollMfaTotp: async () => ({ id: 'pending-example' }),
      verifyMfaTotp: verify,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('TimeoutError');
    await user.click(button('Add authenticator'));
    expect(screen.queryByRole('alert')).toBeNull();
    const code = screen.getByLabelText('Six-digit code');
    await user.type(code, '123456');
    await user.click(button('Verify and enable'));
    expect(verify).toHaveBeenCalledExactlyOnceWith('pending-example', '123456');
    expect(screen.getByRole('alert')).toHaveTextContent('AbortError');
    expect(screen.getByText('AAL1')).toBeVisible();
    expect(list).toHaveBeenCalledTimes(1);
    expect(button('Verify and enable')).toBeEnabled();
    await user.click(button('Cancel'));
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
