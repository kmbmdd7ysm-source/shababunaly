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
  it('requires a confirmed Libyan gift destination and forwards only the verified guest request', async () => {
    process.env.TURNSTILE_TEST_MODE = 'true';
    process.env.SHABABUNA_STORE_SECRET = 'x'.repeat(64);
    process.env.CENTER_VISION_API_BASE_URL = 'https://center.invalid/api';
    const result = {
      reference: 'GC-0123456789ABCDEF',
      state: 'AWAITING_FUNDING',
      fundingState: 'AWAITING_BANK_INSTRUCTIONS',
      method: 'bank_transfer',
      currency: 'USD',
      amount: 10000,
    };
    const calls = [];
    vi.stubGlobal('fetch', async (_url, opts) => {
      calls.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ version: 1, result }) };
    });
    const submit = (country) =>
      send(
        { ...request, details: { ...request.details, method: 'bank_transfer', country } },
        'POST',
        { 'user-agent': 'gift-bank-fixture' },
      );
    for (const country of [undefined, 'IT', 'LYD'])
      assert.equal((await submit(country)).statusCode, 400);
    assert.equal(calls.length, 0);
    const response = await submit('LY');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { ok: true, result });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].details.country, 'LY');
    assert.match(calls[0].principal, /^guest:[0-9a-f]{64}$/);
    assert.equal('bank' in response.body.result, false);
  });
  it('keeps older gift snapshots private and limits released instructions to the owner funding workflow', async () => {
    process.env.SHABABUNA_STORE_SECRET = 'x'.repeat(64);
    process.env.CENTER_VISION_API_BASE_URL = 'https://center.invalid/api';
    const bank = {
      bank: 'Sample bank',
      account: 'LY' + '0'.repeat(23),
      currency: 'LYD',
      instructions: 'Transfer in LYD',
      reference: 'Include the request reference',
      hours: 24,
    };
    const card = {
      rejection: 'Review by Private Holder',
      reference: 'GC-0123456789ABCDEF',
      state: 'AWAITING_FUNDING',
      method: 'bank_transfer',
      amount: 10000,
      currency: 'LYD',
      createdAt: new Date().toISOString(),
      bank: {
        ...bank,
        beneficiary: 'Private Holder',
        identifier: 'private',
        configuredBy: 'private',
      },
    };
    vi.stubGlobal('fetch', async () => Response.json({ version: 1, result: card }));
    const read = async (action = 'status') => {
      const response = await send({ action, guestContext, reference: card.reference });
      assert.equal(response.statusCode, 200);
      assert.doesNotMatch(JSON.stringify(response.body), /private|beneficiary|configuredBy/i);
      return response.body.result.bank;
    };
    assert.deepEqual(await read(), bank);
    for (const action of ['options', 'preview', 'balance'])
      assert.equal(await read(action), undefined);
    delete card.rejection;
    card.bank = { ...bank, hours: undefined };
    assert.equal(await read(), undefined);
    card.currency = 'USD';
    card.bank = { ...bank, account: 'Example account', currency: 'USD' };
    assert.deepEqual(await read(), card.bank);
    card.currency = 'EUR';
    card.bank = { ...card.bank, currency: 'EUR' };
    assert.equal(await read(), undefined);
    card.currency = bank.currency;
    card.bank = bank;
    assert.deepEqual(await read(), bank);
    card.fundingState = 'AWAITING_BANK_INSTRUCTIONS';
    assert.equal(await read(), undefined);
    card.fundingState = 'AWAITING_TRANSFER';
    card.expiresAt = '2001-01-01T00:00:00Z';
    assert.equal(await read(), undefined);
    card.expiresAt = '2099-01-01T00:00:00Z';
    card.state = 'UNDER_REVIEW';
    assert.equal(await read(), undefined);
  });
  it('keeps conflict and malformed upstream results private, and never reports a failed receipt as accepted', async () => {
    process.env.SHABABUNA_STORE_SECRET = 'x'.repeat(64);
    process.env.CENTER_VISION_API_BASE_URL = 'https://center.invalid/api';
    const submission = {
      action: 'submit',
      guestContext,
      reference: 'GC-0123456789ABCDEF',
      pixels: 'RECEIPT-BYTES',
    };
    const responses = [
      { status: 409 },
      { status: 400 },
      ...[[{ secret: 'test' }], null, 'invalid'].map((result) => ({
        ok: true,
        status: 200,
        json: async () => ({ version: 1, result }),
      })),
    ];
    vi.stubGlobal('fetch', async () => {
      if (responses.length) return responses.shift();
      throw 'RECEIPT-BYTES';
    });
    for (const code of [409, 400, 503, 503, 503, 400]) {
      const response = await send(submission);
      assert.equal(response.statusCode, code);
      assert.deepEqual(response.body, { ok: false });
    }
    assert.equal((await send({ action: { toString: 123 } })).statusCode, 400);
  });
});
