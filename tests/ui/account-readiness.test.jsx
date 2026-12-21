// @vitest-environment-options { "url": "https://store.example.invalid/" }
import { act, renderHook } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../../src/context/AuthContext';
import {
  getProductionReadiness,
  ReadinessProvider,
  useReadiness,
} from '../../src/context/ReadinessContext';

const adapter = vi.hoisted(() => ({
  client: vi.fn(),
  redirect: vi.fn(),
  report: vi.fn(),
}));
vi.mock('../../src/services/supabase.ts', () => ({
  getSupabase: adapter.client,
  completeAuthRedirect: adapter.redirect,
  getSupabaseConfigStatus: () => ({ configured: false }),
  authRedirectUrl: (purpose) => 'https://store.example.invalid/' + purpose,
}));
vi.mock('../../src/services/telemetry.ts', () => ({ reportClientError: adapter.report }));

const request = vi.fn();
const unavailable = () => {
  throw new Error('private browsing');
};
const dismissalKey = 'shababuna-readiness-dismissed';

beforeEach(() => {
  vi.stubGlobal('fetch', request);
  request.mockRejectedValue(new Error('unexpected request'));
  adapter.client.mockResolvedValue(null);
  adapter.redirect.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  sessionStorage.clear();
  localStorage.clear();
  history.replaceState({}, '', '/');
});

it('provides safe initial values while providers are absent', () => {
  const { result } = renderHook(() => ({ auth: useAuth(), readiness: useReadiness() }));
  expect(result.current.auth).toMatchObject({
    user: null,
    session: null,
    loading: true,
    cloudConfigured: false,
  });
  expect(result.current.readiness).toMatchObject({ state: 'ready', open: false });
  result.current.readiness.dismiss();
  expect(sessionStorage.getItem(dismissalKey)).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

describe('Production service readiness', () => {
  const mount = () => renderHook(useReadiness, { wrapper: ReadinessProvider });
  const root = document.documentElement.dataset;
  beforeEach(() => {
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_SUPABASE_URL', 'https://identity.example.invalid');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'test-public');
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'test-site');
  });

  it('skips the server check on development builds', () => {
    vi.stubEnv('PROD', false);
    vi.stubEnv('VITE_SUPABASE_URL', '');
    const { result } = mount();
    expect(result.current).toMatchObject({
      state: 'ready',
      open: false,
      readiness: { ready: true, needsServerCheck: false, missing: [] },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['http://identity.example.invalid', 'invalid address', ''])(
    'lists missing local settings and skips network requests with service URL "%s"',
    (url) => {
      vi.stubEnv('VITE_SUPABASE_URL', url);
      vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
      vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '  ');
      expect(getProductionReadiness()).toEqual({
        ready: false,
        needsServerCheck: false,
        missing: ['account_service', 'account_key', 'request_verification'],
      });
      const { result } = mount();
      expect(result.current).toMatchObject({ state: 'degraded', open: true });
      expect(request).not.toHaveBeenCalled();
    },
  );

  it('reserves the banner space on first paint then hides it when verified healthy', async () => {
    const probe = Promise.withResolvers();
    request.mockReturnValueOnce(probe.promise);
    const { result, unmount } = mount();
    expect(result.current.state).toBe('degraded');
    expect(root.sysBanner).toBe('open');
    expect(request).toHaveBeenCalledExactlyOnceWith(
      '/api/readiness',
      expect.objectContaining({
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: expect.any(AbortSignal),
      }),
    );
    await act(async () => {
      probe.resolve(Response.json({ ready: true }));
    });
    expect(result.current).toMatchObject({ state: 'ready', open: false });
    expect(root.cloudReadiness).toBe('ready');
    expect(root.sysBanner).toBe('closed');
    expect(sessionStorage.getItem(dismissalKey)).toBeNull();
    unmount();
    expect(root.cloudReadiness).toBeUndefined();
    expect(root.sysBanner).toBeUndefined();
  });

  it.each([
    ['service refused', () => Response.json({ ready: true }, { status: 503 })],
    ['failed health check', () => Response.json({ ready: false })],
    ['ambiguous status', () => Response.json({ ready: 'true' })],
    ['invalid response', () => new Response('not json')],
    [
      'offline',
      () => {
        throw new Error('offline');
      },
    ],
  ])('keeps the operational warning visible when %s', async (_case, response) => {
    request.mockImplementationOnce(async () => response());
    const { result } = mount();
    await act(async () => {});
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ state: 'degraded', open: true });
    expect(root.cloudReadiness).toBe('degraded');
    expect(root.sysBanner).toBe('open');
  });

  it('aborts a blocked request at seven seconds or immediately on navigation', async () => {
    vi.useFakeTimers();
    request.mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }),
    );
    const first = mount();
    const signal = request.mock.calls[0][1].signal;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6999);
    });
    expect(signal.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(signal.aborted).toBe(true);
    expect(first.result.current.open).toBe(true);
    first.unmount();
    const second = mount();
    const nextSignal = request.mock.calls[1][1].signal;
    expect(nextSignal.aborted).toBe(false);
    second.unmount();
    expect(nextSignal.aborted).toBe(true);
    expect(root.sysBanner).toBeUndefined();
  });

  it('only dismisses the warning for this browser session without changing health', () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '');
    const current = mount();
    act(() => current.result.current.dismiss());
    expect(root.sysBanner).toBe('closed');
    expect(root.cloudReadiness).toBe('degraded');
    expect(sessionStorage.getItem(dismissalKey)).toBe('1');
    expect(localStorage.getItem(dismissalKey)).toBeNull();
    current.unmount();
    const next = mount();
    expect(next.result.current.open).toBe(false);
    next.unmount();
    sessionStorage.clear();
    expect(mount().result.current.open).toBe(true);
  });

  it('allows temporary dismissal even with storage disabled', () => {
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', ' ');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(unavailable);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(unavailable);
    const { result, unmount } = mount();
    expect(result.current.open).toBe(true);
    act(() => result.current.dismiss());
    expect(result.current.open).toBe(false);
    unmount();
    expect(mount().result.current.open).toBe(true);
  });
});

