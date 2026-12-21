import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import submit from '../api/bank-receipt.ts';
import { setSessionCookie } from '../api/_customer-session.ts';
import { createGuestOrderToken, guestEmailHash } from '../api/_guest-order-token.ts';
import { accountPrincipal } from '../api/_store.ts';

const number = 'SHB-20261220-0000123';
const email = 'buyer@example.invalid';
const receipt = {
  number,
  minor: 1251,
  currency: 'LYD',
  pixels: Buffer.from([0, 1, 0, 1, 20, 30, 40]).toString('base64'),
};

function storeMock(t, reply = () => Response.json({ version: 1, submitted: true })) {
  const config = {
    GUEST_ORDER_ACCESS_SECRET: randomBytes(32).toString('hex'),
    SHABABUNA_STORE_SECRET: randomBytes(32).toString('hex'),
    SHABABUNA_AUTH_SECRET: randomBytes(32).toString('hex'),
    CENTER_VISION_API_BASE_URL: 'https://example.invalid/api',
    SUPABASE_URL: '',
  };
  for (const [name, value] of Object.entries(config)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }
  return t.mock.method(globalThis, 'fetch', async (...args) => reply(...args)).mock;
}

async function run(body, headers = {}, method = 'POST') {
  const response = {
    status(code) {
      this.code = code;
      return this;
    },
    setHeader(k, v) {
      this[k] = v;
    },
    json(data) {
      this.data = data;
      return this;
    },
  };
  await submit(
    {
      method,
      body,
      headers: { origin: 'https://shababuna.ly', 'user-agent': randomUUID(), ...headers },
    },
    response,
  );
  assert.deepEqual(response['Cache-Control'].split(', ').sort(), ['no-store', 'private']);
  return response;
}

test('rejects unsafe receipt requests before contacting the store', async (t) => {
  const requests = storeMock(t);
  const body = { ...receipt, guestContext: randomUUID() };
  assert.equal((await run(body, {}, 'GET')).code, 405);
  assert.equal((await run(body, { origin: 'https://other.invalid' })).code, 403);
  assert.equal((await run(body, { 'content-length': '3904097' })).code, 413);
  for (const change of [
    { number: 'SHB-1' },
    { number: [number] },
    { minor: 0 },
    { minor: -100 },
    { minor: 1.2 },
    { minor: '100' },
    { minor: Number.MAX_SAFE_INTEGER + 1 },
    { currency: 'EUR' },
    { currency: ['LYD'] },
    { pixels: [] },
    { pixels: 'a'.repeat(11) },
    { pixels: 'a'.repeat(3900001) },
  ])
    assert.equal((await run({ ...body, ...change })).code, 400, Object.keys(change)[0]);
  assert.equal(requests.callCount(), 0);
});

test('receipt attempts are limited even for invalid requests', async (t) => {
  const requests = storeMock(t);
  const headers = { 'user-agent': randomUUID() };
  for (let i = 0; i < 8; i++) assert.equal((await run(null, headers)).code, 400);
  const limited = await run({ ...receipt, guestContext: randomUUID() }, headers);
  assert.equal(limited.code, 429);
  assert.ok(Number(limited['Retry-After']) > 0);
  assert.equal(requests.callCount(), 0);
});

test('order-bound guest link sends only verified identity and receipt fields, hiding staff data', async (t) => {
  const requests = storeMock(t, () =>
    Response.json({ version: 1, submitted: true, duplicate: true, staffNote: 'internal' }),
  );
  const accessToken = createGuestOrderToken({ orderNumber: number, email });
  const body = {
    ...receipt,
    accessToken,
    credential: { principal: 'forged' },
    email: 'other@example.invalid',
    approved: true,
  };
  assert.equal((await run({ ...body, number: 'SHB-20261220-0000124' })).code, 401);
  assert.equal((await run({ ...body, accessToken: 'forged' })).code, 401);
  const result = await run({ ...body, guestContext: randomUUID() });
  assert.equal(result.code, 200);
  assert.deepEqual(result.data, { ok: true, duplicate: true });
  assert.equal(requests.callCount(), 1);
  const [url, options] = requests.calls[0].arguments;
  assert.equal(url, 'https://example.invalid/api/v1/public/store/shababuna/bank-receipt');
  assert.equal(options.method, 'POST');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, 'Bearer ' + process.env.SHABABUNA_STORE_SECRET);
  assert.deepEqual(JSON.parse(options.body), {
    ...receipt,
    credential: { guestEmailHash: guestEmailHash(email) },
  });
});

test('signed in users cannot change account or bypass ownership via guest credentials', async (t) => {
  const requests = storeMock(t);
  const accountId = randomUUID();
  const session = {
    setHeader(k, v) {
      this[k] = v;
    },
  };
  setSessionCookie(session, { id: accountId, email });
  const headers = { cookie: session['Set-Cookie'].split(';')[0] };
  const body = {
    ...receipt,
    accessToken: createGuestOrderToken({ orderNumber: number, email }),
    guestContext: randomUUID(),
    accountId,
  };
  assert.equal((await run(body)).code, 401);
  for (const change of [
    { accountId: null },
    { accountId: randomUUID() },
    { email: 'other@example.invalid' },
  ]) {
    assert.equal((await run({ ...body, ...change }, headers)).code, 401);
  }
  assert.deepEqual((await run(body, headers)).data, { ok: true, duplicate: false });
  assert.equal(requests.callCount(), 1);
  assert.deepEqual(JSON.parse(requests.calls[0].arguments[1].body), {
    ...receipt,
    credential: { principal: accountPrincipal(accountId) },
  });
});

test('guest checkout uses a hashed context and distinguishes conflicts from uncertain delivery', async (t) => {
  const replies = [
    () => Response.json({ staffNote: 'private' }, { status: 409 }),
    () => Response.json({ version: 1, submitted: false }),
    () => Response.json({ version: 2, submitted: true }),
    () => {
      throw new Error('offline');
    },
  ];
  const requests = storeMock(t, () => replies.shift()());
  const guestContext = randomUUID();
  const body = { ...receipt, currency: 'USD', guestContext, principal: 'forged' };
  for (const status of [409, 503, 503, 503]) {
    const result = await run(body);
    assert.equal(result.code, status);
    assert.deepEqual(result.data, { ok: false });
  }
  assert.equal(requests.callCount(), 4);
  assert.deepEqual(JSON.parse(requests.calls[0].arguments[1].body), {
    ...receipt,
    currency: 'USD',
    credential: { principal: 'guest:' + createHash('sha256').update(guestContext).digest('hex') },
  });
});
