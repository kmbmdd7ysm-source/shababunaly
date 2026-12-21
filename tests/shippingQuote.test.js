import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import quote from '../api/shipping-quote.ts';
import { createGuestOrderToken, guestEmailHash } from '../api/_guest-order-token.ts';
const number = 'SHB-20261220-0000123';
const headers = { origin: 'https://shababuna.ly' };
async function run(body, method = 'POST') {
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
  await quote({ method, headers, body }, response);
  assert.match(response['Cache-Control'], /no-store/);
  return response;
}
test('rejects unauthenticated guest claims, unexpected actions and non-POST requests', async () => {
  assert.equal((await run({}, 'GET')).code, 405);
  assert.equal((await run({ number, action: 'publish' })).code, 400);
  assert.equal(
    (
      await run({
        number,
        action: 'read',
        principal: 'forged',
        email: 'unverified@example.invalid',
      })
    ).code,
    401,
  );
});
test('only forwards order-bound proof and strips internal operator details', async (t) => {
  const keys = [
    'GUEST_ORDER_ACCESS_SECRET',
    'CENTER_VISION_API_BASE_URL',
    'SHABABUNA_STORE_SECRET',
  ];
  const snapshot = new Map(keys.map((k) => [k, process.env[k]]));
  const transport = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = transport;
    for (const [k, v] of snapshot)
      if (v !== undefined) process.env[k] = v;
      else delete process.env[k];
  });
  process.env.GUEST_ORDER_ACCESS_SECRET = randomBytes(32).toString('hex');
  process.env.SHABABUNA_STORE_SECRET = randomBytes(32).toString('hex');
  process.env.CENTER_VISION_API_BASE_URL = 'https://example.invalid/api';
  const email = 'test@example.invalid';
  const accessToken = createGuestOrderToken({ orderNumber: number, email });
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, body: JSON.parse(options.body) };
    return Response.json({
      version: 1,
      number,
      history: [{ reference: 'r1', staffNote: 'private' }],
    });
  };
  assert.equal(
    (await run({ number: 'SHB-20261220-0000124', accessToken, action: 'read' })).code,
    401,
  );
  assert.equal(captured, undefined);
  const result = await run({
    number,
    accessToken,
    action: 'read',
    staffNote: 'ignore',
    credential: { principal: 'forged' },
  });
  assert.equal(result.code, 200);
  assert.equal(Object.hasOwn(result.data.history[0], 'staffNote'), false);
  assert.deepEqual(captured.body, {
    number,
    action: 'read',
    credential: { guestEmailHash: guestEmailHash(email) },
  });
  assert.equal(
    captured.url,
    'https://example.invalid/api/v1/public/store/shababuna/shipping-quote',
  );
  const guestContext = randomUUID();
  globalThis.fetch = async () => new Response('', { status: 409 });
  assert.equal((await run({ number, guestContext, action: 'accept' })).code, 409);
});
