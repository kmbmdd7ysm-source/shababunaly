import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useIsolatedEnvironment } from './api-fixtures/environment.mjs';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import * as session from '../api/_customer-session.ts';
import * as designs from '../src/services/accountDesigns.ts';
import * as state from '../src/services/sync/cloudState.ts';
import * as history from '../src/services/orders.ts';
import { products } from '../api/_store-products.ts';
import { browserServices } from './api-fixtures/browser-services.mjs';
import customerAuthHandler from '../api/customer-auth.ts';
import customerStateHandler from '../api/customer-state.ts';
import customerOrdersHandler from '../api/customer-orders.ts';
import customerDesignsHandler, { readNativeProof } from '../api/customer-designs.ts';
import customerAddressesHandler from '../api/customer-addresses.ts';
import designShareHandler from '../api/design-share.ts';
import orderIntakeHandler from '../api/order-intake.ts';
import guestOrderAccessHandler from '../api/guest-order-access.ts';
import centerVisionOrderLookupHandler from '../api/center-vision-order-lookup.ts';
const routes = new Map(
  Object.entries({
    '/api/customer-auth': customerAuthHandler,
    '/api/customer-state': customerStateHandler,
    '/api/customer-orders': customerOrdersHandler,
    '/api/customer-designs': customerDesignsHandler,
    '/api/customer-addresses': customerAddressesHandler,
    '/api/design-share': designShareHandler,
    '/api/order-intake': orderIntakeHandler,
    '/api/guest-order-access': guestOrderAccessHandler,
    '/api/center-vision-order-lookup': centerVisionOrderLookupHandler,
  }),
);
const [addresses] = await browserServices('account/addressService');