const savedSession = 'shababuna-local-session-v1';
const hint = 'shababuna-native-session-active';
const customer = { id: 'fixture-customer' };
const saved = { user: customer };
const session = (user = customer) => Response.json({ ok: true, session: user && { user }, user });
const mountAuth = () => renderHook(useAuth, { wrapper: AuthProvider });
const readyAuth = async () => {
  const hook = mountAuth();
  await act(async () => {});
  expect(hook.result.current.loading).toBe(false);
  return hook;
};

describe('Native customer identity on service failure', () => {
  beforeEach(() => {
    history.replaceState({}, '', '/account');
  });

  it('keeps development-only saved sessions unavailable on deployed builds', async () => {
    vi.stubEnv('DEV', false);
    localStorage.setItem(savedSession, JSON.stringify(saved));
    request.mockRejectedValueOnce(new TypeError('network unavailable'));
    const { result } = await readyAuth();
    expect(result.current).toMatchObject({ user: null, session: null, cloudConfigured: false });
  });

  it('restores development sessions only when the native service is unreachable', async () => {
    vi.stubEnv('DEV', true);
    localStorage.setItem(savedSession, JSON.stringify(saved));
    request.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(session(null));
    const first = await readyAuth();
    expect(first.result.current).toMatchObject({
      user: customer,
      session: saved,
      cloudConfigured: false,
    });
    first.unmount();
    const next = await readyAuth();
    expect(next.result.current).toMatchObject({ user: null, session: null, cloudConfigured: true });
    expect(localStorage.getItem(savedSession)).toBeNull();
  });

  it.each(['null', '{bad json', '{}'])(
    'rejects unusable saved session %s during an outage',
    async (value) => {
      vi.stubEnv('DEV', true);
      localStorage.setItem(savedSession, value);
      request.mockResolvedValueOnce(new Response('not json', { status: 503 }));
      const { result } = await readyAuth();
      expect(result.current).toMatchObject({ user: null, session: null, cloudConfigured: false });
    },
  );

  it('handles blocked storage both before bootstrap and when checking for a development fallback', async () => {
    vi.stubEnv('DEV', true);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(unavailable);
    request.mockRejectedValueOnce(new Error('offline'));
    const { result } = await readyAuth();
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ user: null, session: null, cloudConfigured: false });
  });

  it('returns a safe service error for non-JSON refusals and rejects missing confirmation of credential changes', async () => {
    request
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(new Response('service refused', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ok: true, data: { user: null } }));
    const { result } = await readyAuth();
    const denied = await result.current.signIn('person@example.invalid', 'test-only');
    expect(denied.error.message).toMatch(/temporarily unavailable/);
    const unconfirmed = await result.current.updatePassword('test-only');
    expect(unconfirmed.error.message).toBe('password_update_unconfirmed');
    expect(result.current.user).toEqual(customer);
  });

  it('does not send cloud verification requests in native mode and clears the expired session on refresh', async () => {
    request.mockResolvedValueOnce(session()).mockResolvedValueOnce(session(null));
    const { result } = await readyAuth();
    await expect(result.current.resendVerification('example@example.invalid')).resolves.toEqual({
      data: {},
      error: null,
    });
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => {
      await expect(result.current.refresh()).resolves.toEqual({ user: null, session: null });
    });
    expect(result.current).toMatchObject({ user: null, session: null });
    expect(request).toHaveBeenLastCalledWith(
      '/api/customer-auth',
      expect.objectContaining({
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      }),
    );
  });

  it('does not invent a new profile or change email when the response omits the user', async () => {
    request
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const { result } = await readyAuth();
    await act(async () => {
      await expect(result.current.updateMetadata()).resolves.toMatchObject({
        data: null,
        error: expect.any(Error),
      });
      await expect(result.current.updateEmail(' Next@example.invalid ')).resolves.toMatchObject({
        data: null,
        error: expect.any(Error),
      });
    });
    expect(request.mock.calls.slice(1).map(([, options]) => JSON.parse(options.body))).toEqual([
      { action: 'metadata', metadata: {} },
      { action: 'email', email: 'next@example.invalid' },
    ]);
    expect(result.current.user).toEqual(customer);
  });

  it.each(['signIn', 'signUp'])(
    'does not fabricate a session when %s returns no account details',
    async (action) => {
      request
        .mockResolvedValueOnce(session(null))
        .mockResolvedValueOnce(Response.json({ ok: true }));
      const { result } = await readyAuth();
      await expect(
        result.current[action]('person@example.invalid', 'test-only'),
      ).resolves.toMatchObject({ data: null, error: expect.any(Error) });
      expect(result.current).toMatchObject({ session: null, user: null });
      expect(localStorage.getItem(hint)).toBeNull();
    },
  );

  it.each(['updateMetadata', 'updateEmail', 'updatePassword'])(
    'rejects %s confirmations for a different customer',
    async (action) => {
      request
        .mockResolvedValueOnce(session())
        .mockResolvedValueOnce(Response.json({ ok: true, data: { user: { id: 'other' } } }));
      const { result } = await readyAuth();
      await expect(
        result.current[action](
          action === 'updateMetadata' ? { display_name: 'Test' } : 'example@example.invalid',
        ),
      ).resolves.toMatchObject({ data: null, error: expect.any(Error) });
      expect(result.current.user).toEqual(customer);
      expect(result.current.session).toEqual(saved);
    },
  );

  it.each([
    [
      'mismatched identity',
      { ok: true, data: { user: customer, session: { user: { id: 'other' } } } },
    ],
    ['missing nested user', { ok: true, data: { user: customer, session: {} } }],
    ['empty identity', { ok: true, data: { user: { id: ' ' }, session: { user: { id: ' ' } } } }],
    ['explicit rejection', { ok: false, data: { user: customer, session: saved } }],
    ['missing confirmation', { data: { user: customer, session: saved } }],
    ['empty body', null],
  ])('rejects an invalid session with %s', async (_reason, response) => {
    request.mockResolvedValueOnce(session(null)).mockResolvedValueOnce(Response.json(response));
    const { result } = await readyAuth();
    await expect(
      result.current.signIn('customer@example.invalid', 'test-only'),
    ).resolves.toMatchObject({ data: null, error: expect.any(Error) });
    expect(result.current).toMatchObject({ user: null, session: null });
    expect(localStorage.getItem(hint)).toBeNull();
  });

  it('rejects malformed snapshots on initial load and refresh', async () => {
    const mismatched = { ok: true, user: customer, session: { user: { id: 'other' } } };
    request
      .mockResolvedValueOnce(Response.json(mismatched))
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(Response.json(mismatched));
    const { result } = await readyAuth();
    expect(result.current).toMatchObject({ user: null, session: null });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.user).toEqual(customer);
    await expect(result.current.refresh()).rejects.toThrow(/temporarily unavailable/);
    expect(result.current.user).toEqual(customer);
  });

  it('does not open an account after a non-JSON response during sign-in', async () => {
    request
      .mockResolvedValueOnce(session(null))
      .mockResolvedValueOnce(new Response('<html>maintenance</html>', { status: 200 }));
    const { result } = await readyAuth();
    await expect(
      result.current.signIn('person@example.invalid', 'test-only'),
    ).resolves.toMatchObject({ data: null, error: expect.any(Error) });
    expect(result.current).toMatchObject({ session: null, user: null });
    expect(localStorage.getItem(hint)).toBeNull();
  });
});

