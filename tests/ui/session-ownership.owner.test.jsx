import { act, renderHook, waitFor } from '@testing-library/react';
import { it, vi, expect, beforeEach, afterEach, describe } from 'vitest';
import { AuthProvider, useAuth } from '../../src/context/AuthContext';
const deps = vi.hoisted(() => ({
  client: vi.fn(),
  complete: vi.fn(),
  error: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock('../../src/services/supabase.ts', () => ({
  getSupabase: deps.client,
  completeAuthRedirect: deps.complete,
  getSupabaseConfigStatus: () => ({}),
  authRedirectUrl: (t) => 'https://example.invalid/' + t,
}));
vi.mock('../../src/services/telemetry.ts', () => ({ reportClientError: deps.error }));
const key = 'shababuna-native-session-active';
const a = { id: 'local-customer-A' },
  b = { id: 'local-customer-B' };
const snapshot = (user) => Response.json({ ok: true, user, session: user && { user } });
const reply = (user) => Response.json({ ok: true, data: { user, session: { user } } });
const denied = (error = 'authentication_required') =>
  Response.json({ ok: false, error }, { status: 403 });
const load = () => renderHook(useAuth, { wrapper: AuthProvider });
async function ready() {
  const hook = load();
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook.result;
}
const call = async (fn) => {
  let response;
  await act(async () => {
    response = await fn();
  });
  return response;
};
beforeEach(() => {
  vi.stubGlobal('fetch', deps.fetch);
  deps.client.mockResolvedValue(null);
  deps.complete.mockResolvedValue({});
  history.replaceState({}, '', '/account');
});
afterEach(() => {
  localStorage.clear();
  history.replaceState({}, '', '/');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('Store browser session ownership under delayed responses', () => {
  it('keeps anonymous browsing free of account reads until intent and avoids duplicate initialization', async () => {
    history.replaceState({}, '', '/');
    deps.fetch.mockResolvedValueOnce(snapshot(null));
    const current = await ready();
    expect(deps.fetch).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event('lha:auth-needed'));
      window.dispatchEvent(new Event('pointerdown'));
    });
    await waitFor(() => expect(current.current.cloudConfigured).toBe(true));
    expect(deps.fetch).toHaveBeenCalledTimes(1);
    expect(deps.fetch).toHaveBeenCalledWith(
      '/api/customer-auth',
      expect.objectContaining({ method: 'GET', credentials: 'same-origin', cache: 'no-store' }),
    );
  });
  it('ignores an older bootstrap and reloads from the signed session on a second tab change', async () => {
    let resolveOld;
    deps.fetch
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce(snapshot(b))
      .mockResolvedValueOnce(snapshot(null));
    const { result } = load();
    await waitFor(() => expect(resolveOld).toBeTypeOf('function'));
    act(() => window.dispatchEvent(new StorageEvent('storage', { key })));
    await waitFor(() => expect(result.current.user).toEqual(b));
    await act(async () => {
      resolveOld(snapshot(a));
      await Promise.resolve();
    });
    expect(result.current.user).toEqual(b);
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' })));
    expect(deps.fetch).toHaveBeenCalledTimes(2);
    act(() => window.dispatchEvent(new StorageEvent('storage', { key })));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(result.current.session).toBeNull();
  });
  it('does not store the customer in local storage, clears the browser even on a failed sign-out and tolerates storage denial', async () => {
    deps.fetch
      .mockResolvedValueOnce(snapshot(null))
      .mockResolvedValueOnce(reply(a))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(reply(b));
    const result = await ready();
    const response = await call(() =>
      result.current.signUp('  HELLO@Example.invalid  ', 'local placeholder', {
        account_type: 'customer',
      }),
    );
    expect(response.data.user).toEqual(a);
    expect(JSON.parse(deps.fetch.mock.calls[1][1].body)).toMatchObject({
      email: 'hello@example.invalid',
      action: 'signup',
    });
    expect(localStorage.getItem(key)).toBeTruthy();
    expect(JSON.stringify(localStorage)).not.toMatch(/local-customer|placeholder|hello@/i);
    await call(() => result.current.signOut());
    expect(result.current.user).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    await call(() => result.current.signIn('test@example.invalid', 'local placeholder'));
    expect(result.current.user).toEqual(b);
    expect(localStorage.getItem(key)).toBeNull();
  });
  it('requires explicit confirmation for credential changes and refreshes the correct account fields', async () => {
    const updated = { ...a, email: 'new@example.invalid' };
    const edited = { ...updated, display_name: 'edited' };
    deps.fetch
      .mockResolvedValueOnce(snapshot(a))
      .mockResolvedValueOnce(Response.json({ ok: true, data: {} }))
      .mockResolvedValueOnce(reply(a))
      .mockResolvedValueOnce(reply(updated))
      .mockResolvedValueOnce(reply(edited))
      .mockResolvedValueOnce(snapshot(edited))
      .mockResolvedValueOnce(reply(a));
    const result = await ready();
    expect((await call(() => result.current.updatePassword('test only'))).error.message).toBe(
      'password_update_unconfirmed',
    );
    expect((await call(() => result.current.updatePassword('test only'))).data.user).toEqual(a);
    await call(() => result.current.updateEmail(' New@example.invalid '));
    expect(result.current.user).toEqual(updated);
    await call(() => result.current.updateMetadata({ display_name: 'edited' }));
    expect(result.current.user).toEqual(edited);
    const next = await call(() => result.current.refresh());
    expect(next.session.user).toEqual(edited);
    expect((await call(() => result.current.reset(' New@example.invalid '))).data).toMatchObject({
      manual: true,
    });
    expect(JSON.parse(deps.fetch.mock.calls.at(-1)[1].body)).toEqual({
      action: 'reset',
      email: 'new@example.invalid',
    });
  });
  it('blocks unsupported second-factor actions when the provider is absent', async () => {
    deps.fetch.mockResolvedValueOnce(snapshot(a));
    const result = await ready();
    for (const action of ['listMfaFactors', 'enrollMfaTotp', 'verifyMfaTotp', 'unenrollMfaFactor'])
      await expect(result.current[action]()).rejects.toThrow(/temporarily unavailable/);
    expect(deps.fetch).toHaveBeenCalledTimes(1);
    expect(result.current.user).toEqual(a);
  });
  it('retains the account after a denied closure and only clears the session on success', async () => {
    deps.fetch
      .mockResolvedValueOnce(snapshot(a))
      .mockResolvedValueOnce(denied())
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const result = await ready();
    await expect(result.current.deleteAccount()).rejects.toThrow('Sign in first');
    expect(result.current.user).toEqual(a);
    await call(() => result.current.deleteAccount());
    expect(result.current.user).toBeNull();
    expect(result.current.session).toBeNull();
  });
  it.each([
    ['signUp', 'email_exists', /already exists/],
    ['signIn', 'invalid_credentials', /Invalid/],
    ['updateEmail', 'invalid_email', /valid email/],
    ['updateMetadata', 'authentication_required', /Sign in/],
    ['reset', 'temporarily_unavailable', /temporarily unavailable/],
    ['updatePassword', 'weak_password', /stronger/],
  ])(
    'rejects %s on server refusal without changing another customer',
    async (action, reason, expected) => {
      deps.fetch.mockResolvedValueOnce(snapshot(a)).mockResolvedValueOnce(denied(reason));
      const result = await ready();
      expect(
        (await call(() => result.current[action]('sample@example.invalid', 'placeholder'))).error
          .message,
      ).toMatch(expected);
      expect(result.current.user).toEqual(a);
    },
  );
});
describe('Optional cloud identity adapter with isolated responses', () => {
  async function setup() {
    const unsubscribe = vi.fn();
    let update;
    const auth = {
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: a } } }),
      onAuthStateChange: vi.fn((fn) => {
        update = fn;
        return { data: { subscription: { unsubscribe } } };
      }),
      signUp: vi.fn(),
      signOut: vi.fn(),
      refreshSession: vi.fn(),
      resend: vi.fn(),
      resetPasswordForEmail: vi.fn(),
      updateUser: vi.fn(),
      signInWithPassword: vi.fn(),
      mfa: {
        listFactors: vi.fn(),
        getAuthenticatorAssuranceLevel: vi.fn(),
        unenroll: vi.fn(),
        enroll: vi.fn(),
        challengeAndVerify: vi.fn(),
      },
    };
    const sdk = { auth, rpc: vi.fn() };
    deps.client.mockResolvedValue(sdk);
    const hook = load();
    await waitFor(() => expect(hook.result.current.user).toEqual(a));
    return { auth, api: hook.result.current, sdk, update, unsubscribe, ...hook };
  }
  it('keeps an authorized session on redirect error and clears the subscription on unmount', async () => {
    deps.complete.mockResolvedValue({ error: new Error('callback unavailable') });
    const { result, update, unsubscribe, unmount } = await setup();
    expect(deps.error).toHaveBeenCalledWith(expect.any(Error), { source: 'auth_callback' });
    act(() => update('SIGNED_IN', { user: b }));
    expect(result.current.user).toEqual(b);
    act(() => update('SIGNED_OUT', null));
    expect(result.current.user).toBeNull();
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(deps.fetch).not.toHaveBeenCalled();
  });
  it('passes only approved organization fields and interprets an empty identity list as existing membership', async () => {
    const { api, auth } = await setup();
    auth.signUp
      .mockResolvedValueOnce({ data: { user: { identities: [] } } })
      .mockResolvedValueOnce({ data: { user: b } });
    const reply = await api.signUp(' TEAM@example.invalid ', 'placeholder', {
      full_name: '  Team  ',
      account_type: 'organization',
      organization_type: 'club',
      organization_name: '  Team Club ',
      admin: true,
    });
    expect(reply.error.message).toMatch(/already exists/);
    const signup = auth.signUp.mock.calls[0][0];
    expect(signup.options.data).toMatchObject({
      display_name: 'Team',
      account_type: 'organization',
      organization_name: 'Team Club',
      organization_type: 'club',
    });
    expect(signup.options.data).not.toHaveProperty('admin');
    await api.signUp('qa@example.invalid', 'placeholder', {
      account_type: 'staff',
      organization_type: 'club',
      organization_name: 'drop',
    });
    expect(auth.signUp.mock.calls[1][0].options.data).toMatchObject({
      account_type: 'customer',
      organization_type: '',
      organization_name: '',
    });
  });
  it('limits retries to temporary registration errors, without creating a parallel native session', async () => {
    const { auth, api } = await setup();
    auth.signUp
      .mockResolvedValueOnce({ error: new Error('temporary network outage') })
      .mockResolvedValueOnce({ error: new Error('invalid request') });
    const result = await api.signUp('qa@example.invalid', 'test');
    expect(result.error.message).toBe('invalid request');
    expect(auth.signUp).toHaveBeenCalledTimes(2);
    expect(deps.fetch).not.toHaveBeenCalled();
  });
  it('checks factor failures and refreshes session ownership after confirmation', async () => {
    const { auth, api, result } = await setup();
    const { mfa } = auth;
    const err = new Error('unavailable');
    mfa.listFactors.mockResolvedValue({ data: { totp: [{ id: 'sample' }] } });
    mfa.getAuthenticatorAssuranceLevel
      .mockResolvedValueOnce({ error: err })
      .mockResolvedValue({ data: { currentLevel: 'aal1' } });
    await expect(api.listMfaFactors()).rejects.toThrow('unavailable');
    expect(await api.listMfaFactors()).toMatchObject({ factors: [{ id: 'sample' }] });
    mfa.enroll.mockResolvedValueOnce({ error: err }).mockResolvedValue({ data: { id: 'sample' } });
    await expect(api.enrollMfaTotp()).rejects.toThrow('unavailable');
    expect(await api.enrollMfaTotp()).toMatchObject({ id: 'sample' });
    mfa.challengeAndVerify
      .mockResolvedValueOnce({ error: err })
      .mockResolvedValue({ data: { ok: true } });
    auth.refreshSession
      .mockResolvedValueOnce({ error: err })
      .mockResolvedValueOnce({ data: { session: { user: b } } });
    await expect(api.verifyMfaTotp('sample', '000000')).rejects.toThrow('unavailable');
    await expect(api.verifyMfaTotp('sample', '000000')).rejects.toThrow('unavailable');
    expect(result.current.user).toEqual(a);
    await call(() => api.verifyMfaTotp('sample', '000000'));
    expect(result.current.user).toEqual(b);
    mfa.unenroll.mockResolvedValueOnce({ error: err }).mockResolvedValue({ data: { ok: true } });
    await expect(api.unenrollMfaFactor('sample')).rejects.toThrow('unavailable');
    expect(await api.unenrollMfaFactor('sample')).toEqual({ ok: true });
  });
  it('routes cloud recovery and profile changes to their expected adapter boundaries', async () => {
    const { auth, sdk, api } = await setup();
    await api.signIn(' QA@example.invalid ', 'placeholder');
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: 'qa@example.invalid',
      password: 'placeholder',
    });
    await api.resendVerification(' A@example.invalid ');
    expect(auth.resend).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'signup', email: 'a@example.invalid' }),
    );
    await api.reset(' A@example.invalid ');
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('a@example.invalid', {
      redirectTo: 'https://example.invalid/recovery',
    });
    await api.updateEmail(' Next@example.invalid ');
    await api.updateMetadata({ name: 'Next' });
    expect(auth.updateUser.mock.calls).toEqual([
      [{ email: 'next@example.invalid' }],
      [{ data: { name: 'Next' } }],
    ]);
    await api.signOut('local');
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    auth.refreshSession
      .mockResolvedValueOnce({ error: new Error('expired') })
      .mockResolvedValueOnce({ data: { user: b } });
    await expect(api.refresh()).rejects.toThrow('expired');
    expect(await api.refresh()).toEqual({ user: b });
    sdk.rpc.mockResolvedValueOnce({ error: new Error('denied') }).mockResolvedValueOnce({});
    await expect(api.deleteAccount()).rejects.toThrow('denied');
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    await api.deleteAccount();
    expect(auth.signOut).toHaveBeenCalledTimes(2);
    expect(deps.fetch).not.toHaveBeenCalled();
  });
});