describe('Customer sessions, drafts, profile and order recovery', () => {
  useIsolatedEnvironment();
  const authSecret = randomUUID() + randomUUID();
  const storeSecret = randomUUID() + randomUUID();
  const fixtureBlob = 'isolated_account_test_fixture';
  const center = 'https://service.invalid/api';
  const base = 'https://storefront.invalid';
  const fixture = new Map();
  const failures = [];
  const sent = [];
  const storeCalls = [];
  const blockedForms = [];
  const blobOrigin = 'https://fixture.private.blob.vercel-storage.com';
  let seq = 0,
    client = 0,
    intercept,
    cookie,
    owner,
    storeReply;
  const account = (email = 'local@example.invalid') => ({ id: randomUUID(), email });
  function use(user) {
    owner = user;
    cookie = user ? 'shababuna_customer_session=' + session.createSessionToken(user) : '';
  }
  const principal = (user) => 'account:' + createHash('sha256').update(user.id).digest('hex');
  const put = (key, value) => {
    const etag = String(++seq);
    fixture.set(key, { etag, json: JSON.stringify(value) });
    return etag;
  };
  const get = (key) => JSON.parse(fixture.get(key).json);
  beforeEach(() => {
    globalThis.fetch = fetchFixture;
    globalThis.window = { location: { origin: base } };

    client++;
    fixture.clear();
    intercept = null;
    storeCalls.length = 0;
    blockedForms.length = 0;
    sent.length = 0;
    failures.length = 0;
    storeReply = null;
    delete process.env.GUEST_ORDER_ACCESS_SECRET;
    Object.assign(process.env, {
      CENTER_VISION_API_BASE_URL: center,
      SHABABUNA_STORE_SECRET: storeSecret,
      SHABABUNA_AUTH_SECRET: authSecret,
      BLOB_READ_WRITE_TOKEN: fixtureBlob,
    });
    use(account());
  });
  afterEach(() => assert.deepEqual(failures, []));

  async function dispatch(
    name,
    {
      body,
      headers = {},
      query = {},
      method = body === undefined ? 'GET' : 'POST',
      current = cookie,
    } = {},
  ) {
    const h = new Headers({
      cookie: current,
      'user-agent': 'test-client-' + client,
      host: 'storefront.invalid',
      origin: base,
      ...headers,
    });
    const req = { method, headers: Object.fromEntries(h), body, query };
    const output = { headers: new Headers() };
    const res = {
      setHeader(k, v) {
        output.headers.set(k, v);
      },
      status(code) {
        output.status = code;
        return {
          json(value) {
            output.body = value;
          },
        };
      },
    };
    const handler = routes.get('/api/' + name);
    assert.ok(handler);
    await handler(req, res);
    assert.match(output.headers.get('cache-control'), /no-store/);
    assert.equal(output.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(typeof output.body.ok, 'boolean');
    return output;
  }
  const checked = async (name, opts, code = 200, error) => {
    const response = await dispatch(name, opts);
    assert.equal(response.status, code, name + ' ' + (response.body.error || response.status));
    assert.equal(response.body.ok, code < 400);
    if (error) assert.equal(response.body.error, error);
    return response;
  };
  const auth = (body, status, error) => checked('customer-auth', { body }, status, error);
  const newCookie = (res) => res.headers.get('set-cookie').split(';')[0];
  const password = 'Only-a-synthetic-test';
  const signup = async (email = 'first@example.invalid', metadata = {}) => {
    const out = await auth({ action: 'signup', email, password, metadata }, 201);
    cookie = newCookie(out);
    owner = out.body.data.user;
    return out;
  };
  const empty = (status) => new Response(null, { status });
  const json = (value, status = 200) => Response.json(value, { status });
  async function route(input, opts = {}) {
    const url = new URL(input, base);
    const method = opts.method || 'GET',
      h = new Headers(opts.headers || {});
    if (url.origin === base && routes.has(url.pathname)) {
      assert.equal(opts.credentials, 'same-origin');
      const name = url.pathname.split('/').at(-1);
      const { body, status } = await dispatch(name, {
        method,
        body: opts.body ? JSON.parse(opts.body) : undefined,
        query: Object.fromEntries(url.searchParams),
        headers: Object.fromEntries(h),
      });
      sent.push([name, status]);
      return json(body, status);
    }
    if (url.href.startsWith(center + '/v1/public/store/shababuna/')) {
      const op = url.pathname.split('/').at(-1);
      assert.equal(method, 'POST');
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.cache, 'no-store');
      if (op !== 'order-lookup') assert.equal(h.get('authorization'), 'Bearer ' + storeSecret);
      else assert.equal(h.has('authorization'), false);
      const body = JSON.parse(opts.body);
      storeCalls.push({ op, body });
      assert.ok(storeReply, 'unplanned Center call');
      return storeReply(op);
    }
    if (url.origin === 'https://formspree.io' && method === 'POST') {
      // Never dispatch notifications, simulate local provider refusal.
      blockedForms.push(new URLSearchParams(opts.body));
      return empty(503);
    }
    assert.equal(h.get('authorization'), 'Bearer ' + fixtureBlob);
    if (method === 'GET' && url.origin === blobOrigin) {
      const key = url.pathname.slice(1);
      assert.equal(opts.cache, 'no-store');
      if (intercept) {
        const res = intercept(method, key);
        if (res) return res;
      }
      const row = fixture.get(key);
      return row ? new Response(row.json, { headers: { etag: row.etag } }) : empty(404);
    }
    if (method === 'POST' && url.href === 'https://vercel.com/api/blob/delete') {
      for (const target of JSON.parse(opts.body).urls) {
        const del = new URL(target);
        assert.equal(del.origin, blobOrigin);
        if (intercept) {
          const res = intercept('DELETE', del.pathname.slice(1));
          if (res) return res;
        }
        fixture.delete(del.pathname.slice(1));
      }
      return json({ ok: true });
    }
    if (method === 'PUT' && url.origin === 'https://vercel.com' && url.pathname === '/api/blob/') {
      assert.equal(h.get('x-vercel-blob-access'), 'private');
      const key = url.searchParams.get('pathname');
      assert.match(key, /^(accounts|users|proofs)\/[\w/-]+\.json$/);
      if (intercept) {
        const res = intercept(method, key);
        if (res) return res;
      }
      const old = fixture.get(key);
      if (
        (old && h.get('x-allow-overwrite') !== '1') ||
        (h.has('x-if-match') && h.get('x-if-match') !== old?.etag)
      )
        return empty(412);
      const etag = put(key, JSON.parse(opts.body));
      return json({ etag, pathname: key });
    }
    throw new Error('Unexpected fixture call');
  }
  const fetchFixture = async (...args) => {
    try {
      return await route(...args);
    } catch (e) {
      failures.push(e.message);
      throw e;
    }
  };
  const header = () => ({ 'x-shababuna-account': owner.id });
  const noSession = 'authentication_required';
  const stale = 'customer_session_changed';
  const person = {
    firstName: 'Salem',
    lastName: 'Test',
    addressLine1: ' Main   Street  ',
    city: 'Tripoli',
    country: 'ly',
    region: 'Tripoli',
    postalCode: '12345',
  };
  const art = { productType: 'jersey', teamName: ' Test team ', primary: '#113355' };

  test('auth forms reject invalid inputs, origin, oversize requests, wrong method and missing cookie', async () => {
    use(null);
    assert.deepEqual((await auth()).body, { ok: true, user: null, session: null });
    await checked('customer-auth', { method: 'PATCH' }, 405, 'method_not_allowed');
    await checked(
      'customer-auth',
      { body: {}, headers: { origin: 'https://other.invalid' } },
      403,
      'origin_not_allowed',
    );
    await checked(
      'customer-auth',
      { body: {}, headers: { 'content-length': '64001' } },
      413,
      'request_too_large',
    );
    for (const [email, pw] of [
      ['not-an-email', password],
      ['a@example.invalid', 'short'],
      ['a@example.invalid', 'x'.repeat(201)],
    ]) {
      await auth({ action: 'signup', email, password: pw }, 400, 'invalid_signup');
    }
    await auth({ action: 'metadata' }, 401, noSession);
    await auth(
      { action: 'signin', email: 'unknown@example.invalid', password },
      401,
      'invalid_credentials',
    );
    await auth({ action: 'signin' }, 401, 'invalid_credentials');
    assert.equal(fixture.size, 0);
  });
  test('signup stores hashed credentials, sets secure cookie and restricts metadata to the public profile', async () => {
    const res = await signup(' First@Example.invalid ', {
      firstName: ' <User> ',
      last_name: 'Test',
      accountType: 'organization',
      organizationType: 'club',
      organizationName: ' Local club ',
      fullName: ' Test Person ',
      role: 'admin',
      password,
    });
    assert.match(res.headers.get('set-cookie'), /Max-Age=2592000; HttpOnly; Secure; SameSite=Lax/);
    assert.equal(owner.email, 'first@example.invalid');
    assert.equal(owner.user_metadata.first_name, 'User');
    assert.equal(owner.user_metadata.organization_type, 'club');
    assert.equal(owner.user_metadata.organization_name, 'Local club');
    assert.equal(Object.hasOwn(owner.user_metadata, 'role'), false);
    assert.equal(res.body.data.session.access_token, 'cookie-session');
    assert.equal(JSON.stringify(res.body).includes(password), false);
    assert.equal(JSON.stringify(res.body).includes('passwordHash'), false);
    const data = get(session.accountIdPath(owner.id));
    assert.deepEqual(get(session.accountPath(owner.email)), data);
    assert.match(data.passwordHash, /^scrypt\$/);
    assert.notEqual(data.passwordHash, password);
    assert.deepEqual((await auth()).body.user, owner);
    await auth({ action: 'signup', email: 'FIRST@example.invalid', password }, 409, 'email_exists');
    assert.deepEqual(storeCalls, []);
    assert.equal(fixture.size, 2);
  });
  test('consent-only registration forwards a pseudonymous principal, sign-in retries provider refusal', async () => {
    storeReply = () => empty(503);
    await signup('consent@example.invalid', {
      registration_notice: true,
      displayName: 'Synthetic',
    });
    const call = { op: 'registration', body: { principal: principal(owner), consent: true } };
    assert.deepEqual(storeCalls, [call]);
    storeReply = () => json({ version: 1 });
    const response = await auth({ action: 'signin', email: owner.email, password });
    assert.equal(response.body.data.user.id, owner.id);
    assert.deepEqual(storeCalls, [call, call]);
    delete process.env.CENTER_VISION_API_BASE_URL;
    await auth({ action: 'signin', email: owner.email, password });
    assert.equal(storeCalls.length, 2);
  });
  test('password and metadata update survive sign-out and sign-in without exposing credentials', async () => {
    await signup();
    await auth({ action: 'unrecognized' }, 400, 'invalid_action');
    await auth({ action: 'password', password: '1234567' }, 400, 'weak_password');
    const data = (
      await auth({
        action: 'metadata',
        metadata: {
          first_name: 'Other',
          account_type: 'organization',
          organization_type: 'not-allowed',
          is_admin: true,
        },
      })
    ).body.data;
    assert.equal(data.user.user_metadata.first_name, 'Other');
    assert.equal(data.user.user_metadata.organization_type, '');
    assert.equal(data.user.user_metadata.is_admin, undefined);
    const next = password + '-changed';
    await auth({ action: 'password', password: next });
    assert.match((await auth({ action: 'signout' })).headers.get('set-cookie'), /Max-Age=0/);
    cookie = '';
    await auth({ action: 'signin', email: owner.email, password }, 401, 'invalid_credentials');
    const signed = await auth({ action: 'signin', email: owner.email, password: next });
    assert.equal(signed.body.data.user.user_metadata.first_name, 'Other');
    assert.equal(signed.body.data.user.id, owner.id);
  });
  test('email change rejects duplicates, moves the account index and clears the old session on auth reads and writes', async () => {
    await signup();
    const oldCookie = cookie,
      first = owner;
    await signup('second@example.invalid');
    cookie = oldCookie;
    await auth({ action: 'email', email: 'bad' }, 400, 'invalid_email');
    await auth({ action: 'email', email: owner.email }, 409, 'email_exists');
    await auth({ action: 'email', email: first.email });
    const moved = await auth({ action: 'email', email: 'New@example.invalid' });
    assert.equal(moved.body.data.user.email, 'new@example.invalid');
    assert.equal(fixture.has(session.accountPath(first.email)), false);
    assert.equal((await auth()).body.user, null);
    assert.match(
      (await auth({ action: 'metadata' }, 401, noSession)).headers.get('set-cookie'),
      /Max-Age=0/,
    );
    cookie = newCookie(moved);
    assert.equal((await auth()).body.user.id, first.id);
    await auth({ action: 'signin', email: first.email, password }, 401, 'invalid_credentials');
  });
  test('failed email-index cleanup cannot authorize a stale address or send it a reset notice', async () => {
    await signup();
    const oldEmail = owner.email;
    const next = 'changed@example.invalid';
    intercept = (method, key) =>
      method === 'DELETE' && key === session.accountPath(oldEmail) ? empty(503) : null;
    await auth({ action: 'email', email: next });
    assert.equal(fixture.has(session.accountPath(oldEmail)), true);
    assert.equal(get(session.accountIdPath(owner.id)).email, next);
    cookie = '';
    await auth({ action: 'reset', email: oldEmail });
    assert.equal(blockedForms.length, 0);
    const refused = await auth(
      { action: 'signin', email: oldEmail, password },
      401,
      'invalid_credentials',
    );
    assert.equal(refused.headers.has('set-cookie'), false);
    const current = await auth({ action: 'signin', email: next, password });
    assert.equal(current.body.data.user.id, owner.id);
    assert.equal(current.body.data.user.email, next);
  });
  test('a malformed or orphaned email index does not identify a customer', async () => {
    await signup();
    const key = session.accountPath(owner.email);
    const record = get(key);
    for (const invalid of [
      { ...record, id: null },
      { ...record, email: 'another@example.invalid' },
      { ...record, id: randomUUID() },
    ]) {
      put(key, invalid);
      await auth({ action: 'reset', email: owner.email });
      assert.equal(blockedForms.length, 0);
    }
  });
  test('reset hides known versus unknown users even when the isolated provider refuses the notification', async () => {
    await signup();
    const unknown = (await auth({ action: 'reset', email: 'missing@example.invalid' })).body;
    assert.equal((await auth({ action: 'reset', email: 'invalid' })).body.requested, true);
    assert.equal(blockedForms.length, 0);
    const known = (await auth({ action: 'reset', email: owner.email })).body;
    assert.deepEqual(known, unknown);
    assert.equal(blockedForms.length, 1);
    assert.equal(blockedForms[0].get('form_type'), 'account_reset');
    assert.equal(blockedForms[0].has('password'), false);
  });
  test('index collision rolls back the newly written account ID and returns a safe failure without a cookie', async () => {
    for (const [status, code, error] of [
      [412, 409, 'email_exists'],
      [503, 503, 'account_service_unavailable'],
    ]) {
      intercept = (method, key) =>
        method === 'PUT' && key.startsWith('accounts/by-email/') ? empty(status) : null;
      const result = await auth(
        { action: 'signup', email: 'new@example.invalid', password },
        code,
        error,
      );
      assert.equal(fixture.size, 0);
      assert.equal(result.headers.has('set-cookie'), false);
    }
  });
  test('auth reads and updates fail closed when the account store is unavailable', async () => {
    intercept = () => empty(500);
    await auth(undefined, 503, 'account_service_unavailable');
    await auth({ action: 'metadata' }, 503, 'account_service_unavailable');
  });
  test('deletion removes both indexes, user data and order index without removing other accounts', async () => {
    await signup('other@example.invalid');
    const preserved = [...fixture.keys()];
    await signup('delete@example.invalid');
    for (const path of [
      session.userStatePath,
      session.userAddressesPath,
      session.userDesignsPath,
      session.userOrderIndexPath,
    ])
      put(path(owner.id), []);
    const result = await auth({ action: 'delete' });
    assert.match(result.headers.get('set-cookie'), /Max-Age=0/);
    assert.deepEqual([...fixture.keys()], preserved);
    assert.equal((await auth()).body.user, null);
  });
  test('a signed-out session and a session changed in another tab cannot mutate profile, address or design data', async () => {
    for (const name of ['customer-state', 'customer-addresses', 'customer-designs']) {
      await checked(name, { current: '' }, 401, noSession);
      await checked(
        name,
        { body: { action: 'save' }, headers: { 'x-shababuna-account': randomUUID() } },
        409,
        stale,
      );
      await checked(name, { method: 'PATCH', headers: header() }, 405, 'method_not_allowed');
      await checked(
        name,
        { headers: { ...header(), origin: 'https://other.invalid' }, body: {} },
        403,
        'origin_not_allowed',
      );
      await checked(
        name,
        { headers: { ...header(), 'content-length': '2500001' }, body: {} },
        413,
        'request_too_large',
      );
    }
    await checked('customer-designs', {}, 409, stale);
    assert.equal(fixture.size, 0);
  });
  test('missing session and stale account selectors propagate to state, design and address service clients', async () => {
    const uid = owner.id;
    use(account());
    await assert.rejects(state.fetchCloudState(uid), /customer_session_changed/);
    await assert.rejects(designs.accountDesigns(uid), /customer_session_changed/);
    await assert.rejects(addresses.listAddresses(uid), { status: 409 });
    use(null);
    await assert.rejects(state.upsertCloudState(uid, { version: 1 }), /customer_session_changed/);
    await assert.rejects(designs.accountDesigns(uid), /authentication_required/);
    await assert.rejects(addresses.listAddresses(uid), { status: 401 });
    assert.equal(fixture.size, 0);
  });

  test('signed-out client operations short-circuit without submitting or caching personal data', async () => {
    for (const fn of [
      state.fetchCloudState,
      state.upsertCloudState,
      state.fetchProfile,
      state.upsertProfile,
      state.fetchCommercePreferences,
      state.updateCommercePreferences,
    ]) {
      assert.equal(await fn('', {}), null);
    }
    assert.deepEqual(await addresses.listAddresses(''), []);
    assert.deepEqual(await addresses.setDefaultAddress('', 'unused'), []);
    assert.equal(await addresses.deleteAddress('', 'unused'), undefined);
    await assert.rejects(addresses.saveAddress('', person), /authentication_required/);
    assert.equal((await history.getMyOrders('')).state, 'error');
    assert.deepEqual(sent, []);
  });
  test('cart state honors legacy and modern version checks, trims all lists and merges preferences', async () => {
    const uid = owner.id;
    const initial = await state.fetchCloudState(uid);
    assert.equal(initial.version, 0);
    assert.deepEqual(initial.cart, []);
    assert.equal(initial.updated_at, new Date(0).toISOString());
    const many = Array.from({ length: 510 }, (_, i) => i);
    const first = await state.upsertCloudState(uid, {
      version: 1,
      user_id: randomUUID(),
      cart: many,
      wishlist: many,
      compare: many,
      recentlyViewed: many,
      preferences: { lang: 'ar' },
    });
    assert.equal(first.user_id, uid);
    assert.equal(first.version, 1);
    for (const [k, max] of Object.entries({
      cart: 200,
      wishlist: 500,
      compare: 20,
      recently_viewed: 100,
    }))
      assert.deepEqual(first[k], many.slice(0, max));
    for (const stale of [
      { version: 1 },
      { version: 3 },
      { baseVersion: 0, version: 2 },
      { baseVersion: '1' },
    ])
      await assert.rejects(state.upsertCloudState(uid, stale), /state_conflict/);
    const second = await state.upsertCloudState(uid, {
      baseVersion: 1,
      cart: {},
      recently_viewed: ['a'],
      preferences: { size: 'M' },
    });
    assert.deepEqual(second.preferences, { lang: 'ar', size: 'M' });
    assert.deepEqual(second.cart, []);
    assert.deepEqual(second.recently_viewed, ['a']);
    assert.equal(second.version, 2);
    assert.deepEqual(await state.fetchCloudState(uid), second);
    use(account());
    assert.equal((await state.fetchCloudState(owner.id)).version, 0);
  });
  test('two editors on the same cart version cannot both commit through the ETag retry', async () => {
    const uid = owner.id;
    await state.upsertCloudState(uid, { version: 1 });
    const rivals = await Promise.allSettled(
      ['red', 'green'].map((product) =>
        state.upsertCloudState(uid, { baseVersion: 1, cart: [product] }),
      ),
    );
    assert.equal(rivals.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(rivals.find((r) => r.status === 'rejected').reason.message, 'state_conflict');
    const stored = await state.fetchCloudState(uid);
    assert.equal(stored.version, 2);
    assert.deepEqual(stored.cart, rivals.find((r) => r.status === 'fulfilled').value.cart);
  });
  test('invalid revisions fail closed and mismatched user data is not returned by the state client', async () => {
    for (const version of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      put(session.userStatePath(owner.id), { user_id: owner.id, version });
      await assert.rejects(
        state.upsertCloudState(owner.id, { baseVersion: version }),
        /state_conflict/,
      );
    }
    put(session.userStatePath(owner.id), { user_id: randomUUID(), version: 1 });
    await assert.rejects(state.fetchCloudState(owner.id), /customer_session_changed/);
  });
  test('profile normalization accepts both field styles, constrains preferences and preserves cart revisions', async () => {
    const uid = owner.id;
    assert.deepEqual(await state.fetchCommercePreferences(uid), {
      preferred_currency: 'USD',
      preferred_country: 'LY',
      updated_at: null,
    });
    await state.upsertCloudState(uid, { version: 1, cart: ['item-1'] });
    const colors = Array(42).fill('blue'),
      categories = Array(88).fill('sports');
    const profile = await state.upsertProfile(uid, {
      firstName: '  Alice ',
      lastName: 'Example',
      displayName: 'A'.repeat(130),
      accountType: 'organization',
      organizationName: ' Club ',
      avatarUrl: 'avatar',
      preferredCurrency: 'lyd',
      preferredCountry: ' ly ',
      preferredSize: ' XL ',
      preferredLanguage: 'ar',
      preferredColors: colors,
      preferredCategories: categories,
      marketingConsent: true,
      role: 'admin',
    });
    assert.equal(profile.role, undefined);
    assert.equal(profile.first_name, 'Alice');
    assert.equal(profile.display_name.length, 120);
    assert.equal(profile.preferred_colors.length, 40);
    assert.equal(profile.preferred_categories.length, 80);
    assert.equal(profile.preferred_country, 'LY');
    assert.equal(profile.preferred_currency, 'LYD');
    assert.equal(profile.organization_type, 'club');
    assert.equal(profile.organization_name, 'Club');
    assert.equal(profile.marketing_consent, true);
    const changed = await state.updateCommercePreferences(uid, {
      preferredCountry: 'canada',
      preferredCurrency: 'usd',
    });
    assert.equal(changed.preferred_country, 'CA');
    assert.equal(changed.preferred_currency, 'USD');
    await state.updateCommercePreferences(uid, {});
    assert.equal((await state.fetchProfile(uid)).first_name, 'Alice');
    const snake = await state.upsertProfile(uid, {
      first_name: 'Bob',
      last_name: 'Test',
      display_name: 'Bobby',
      account_type: 'organization',
      organization_name: 'Org',
      organization_type: 'school',
      preferred_language: 'en',
      preferred_size: 'M',
      preferred_country: 'us',
      preferred_currency: 'usd',
      preferred_colors: [],
      preferred_categories: [],
      marketing_consent: false,
      avatar_url: 'pic',
    });
    assert.equal(snake.organization_type, 'school');
    assert.equal(snake.preferred_size, 'M');
    const plain = await state.upsertProfile(uid, {});
    assert.equal(plain.account_type, 'customer');
    assert.equal(plain.organization_name, '');
    assert.equal(plain.preferred_currency, 'USD');
    const all = await state.fetchCloudState(uid);
    assert.equal(all.version, 1);
    assert.deepEqual(all.cart, ['item-1']);
  });
  test('storage errors on both read and write yield service errors rather than empty or accepted data', async () => {
    for (const [name, error] of [
      ['customer-state', 'customer_state_unavailable'],
      ['customer-addresses', 'addresses_unavailable'],
      ['customer-designs', 'design_storage_unavailable'],
    ]) {
      intercept = () => empty(503);
      await checked(name, { headers: header() }, 503, error);
      await checked(name, { headers: header(), body: { action: 'save' } }, 503, error);
    }
  });
  test('address validation prevents malformed US and Canadian addresses, and aborted reads do not reach storage', async () => {
    const uid = owner.id;
    for (const [country, postalCode] of [
      ['US', 'abc'],
      ['CA', '22222'],
    ]) {
      const issue = addresses.validateAddress({ ...person, country, postalCode, region: '' });
      assert.deepEqual(issue.errors, { postalCode: 'invalid', region: 'required' });
      await assert.rejects(addresses.saveAddress(uid, { ...person, country, postalCode }), {
        code: 'VALIDATION',
      });
    }
    assert.equal(
      addresses.validateAddress({ ...person, country: 'CA', postalCode: 'K1A 0B1' }).valid,
      true,
    );
    assert.equal(
      addresses.validateAddress({ ...person, country: 'US', postalCode: '12345-1234' }).valid,
      true,
    );
    await assert.rejects(addresses.saveAddress(uid, {}), { code: 'VALIDATION' });
    await assert.rejects(addresses.listAddresses(uid, { signal: AbortSignal.abort() }), {
      name: 'AbortError',
    });
    assert.equal(sent.length, 0);
  });
  test('address book assigns, sorts, replaces and recovers a single default while preserving IDs and owners', async () => {
    const uid = owner.id;
    assert.deepEqual(await addresses.listAddresses(uid), []);
    const a = await addresses.saveAddress(uid, person);
    assert.equal(a.user_id, uid);
    assert.equal(a.is_default, true);
    assert.equal(a.label, 'Home');
    assert.equal(a.country, 'LY');
    assert.equal(a.address_line_1, 'Main Street');
    const b = await addresses.saveAddress(uid, {
      ...person,
      company: ' Test ',
      addressLine2: ' Block B ',
      label: 'Work',
    });
    assert.equal(b.is_default, false);
    assert.equal(b.address_line_2, 'Block B');
    assert.deepEqual(
      (await addresses.listAddresses(uid)).map((r) => r.id),
      [a.id, b.id],
    );
    const chosen = await addresses.setDefaultAddress(uid, b.id);
    assert.deepEqual(
      chosen.filter((row) => row.is_default).map((row) => row.id),
      [b.id],
    );
    const edited = await addresses.saveAddress(
      uid,
      { ...person, isDefault: true, city: 'Benghazi' },
      a.id,
    );
    assert.equal(edited.created_at, a.created_at);
    assert.equal(edited.city, 'Benghazi');
    assert.equal(edited.id, a.id);
    await addresses.deleteAddress(uid, a.id);
    const left = await addresses.listAddresses(uid);
    assert.equal(left.length, 1);
    assert.equal(left[0].id, b.id);
    assert.equal(left[0].is_default, true);
    await addresses.deleteAddress(uid, b.id);
    assert.deepEqual(await addresses.listAddresses(uid), []);
  });
  test('address API rejects invalid and cross-account saves and enforces the 30 address limit', async () => {
    const address = (
      await checked('customer-addresses', {
        body: {
          action: 'save',
          address: {
            ...person,
            user_id: 'other',
            line1: '  1  Main  ',
            line2: ' Suite 2 ',
            state: 'Tripoli',
            isDefault: true,
          },
        },
      })
    ).body.address;
    assert.equal(address.user_id, owner.id);
    assert.equal(address.line1, '1 Main');
    use(account());
    await assert.rejects(addresses.saveAddress(owner.id, person, address.id), {
      status: 409,
      message: 'address_not_found',
    });
    await assert.rejects(addresses.setDefaultAddress(owner.id, address.id), {
      status: 409,
      message: 'address_not_found',
    });
    await checked(
      'customer-addresses',
      { body: { action: 'save', address: { ...person, country: '1' } } },
      400,
      'invalid_address',
    );
    await checked('customer-addresses', { body: { action: 'save' } }, 400, 'invalid_address');
    await checked('customer-addresses', { body: null }, 400, 'invalid_action');
    put(
      session.userAddressesPath(owner.id),
      Array.from({ length: 30 }, (_, i) => ({
        ...address,
        id: randomUUID(),
        user_id: owner.id,
        is_default: i === 0,
      })),
    );
    await assert.rejects(addresses.saveAddress(owner.id, person), {
      status: 409,
      message: 'address_limit',
    });
    assert.equal((await addresses.listAddresses(owner.id)).length, 30);
  });

  const proof = async (token, status = 200) =>
    (
      await checked(
        'design-share',
        { query: { token }, current: '' },
        status,
        status === 404 ? 'shared_design_not_found' : undefined,
      )
    ).body.design;
  const share = async (design) => {
    const url = await designs.manageProof(owner.id, design.id, design.version, 'share');
    assert.ok(url.startsWith(base + '/design-share/shv1_'));
    return url.split('/').at(-1);
  };
  test('a design proof is a view-only, immutable projection and revocation or removal invalidates it', async () => {
    const uid = owner.id;
    const privateFields = {
      roster: ['PRIVATE'],
      email: 'PRIVATE',
      notes: 'PRIVATE',
      internalPrice: 'PRIVATE',
    };
    const url = 'data:image/png;base64,iVBORw0KGgo=';
    const design = {
      ...art,
      ...privateFields,
      logoPreview: url,
      studio: {
        activeView: 'front',
        ...privateFields,
        layers: [
          {
            type: 'text',
            content: ' Team ',
            x: 25,
            visible: true,
            locked: false,
            width: { value: 'PRIVATE' },
            ...privateFields,
          },
          { type: 'logo', content: url, ...privateFields },
          { type: 'logo', content: 'https://asset.invalid/PRIVATE' },
        ],
      },
    };
    assert.deepEqual(await designs.accountDesigns(uid), []);
    const first = await designs.saveAccountDesign(uid, design);
    assert.equal(first.name, 'Test team');
    assert.equal(first.version, 1);
    assert.equal(first.user_id, uid);
    assert.equal(first.shared, false);
    assert.equal(first.design_data.notes, 'PRIVATE');
    const token = await share(first);
    const [shared] = await designs.accountDesigns(uid);
    assert.equal(shared.shared, true);
    assert.equal(shared.grant, undefined);
    assert.equal(JSON.stringify(shared).includes(token), false);
    const publicView = await proof(token);
    assert.equal(publicView.permissions, 'view');
    assert.equal(publicView.status, 'proof');
    assert.equal(publicView.id, 'preview');
    assert.equal(publicView.designData.logoPreview, url);
    assert.equal(publicView.designData.studio.layers[0].content, 'Team');
    assert.equal(publicView.designData.studio.layers[1].content, url);
    assert.equal(publicView.designData.studio.layers[2].content, '');
    for (const text of ['PRIVATE', uid, first.id, token])
      assert.equal(JSON.stringify(publicView).includes(text), false);
    const updated = await designs.saveAccountDesign(
      uid,
      { ...design, id: first.id, version: 1, teamName: 'New name' },
      'Updated',
    );
    assert.equal(updated.version, 2);
    assert.equal(updated.created_at, first.created_at);
    assert.deepEqual(await proof(token), publicView);
    await assert.rejects(share(first), /design_conflict/);
    const newer = await share(updated);
    assert.notEqual(newer, token);
    await proof(token, 404);
    assert.equal((await proof(newer)).designData.teamName, 'New name');
    await designs.manageProof(uid, updated.id, 2, 'revoke');
    await proof(newer, 404);
    assert.equal((await designs.accountDesigns(uid))[0].shared, false);
    const last = await share(updated);
    await designs.manageProof(uid, updated.id, 2, 'remove');
    assert.deepEqual(await designs.accountDesigns(uid), []);
    await proof(last, 404);
  });
  test('expired proofs and dangling grant pointers cannot resolve, including invalid and unlabeled artwork', async () => {
    assert.equal(await readNativeProof('invalid'), null);
    assert.equal(await readNativeProof('shv1_' + '0'.repeat(64)), null);
    const draft = await designs.saveAccountDesign(owner.id, { productType: 'shorts' });
    assert.equal(draft.name, 'Design');
    const token = await share(draft);
    const view = await proof(token);
    assert.deepEqual(view.designData.studio.layers, []);
    const path = session.userDesignsPath(owner.id);
    const [row] = get(path);
    row.grant.until = Date.now() - 100;
    put(path, [row]);
    assert.equal((await designs.accountDesigns(owner.id))[0].shared, false);
    await proof(token, 404);
    const metaPath = [...fixture.keys()].find((k) => k.startsWith('proofs/'));
    put(metaPath, { ...get(metaPath), until: Date.now() - 1 });
    await proof(token, 404);
  });
  test('design writes validate product and draft ID, reject stale versions and refuse cross-account changes', async () => {
    const uid = owner.id;
    await assert.rejects(designs.saveAccountDesign(uid, {}), /invalid_design/);
    await assert.rejects(
      designs.saveAccountDesign(uid, { ...art, id: 'not-a-design' }),
      /invalid_design/,
    );
    await checked(
      'customer-designs',
      { headers: header(), body: { id: 3, action: 'save' } },
      400,
      'invalid_design',
    );
    await checked('customer-designs', { headers: header(), body: {} }, 400, 'invalid_design');
    const draft = await designs.saveAccountDesign(uid, art);
    for (const op of ['revoke', 'share', 'remove'])
      await assert.rejects(designs.manageProof(uid, draft.id, 0, op), /design_conflict/);
    await assert.rejects(
      designs.saveAccountDesign(uid, { ...art, id: draft.id, version: 0 }),
      /design_conflict/,
    );
    use(account());
    assert.deepEqual(await designs.accountDesigns(owner.id), []);
    await assert.rejects(designs.manageProof(owner.id, draft.id, 1, 'share'), /design_conflict/);
    await assert.rejects(designs.manageProof(owner.id, draft.id, 1, 'remove'), /design_conflict/);
    assert.equal(get(session.userDesignsPath(uid))[0].id, draft.id);
  });
  test('design count and size quotas block additional writes without corrupting prior drafts', async () => {
    const uid = owner.id;
    const initial = await designs.saveAccountDesign(uid, art);
    const path = session.userDesignsPath(uid);
    put(
      path,
      Array.from({ length: 80 }, () => ({ ...initial, id: 'native-' + randomUUID() })),
    );
    await assert.rejects(designs.saveAccountDesign(uid, art), /design_storage_full/);
    assert.equal((await designs.accountDesigns(uid)).length, 80);
    put(path, [{ ...initial, design_data: { ...art, document: 'd'.repeat(1_950_000) } }]);
    await assert.rejects(
      designs.saveAccountDesign(uid, { ...art, document: 'e'.repeat(1_950_000) }),
      /design_storage_full/,
    );
    assert.equal(get(path).length, 1);
    assert.equal(get(path)[0].id, initial.id);
  });

  const sku = products.find((p) => p.retailAvailable && p.skus.length > 0);
  const number = (n) => 'SHB-20261221-' + String(n).padStart(7, '0');
  const line = {
    id: sku.id,
    sku: sku.skus[0],
    quantity: 1,
    unitPrice: 100,
    name: 'Local sample',
    reservationAvailable: false,
  };
  const row = (i = 1, fields = {}) => ({
    order_number: number(i),
    customer_email: owner.email,
    payment_method: 'cash',
    payment_status: 'UNPAID',
    order_status: 'DRAFT',
    fulfillment_status: 'UNFULFILLED',
    order_items: [line],
    currency: 'USD',
    display_currency: 'LYD',
    subtotal: 100,
    total: 105,
    shipping_total: 5,
    amount_due_now: 105,
    display_total: 945,
    display_amount_due_now: 945,
    display_shipping_total: 45,
    ...fields,
  });
  const summary = (fields = {}) =>
    json({ version: 1, page: 1, snapshot: 1, total: 1, orders: [row()], ...fields });
  const createInput = () => ({
    userId: owner.id,
    email: owner.email,
    orderNumber: number(9),
    idempotencyKey: randomUUID(),
    currency: 'USD',
    displayCurrency: 'LYD',
    channelRevision: 5,
    giftCode: 'mock-gift',
    giftExpectedDebit: 90,
    giftExpectedDiscount: 4,
    shipping: { country: 'ly' },
    paymentMethod: 'cash',
    items: [line],
  });
  const apiOrder = () => ({
    accountId: owner.id,
    email: owner.email,
    shipping: { country: 'ly', displayCurrency: 'LYD' },
    paymentMethod: 'cash',
    idempotencyKey: randomUUID(),
    items: [
      {
        productId: sku.id,
        variantId: sku.id + ':' + sku.skus[0],
        priceMinor: 10000,
        purchaseMode: 'retail',
        quantity: 1,
      },
    ],
  });
  test('authenticated checkout forwards correct owner, variant, gift terms, and retry key, never minting a guest token', async () => {
    await signup('checkout@example.invalid');
    let duplicate = false;
    storeReply = (op) => {
      assert.equal(op, 'checkout');
      return json({ version: 1, duplicate, order: row() });
    };
    const payload = createInput();
    const first = await history.createOrder(payload);
    assert.equal(first.order.userId, owner.id);
    assert.equal(first.order.orderNumber, number(1));
    assert.equal(first.order.displayTotal, 945);
    assert.equal(first.order.syncState, 'synced');
    assert.equal(first.accessToken, null);
    assert.equal(first.duplicate, false);
    assert.equal(first.source, 'cloud');
    const forwarded = storeCalls[0].body;
    assert.equal(forwarded.requestId, payload.idempotencyKey);
    assert.equal(forwarded.principal, principal(owner));
    assert.equal(forwarded.channelRevision, 5);
    assert.equal(forwarded.currency, 'LYD');
    assert.equal(forwarded.shipping.country, 'LY');
    assert.equal(forwarded.method, 'cash');
    assert.equal(forwarded.giftCode, 'mock-gift');
    assert.equal(forwarded.giftExpectedDebit, 90);
    assert.equal(forwarded.giftExpectedDiscount, 4);
    assert.deepEqual(forwarded.items, [
      {
        sku: sku.skus[0],
        productId: sku.id,
        slug: sku.slug,
        mode: 'retail',
        quantity: 1,
        priceMinor: 10000,
        preorder: false,
      },
    ]);
    duplicate = true;
    const next = await history.createOrder(payload);
    assert.equal(next.duplicate, true);
    assert.deepEqual(sent, [
      ['order-intake', 201],
      ['order-intake', 200],
    ]);
    assert.equal(storeCalls[1].body.requestId, payload.idempotencyKey);
    assert.equal(next.order.orderNumber, first.order.orderNumber);
    assert.deepEqual(history.readLocalOrders().orders, []);
  });
  test('order intake rejects account mismatch, international cash, malformed SKUs and quantities before any upstream call', async () => {
    const request = apiOrder(),
      item = request.items[0];
    await checked('order-intake', {}, 405, 'method_not_allowed');
    await checked(
      'order-intake',
      { body: request, headers: { origin: 'https://other.invalid' } },
      403,
      'origin_not_allowed',
    );
    for (const [patch, error] of [
      [{ email: 'someone@example.invalid' }, 'invalid_owner'],
      [{ accountId: randomUUID() }, 'invalid_owner'],
      [{ shipping: { country: 'US' } }, 'invalid_country'],
      [{ items: [] }, 'invalid_items'],
      [{ items: [{ ...item, productId: 'missing' }] }, 'invalid_product'],
      [{ items: [{ ...item, variantId: 'invalid' }] }, 'invalid_items'],
      [{ items: [{ ...item, quantity: 1.2 }] }, 'invalid_items'],
      [{ items: [{ ...item, priceMinor: 1.1 }] }, 'invalid_items'],
    ])
      await checked('order-intake', { body: { ...request, ...patch } }, 400, error);
    const blocked = await checked('order-intake', { body: request }, 429, 'rate_limited');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    assert.equal(storeCalls.length, 0);
  });
  test('international wholesale checkout is routed as pending with a validated SKU and reserve flag', async () => {
    const body = apiOrder();
    body.shipping.country = 'ca';
    body.paymentMethod = 'manual';
    body.items[0].purchaseMode = 'wholesale';
    body.items[0].quantity = 20;
    storeReply = () =>
      json({ version: 1, order: row(1, { payment_method: 'pending' }), duplicate: false });
    const result = await checked('order-intake', { body }, 201);
    assert.equal(result.body.guestAccessToken, null);
    const upstream = storeCalls[0].body;
    assert.equal(upstream.method, 'pending');
    assert.equal(upstream.shipping.country, 'CA');
    assert.equal(upstream.items[0].mode, 'wholesale');
    assert.equal(upstream.items[0].preorder, sku.reservationAvailable === true);
  });
  test('checkout errors and malformed confirmations never produce success or local orders', async () => {
    const input = createInput();
    await assert.rejects(history.createOrder({ ...input, items: [] }), /invalid_order/);
    for (const [reason, code] of [
      [409, 409],
      [400, 400],
      [503, 503],
    ]) {
      storeReply = () => empty(reason);
      await assert.rejects(history.createOrder(input), /cloud_order_creation_failed/);
      assert.equal(sent.at(-1)[1], code);
    }
    for (const bad of [
      { order: row(1, { customer_email: 'other@example.invalid' }), duplicate: false },
      { order: row(), duplicate: 'yes' },
      { order: row(1, { total: -10 }), duplicate: false },
      { order: row(1, { order_items: [] }), duplicate: false },
    ]) {
      storeReply = () => json({ version: 1, ...bad });
      await assert.rejects(history.createOrder(input), /cloud_order_creation_failed/);
      assert.equal(sent.at(-1)[1], 503);
    }
    assert.deepEqual(history.readLocalOrders().orders, []);
    assert.equal(history.writeLocalOrders([input]).ok, false);
  });
  test('order history requires a session and valid bounded pagination parameters', async () => {
    await checked('customer-orders', { current: '' }, 401, noSession);
    await checked('customer-orders', { method: 'POST' }, 405, 'method_not_allowed');
    for (const query of [
      { page: '0' },
      { page: '1.2' },
      { page: '100001' },
      { snapshot: '-1' },
      { snapshot: 'x' },
      { number: 'invalid' },
    ]) {
      await checked('customer-orders', { query }, 400, 'invalid_query');
    }
    assert.equal(storeCalls.length, 0);
  });
  test('history filters by active customer, passes a stable snapshot and reports unavailable records', async () => {
    storeReply = () =>
      summary({ orders: [row(21)], page: 2, total: 22, snapshot: 22, unavailable: 1 });
    const page = await history.getMyOrders(owner.id, { page: 2, snapshot: 22 });
    assert.equal(page.state, 'partial');
    assert.equal(page.total, 22);
    assert.equal(page.snapshot, 22);
    assert.equal(page.hasLegacy, true);
    assert.equal(page.orders[0].userId, owner.id);
    assert.equal(page.orders[0].orderNumber, number(21));
    assert.deepEqual(storeCalls[0], {
      op: 'history',
      body: { principal: principal(owner), page: 2, snapshot: 22 },
    });
    const different = await history.getMyOrders(randomUUID(), { page: 2, snapshot: 22 });
    assert.deepEqual(different.orders, []);
  });
  test('history fails closed on broken upstream envelopes, wrong pages and order number mismatches', async () => {
    for (const patch of [
      { orders: null },
      { orders: Array(21).fill(row()) },
      { page: 2 },
      { snapshot: '1' },
      { total: 1.5 },
      { orders: [row(1, { display_currency: 'EUR' })] },
    ]) {
      storeReply = () => summary(patch);
      await checked('customer-orders', {}, 503, 'orders_unavailable');
    }
    storeReply = () => json({ version: 1, order: row(2) });
    await checked('customer-orders', { query: { number: number(1) } }, 503, 'orders_unavailable');
    storeReply = () => empty(500);
    const failed = await history.getMyOrders(owner.id);
    assert.equal(failed.state, 'error');
    assert.deepEqual(failed.orders, []);
  });
  test('order detail refreshes trusted shipment status, redacts private fields and retains previous status when refresh fails', async () => {
    const uid = owner.id;
    const input = { userId: uid, orderNumber: number(1).toLowerCase() };
    const shipment = {
      status: 'IN_TRANSIT',
      trackingNumber: 'TEST',
      privateField: 'do not expose',
    };
    let status = 200;
    storeReply = (op) =>
      op === 'order'
        ? json({ version: 1, order: row() })
        : status === 200
          ? json({
              externalOrderNumber: number(1),
              status: 'CONFIRMED',
              paymentStatus: 'PAID',
              fulfillmentStatus: 'PARTIAL',
              shipment,
              shipments: [shipment, { status: 'broken' }],
            })
          : empty(status);
    const detail = await history.getOrderDetails(input);
    assert.equal(detail.state, 'success');
    assert.equal(detail.order.centerVisionSynced, true);
    assert.equal(detail.order.paymentStatus, 'paid');
    assert.equal(detail.order.orderStatus, 'confirmed');
    assert.deepEqual(detail.order.shipments, [{ status: 'IN_TRANSIT', trackingNumber: 'TEST' }]);
    assert.deepEqual(storeCalls, [
      { op: 'order', body: { number: number(1), principal: principal(owner) } },
      { op: 'order-lookup', body: { orderNumber: number(1), email: owner.email } },
    ]);
    for (const failure of [404, 503]) {
      status = failure;
      const stale = await history.getOrderDetails(input);
      assert.equal(stale.order.paymentStatus, 'unpaid');
      assert.equal(stale.order.centerVisionSynced, false);
    }
    assert.equal((await history.getOrderDetails({ userId: uid })).state, 'not-found');
    assert.equal(
      (await history.getOrderDetails({ orderNumber: number(1) })).state,
      'verification-required',
    );
  });
  test('legacy detail fallback respects the owner and is disabled when legacy credentials are absent', async () => {
    const uid = owner.id;
    const query = { number: number(1) };
    put(session.orderPath(number(1)), row(1, { user_id: uid }));
    storeReply = () => empty(404);
    assert.equal((await history.getMyOrders(uid, query)).orders.length, 1);
    use(account());
    assert.deepEqual((await history.getMyOrders(owner.id, query)).orders, []);
    delete process.env.CENTER_VISION_API_BASE_URL;
    assert.deepEqual((await history.getMyOrders(owner.id, query)).orders, []);
    use({ id: uid, email: 'local@example.invalid' });
    assert.equal((await history.getMyOrders(uid, query)).orders.length, 1);
    delete process.env.BLOB_READ_WRITE_TOKEN;
    assert.deepEqual((await history.getMyOrders(uid, query)).orders, []);
    assert.equal(storeCalls.length, 2);
  });
  test('legacy index snapshots remain stable across new insertions and isolate failed and unrelated rows', async () => {
    const uid = owner.id,
      index = session.userOrderIndexPath(uid);
    const ids = Array.from({ length: 24 }, (_, i) => number(i + 1));
    put(index, ids);
    for (let i = 1; i <= 23; i++)
      put(session.orderPath(number(i)), row(i, { user_id: i === 22 ? randomUUID() : uid }));
    const first = await history.getMyOrders(uid, { legacy: true });
    assert.equal(first.state, 'success');
    assert.equal(first.legacy, true);
    assert.equal(first.hasLegacy, true);
    assert.equal(first.snapshot, 24);
    assert.equal(first.orders.length, 20);
    put(index, [number(25), ...ids]);
    intercept = (method, key) => (key === session.orderPath(number(23)) ? empty(500) : null);
    const next = await history.getMyOrders(uid, {
      legacy: true,
      snapshot: first.snapshot,
      page: 2,
    });
    assert.equal(next.state, 'partial');
    assert.equal(next.total, 24);
    assert.deepEqual(
      next.orders.map((o) => o.orderNumber),
      [number(21)],
    );
    delete process.env.CENTER_VISION_API_BASE_URL;
    use(account());
    const emptyHistory = await history.getMyOrders(owner.id);
    assert.deepEqual(emptyHistory.orders, []);
    assert.equal(emptyHistory.legacy, true);
    assert.equal(emptyHistory.hasLegacy, false);
    assert.equal(storeCalls.length, 0);
  });

  test('an unreadable session payload cannot open the address book or invalidate a later login', async () => {
    const key = session.userAddressesPath(owner.id);
    put(key, [{ id: 'saved', user_id: owner.id, city: 'Tripoli' }]);
    const reads = [];
    intercept = (method, path) => {
      reads.push([method, path]);
    };
    // Authenticate a truncated record using only the ephemeral fixture key. This
    // exercises the reader's parsing failure separately from an invalid signature.
    const payload = Buffer.from(JSON.stringify(owner).slice(0, -1)).toString('base64url');
    const mac = createHmac('sha256', authSecret).update(payload).digest('base64url');
    const denied = await checked(
      'customer-addresses',
      { current: 'shababuna_customer_session=' + payload + '.' + mac },
      401,
      'authentication_required',
    );
    assert.deepEqual(denied.body, { ok: false, error: 'authentication_required' });
    assert.deepEqual(reads, []);
    const allowed = await checked('customer-addresses');
    assert.deepEqual(allowed.body.addresses, get(key));
    assert.deepEqual(reads, [['GET', key]]);
  });

  test('customer session helpers reject expired logins and malformed identifiers and tolerate absent metadata', (t) => {
    const raw = session.createSessionToken(owner);
    assert.equal(
      session.sessionFromRequest({
        headers: { cookie: ['other=1', 'shababuna_customer_session=' + raw] },
      }).id,
      owner.id,
    );
    assert.equal(session.verifySessionToken(''), null);
    assert.equal(session.verifySessionToken(raw + '.more'), null);
    assert.equal(session.verifySessionToken(raw + 'x'), null);
    assert.equal(
      session.verifySessionToken(session.createSessionToken({ id: '', email: owner.email })),
      null,
    );
    assert.equal(
      session.verifySessionToken(session.createSessionToken({ id: owner.id, email: 'missing' })),
      null,
    );
    t.mock.method(Date, 'now', () => new Date().getTime() + 31 * 86400000);
    assert.equal(session.verifySessionToken(raw), null);
    for (const fn of [
      session.accountIdPath,
      session.userStatePath,
      session.userAddressesPath,
      session.userOrderIndexPath,
    ])
      assert.throws(() => fn(' '), /invalid_account_id/);
    assert.throws(() => session.orderPath('bad'), /invalid_order_number/);
    assert.deepEqual(session.publicCustomer(owner).user_metadata, {});
    assert.equal(session.publicCustomer(owner).confirmed_at, null);
    assert.equal(session.publicCustomer({ ...owner, createdAt: 'then' }).confirmed_at, 'then');
    assert.equal(session.verifyPassword('example', 'old-format'), false);
    assert.throws(() => session.hashPassword(), /weak_password/);
    delete process.env.SHABABUNA_AUTH_SECRET;
    assert.throws(() => session.createSessionToken(owner), /customer_auth_not_configured/);
  });
  test('account changes report interrupted storage writes and invalid post bodies instead of falsely confirming them', async () => {
    await signup();
    await auth(null, 400, 'invalid_action');
    await auth({ action: 'metadata' });
    await auth({ action: 'password' }, 400, 'weak_password');
    await auth({ action: 'signup', email: 'a@example.invalid' }, 400, 'invalid_signup');
    await auth({ action: 'signin', email: owner.email }, 401, 'invalid_credentials');
    let attempts = 0;
    intercept = (method, key) => {
      if (method === 'PUT' && key.startsWith('accounts/by-email/')) {
        attempts++;
        return empty(503);
      }
    };
    const res = await auth(
      { action: 'metadata', metadata: { firstName: 'test' } },
      503,
      'account_service_unavailable',
    );
    assert.equal(res.headers.has('set-cookie'), false);
    assert.equal(attempts, 1);
  });
  test('failed index rollback does not hide the original signup conflict or issue a session', async () => {
    let deleted = false;
    intercept = (method, key) => {
      if (method === 'DELETE') {
        deleted = true;
        return empty(503);
      }
      if (method === 'PUT' && key.startsWith('accounts/by-email/')) return empty(409);
    };
    const res = await auth(
      { action: 'signup', email: 'new@example.invalid', password },
      409,
      'email_exists',
    );
    assert.equal(deleted, true);
    assert.equal(res.headers.has('set-cookie'), false);
  });
  test('guest order endpoints cannot disclose account-owned orders from either native or legacy history', async () => {
    const uid = owner.id;
    for (const fields of [{ owner_kind: 'account' }, { user_id: uid }]) {
      storeReply = () => json({ version: 1, order: row(1, fields) });
      const result = await history.lookupGuestOrder(number(1), owner.email);
      assert.equal(result.state, 'not-found');
      assert.equal(result.order, null);
      put(session.orderPath(number(1)), row(1, fields));
      storeReply = () => empty(404);
      assert.equal((await history.lookupGuestOrder(number(1), owner.email)).state, 'not-found');
    }
    delete process.env.CENTER_VISION_API_BASE_URL;
    assert.equal((await history.lookupGuestOrder(number(1), owner.email)).state, 'not-found');
  });
  test('guest-to-customer boundary rejects a stale account selector and permits only guest-scoped confirmations', async () => {
    const payload = { ...apiOrder(), guestContext: randomUUID() };
    const guestEmail = owner.email;
    const guestRow = row(1, {
      owner_kind: 'guest',
      shipping_summary: { email: guestEmail, address: 'PRIVATE' },
      customer_summary: { name: 'PRIVATE' },
    });
    use(null);
    await checked('order-intake', { body: payload }, 400, 'invalid_owner');
    delete payload.accountId;
    storeReply = (op) =>
      op === 'checkout'
        ? json({ version: 1, order: guestRow, duplicate: false })
        : op === 'order'
          ? json({ version: 1, order: guestRow })
          : empty(503);
    const noToken = await checked('order-intake', { body: payload }, 201);
    assert.equal(noToken.body.guestAccessToken, null);
    assert.match(storeCalls[0].body.principal, /^guest:/);
    const noCredentials = await history.lookupGuestOrder(number(1), guestEmail);
    assert.equal(noCredentials.state, 'success');
    assert.equal(noCredentials.accessToken, '');
    process.env.GUEST_ORDER_ACCESS_SECRET = randomUUID() + randomUUID();
    const saved = await checked('order-intake', { body: payload }, 201);
    const accessToken = saved.body.guestAccessToken;
    assert.ok(accessToken);
    const details = await history.getOrderDetails({ orderNumber: number(1), accessToken });
    assert.equal(details.state, 'success');
    assert.equal(details.accessToken, accessToken);
    assert.equal(JSON.stringify(details.order).includes('PRIVATE'), false);
    assert.equal(JSON.stringify(details.order).includes(guestEmail), false);
    assert.equal(
      (await history.lookupGuestOrder(number(1), 'different@example.invalid')).state,
      'not-found',
    );
    storeReply = () => empty(503);
    assert.equal((await history.lookupGuestOrder(number(1), guestEmail)).state, 'error');
  });
  test('organization profile defaults and state updates preserve the selected account type', async () => {
    const uid = owner.id;
    const org = await state.upsertProfile(uid, { accountType: 'organization' });
    assert.equal(org.organization_name, '');
    assert.equal(org.organization_type, 'club');
    const result = await checked('customer-state', { body: { state: { baseVersion: 0 } } });
    assert.equal(result.body.state.profile.account_type, 'organization');
    await checked('customer-state', { body: null }, 409, 'state_conflict');
    await checked('customer-addresses', {
      body: { action: 'save', address: { ...person, region: undefined, state: 'Tripoli' } },
    });
    await checked('customer-addresses', { body: { action: 'delete', id: 'missing' } });
    const list = await addresses.listAddresses(uid);
    assert.equal(list[0].region, 'Tripoli');
    assert.equal(list[0].is_default, true);
  });
});