describe('Optional identity provider lifecycle', () => {
  const provider = () => {
    const unsubscribe = vi.fn();
    const auth = {
      getSession: vi.fn().mockResolvedValue({ data: { session: saved } }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe } } })),
      signUp: vi.fn(),
      signOut: vi.fn(),
      updateUser: vi.fn(),
      refreshSession: vi.fn(),
      mfa: {
        listFactors: vi.fn(),
        getAuthenticatorAssuranceLevel: vi.fn(),
        challengeAndVerify: vi.fn(),
      },
    };
    adapter.client.mockResolvedValue({ auth });
    return { auth, unsubscribe };
  };
  beforeEach(() => history.replaceState({}, '', '/account'));

  it.each(['/?verified=1', '/?code=fixture', '/#error=denied'])(
    'checks callbacks on %s without waiting for a pointer and reports an expired session',
    async (url) => {
      history.replaceState({}, '', url);
      const { auth } = provider();
      const expired = new Error('session no longer valid');
      auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: expired });
      const { result } = await readyAuth();
      expect(adapter.redirect).toHaveBeenCalledExactlyOnceWith({ auth });
      expect(adapter.report).toHaveBeenCalledExactlyOnceWith(expired, { source: 'auth_session' });
      expect(result.current).toMatchObject({ user: null, session: null, cloudConfigured: true });
      expect(request).not.toHaveBeenCalled();
    },
  );

  it('releases the previous subscription and ignores delayed events after changing sessions', async () => {
    const { auth, unsubscribe } = provider();
    const { result, unmount } = await readyAuth();
    const previous = auth.onAuthStateChange.mock.calls[0][0];
    const next = { id: 'next-customer' };
    auth.getSession.mockResolvedValueOnce({ data: { session: { user: next } } });
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: hint }));
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(result.current.user).toEqual(next);
    act(() => previous('SIGNED_IN', saved));
    expect(result.current.user).toEqual(next);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('avoids reading a resolved SDK after the customer leaves', async () => {
    const { auth } = provider();
    const delayed = Promise.withResolvers();
    adapter.client.mockReturnValueOnce(delayed.promise);
    const { unmount } = mountAuth();
    unmount();
    await act(async () => {
      delayed.resolve({ auth });
    });
    expect(adapter.redirect).not.toHaveBeenCalled();
    expect(auth.getSession).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('does not subscribe if the account component unmounts before the session read completes', async () => {
    const { auth } = provider();
    const delayed = Promise.withResolvers();
    auth.getSession.mockReturnValueOnce(delayed.promise);
    const { unmount } = mountAuth();
    await act(async () => {});
    expect(auth.getSession).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => {
      delayed.resolve({ data: { session: saved } });
    });
    expect(auth.onAuthStateChange).not.toHaveBeenCalled();
  });

  it('bounds registration retries and distinguishes transport failures from an empty provider message', async () => {
    vi.useFakeTimers();
    const { auth } = provider();
    const { result } = await readyAuth();
    auth.signUp
      .mockResolvedValueOnce({ error: 'fetch failed' })
      .mockResolvedValueOnce({ error: { message: 'request timeout' } })
      .mockResolvedValueOnce({ error: new Error('temporarily unavailable') })
      .mockResolvedValueOnce({ error: { message: '' } });
    const reply = result.current.signUp(' Example@example.invalid ', 'test-only', {
      account_type: 'organization',
      organization_type: 'unknown',
      display_name: '  Buyer  ',
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(auth.signUp).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(reply).resolves.toMatchObject({ error: expect.any(Error) });
    expect(auth.signUp).toHaveBeenCalledTimes(3);
    expect(auth.signUp.mock.calls[2][0]).toMatchObject({
      email: 'example@example.invalid',
      options: { data: { display_name: 'Buyer', organization_name: '', organization_type: '' } },
    });
    await expect(result.current.signUp('', 'test-only')).resolves.toMatchObject({
      error: { message: '' },
    });
    expect(auth.signUp).toHaveBeenCalledTimes(4);
    expect(request).not.toHaveBeenCalled();
  });

  it('passes credential and default-scope signout operations to the configured provider', async () => {
    const { auth } = provider();
    const { result } = await readyAuth();
    await result.current.updatePassword('fixture-password');
    await result.current.updateMetadata();
    await result.current.signOut();
    expect(auth.updateUser.mock.calls).toEqual([
      [{ password: 'fixture-password' }],
      [{ data: {} }],
    ]);
    expect(auth.signOut).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(request).not.toHaveBeenCalled();
  });

  it('propagates factor enumeration failure and accepts a valid account with no enrolled factors', async () => {
    const { auth } = provider();
    const { result } = await readyAuth();
    const aal = { currentLevel: 'aal1' };
    auth.mfa.listFactors
      .mockResolvedValueOnce({ error: new Error('factor list unavailable') })
      .mockResolvedValueOnce({ data: {} });
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: aal });
    await expect(result.current.listMfaFactors()).rejects.toThrow('factor list unavailable');
    await expect(result.current.listMfaFactors()).resolves.toEqual({ factors: [], aal });
  });

  it('keeps the original session when the provider rejects a cleared authenticator code', async () => {
    const { auth } = provider();
    const { result } = await readyAuth();
    const initialSession = result.current.session;
    auth.mfa.challengeAndVerify.mockResolvedValue({ error: new Error('missing_code') });
    await expect(result.current.verifyMfaTotp('registered', '')).rejects.toThrow('missing_code');
    expect(auth.mfa.challengeAndVerify).toHaveBeenCalledExactlyOnceWith({
      factorId: 'registered',
      code: '',
    });
    expect(auth.refreshSession).not.toHaveBeenCalled();
    expect(result.current.session).toBe(initialSession);
    expect(result.current.user).toEqual(saved.user);
    expect(request).not.toHaveBeenCalled();
  });

  it('replaces the earlier customer when the account refresh supplies a user and then loses the session', async () => {
    const { auth } = provider();
    const { result } = await readyAuth();
    const next = { id: 'next-customer' };
    auth.mfa.challengeAndVerify.mockResolvedValue({ data: { verified: true } });
    auth.refreshSession
      .mockResolvedValueOnce({ data: { user: next, session: { user: next } } })
      .mockResolvedValueOnce({ data: { session: null } });
    await act(async () => {
      await result.current.verifyMfaTotp('fixture', '12-34 56 7');
    });
    expect(auth.mfa.challengeAndVerify).toHaveBeenCalledWith({
      factorId: 'fixture',
      code: '123456',
    });
    expect(result.current.user).toEqual(next);
    await act(async () => {
      await result.current.verifyMfaTotp('fixture', '654321');
    });
    expect(result.current).toMatchObject({ user: null, session: null });
  });
});

