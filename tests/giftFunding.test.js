import assert from 'node:assert/strict';
import { afterEach, describe, it, vi } from './test-api.js';
import handler from '../api/gift-card.ts';

const guestContext = '12345678-0000-4000-8000-123456789abc';
const request = {
  action: 'request',
  guestContext,
  formType: 'gift_card_request',
  turnstileToken: 'test-pass',
  details: { senderEmail: 'gift@example.invalid', method: 'cash', amount: 10000, currency: 'USD' },
};
async function send(body, method = 'POST', headers = {}) {
  const result = {
    headers: {},
    statusCode: 0,
    body: undefined,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
  await handler({ method, body, headers }, result);
  assert.match(result.headers['Cache-Control'], /no-store/);
  return result;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ['TURNSTILE_TEST_MODE', 'SHABABUNA_STORE_SECRET', 'CENTER_VISION_API_BASE_URL'])
    delete process.env[key];
});
describe('gift funding gateway', { concurrency: false }, () => {
  it('fails closed before store access on invalid verification, role, origin or upload size', async () => {
    assert.equal((await send(request, 'GET')).statusCode, 405);
    assert.equal((await send({ action: 'review' })).statusCode, 400);
    assert.equal((await send({ ...request, turnstileToken: '' })).statusCode, 400);
    assert.equal(
      (
        await send({
          ...request,
          accountId: 'untrusted',
          turnstileToken: 'verification-not-configured',
        })
      ).statusCode,
      403,
    );
    assert.equal((await send({ action: 'status' })).statusCode, 403);
    assert.equal(
      (await send({ action: 'submit' }, 'POST', { 'content-length': '5000000' })).statusCode,
      413,
    );
    assert.equal(
      (await send({ action: 'preview' }, 'POST', { origin: 'https://unrelated.invalid' }))
        .statusCode,
      403,
    );
  });
  it('uses a derived guest principal and never forwards role, verification token or guest context', async () => {
    process.env.TURNSTILE_TEST_MODE = 'true';
    process.env.SHABABUNA_STORE_SECRET = 'x'.repeat(64);
    process.env.CENTER_VISION_API_BASE_URL = 'https://center.invalid/api';
    const card = {
      reference: 'GC-0123456789ABCDEF',
      amount: 10000,
      currency: 'USD',
      state: 'AWAITING_FUNDING',
    };
    const calls = [];
    vi.stubGlobal('fetch', async (url, opts) => {
      calls.push([url, JSON.parse(opts.body)]);
      return { ok: true, status: 200, json: async () => ({ version: 1, result: card }) };
    });
    const result = await send({ ...request, principal: 'forged' });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body, { ok: true, result: card });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'https://center.invalid/api/v1/public/store/shababuna/gift');
    assert.match(calls[0][1].principal, /^guest:[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(calls[0][1]).sort(), ['action', 'details', 'principal']);
  });
  it('preserves privacy when the payment service is unavailable', async () => {
    const data = await send({ action: 'balance', code: 'PRIVATE-CODE' });
    assert.equal(data.statusCode, 503);
    assert.deepEqual(data.body, { ok: false });
  });
});