it('honors a successful sign-in while the first anonymous session lookup is pending', async () => {
  const prior = Promise.withResolvers();
  request
    .mockReturnValueOnce(prior.promise)
    .mockResolvedValueOnce(Response.json({ ok: true, data: { user: customer, session: saved } }));
  const { result } = await readyAuth();
  await act(async () => {
    window.dispatchEvent(new Event('pointerdown'));
  });
  expect(result.current.loading).toBe(false);
  await act(async () => {
    await result.current.signIn('person@example.invalid', 'test-only');
  });
  expect(result.current.user).toEqual(customer);
  await act(async () => {
    prior.resolve(session(null));
  });
  expect(result.current.user).toEqual(customer);
});

it('ignores a delayed failed bootstrap after registration even if a development session is available', async () => {
  vi.stubEnv('DEV', true);
  history.replaceState({}, '', '/account');
  const prior = Promise.withResolvers();
  request
    .mockReturnValueOnce(prior.promise)
    .mockResolvedValueOnce(
      Response.json({ ok: true, data: { user: customer, session: saved } }, { status: 201 }),
    );
  const { result } = mountAuth();
  await act(async () => {});
  expect(result.current.loading).toBe(true);
  await act(async () => {
    await result.current.signUp('person@example.invalid', 'test-only');
  });
  expect(result.current).toMatchObject({ user: customer, loading: false });
  localStorage.setItem(savedSession, JSON.stringify({ user: { id: 'old' } }));
  await act(async () => {
    prior.reject(new Error('offline'));
  });
  expect(result.current).toMatchObject({ user: customer, session: saved, loading: false });
});

it('does not restore an earlier customer when refresh completes after sign-out', async () => {
  history.replaceState({}, '', '/account');
  const oldRead = Promise.withResolvers();
  request
    .mockResolvedValueOnce(session())
    .mockReturnValueOnce(oldRead.promise)
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const { result } = await readyAuth();
  const pending = result.current.refresh();
  await act(async () => {});
  await act(async () => {
    await result.current.signOut();
  });
  expect(result.current.user).toBeNull();
  oldRead.resolve(session());
  await expect(pending).rejects.toThrow(/temporarily unavailable/);
  expect(result.current).toMatchObject({ user: null, session: null, loading: false });
});

it('does not clear a newer account when an older sign-out finishes late', async () => {
  history.replaceState({}, '', '/account');
  const previous = Promise.withResolvers();
  const next = { id: 'another-customer' };
  request
    .mockResolvedValueOnce(session())
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce(session(next));
  const { result } = await readyAuth();
  const pending = result.current.signOut();
  await act(async () => {});
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: hint }));
  });
  expect(result.current.user).toEqual(next);
  previous.resolve(Response.json({ ok: true }));
  await expect(pending).resolves.toMatchObject({ error: expect.any(Error) });
  expect(result.current).toMatchObject({ user: next, loading: false });
});
