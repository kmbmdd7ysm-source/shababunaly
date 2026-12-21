import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import create from '../api/create-session.ts';
import createQuote from '../api/create-quote-session.ts';
import createSpecial from '../api/create-special-request-session.ts';
import retry from '../api/retry-order-payment.ts';
import { getPaymentAdapter } from '../api/payments/registry.ts';
import {
  useProviderFixtures,
  admin,
  execute,
  req,
  row,
  post,
  query,
  ref,
  guest,
  quote,
  special,
  rest,
  email,
  json,
  sha,
  apiKey,
  service,
  site,
  secret,
  invalidOrigin,
  enableCV,
  enableGateway,
  disableDB,
  intent,
  checkout,
  redirect,
  idempotencyKey,
} from './api-fixtures/provider.mjs';

describe('Hosted checkout sessions', () => {
  useProviderFixtures();

  const method = 'online_card';
  const customer = { paymentMethod: method, customerEmail: email };
  const request = {
    ...customer,
    orderNumber: ref,
    guestContext: guest,
    amount: 0.01,
    currency: 'EUR',
    transaction: 'untrusted',
    principal: 'ignored',
  };
  const data = {
    version: 1,
    number: ref,
    amount: 24866,
    currency: 'LYD',
    paid: 2300,
    plan: 'deposit',
    key: 'trusted-intent',
    customerEmail: email,
  };
  const trusted = {
    id: 'order-id',
    order_number: ref,
    customer_email: email,
    currency: 'USD',
    amount_due_now: 12.25,
    payment_method: method,
    payment_status: 'pending',
    order_status: 'awaiting_payment',
    idempotency_key: idempotencyKey,
    amount_paid: 5,
    payment_stage: 'final',
    remaining_balance: 12.25,
  };
  const orderRow = (data = trusted, status) => row(query(rest + 'orders'), [data], status);
  const validSession = { url: redirect, id: 'session-42' };
  const intentRow = (dataPart = {}, status) => post(intent, { ...data, ...dataPart }, status);
  const sessionRow = (patch = {}, status) => post(checkout, { ...validSession, ...patch }, status);
  const boundRow = (bound = true) => post(intent, { version: 1, bound });
  const run = (body, status, error, queue = [], headers) =>
    execute(create, req(body, headers), status, error, queue);
  const expires = '2000-01-01T00:00:00Z';
  const future = '2100-01-01T00:00:00Z';
  test('all checkout flows enforce method, origin, size, rate limits, input structure and adapter configuration', async () => {
    for (const [handler, fields, reason] of [
      [create, { orderNumber: ref }, 'invalid_checkout_request'],
      [createQuote, { quoteNumber: quote }, 'invalid_quote_payment_request'],
      [createSpecial, { requestNumber: special }, 'invalid_special_request_payment'],
    ]) {
      const valid = { ...fields, ...customer };
      await execute(handler, { method: 'DELETE' }, 405, 'method_not_allowed');
      await execute(handler, req(valid, invalidOrigin), 403, 'origin_not_allowed');
      await execute(handler, req(valid, { 'content-length': '16001' }), 413, 'request_too_large');
      await execute(handler, req(valid), 429, 'rate_limited', [], false);
      await execute(handler, req(undefined), 400, reason);
      await execute(handler, req(customer), 400, reason);
      await execute(handler, req({ ...valid, paymentMethod: 'cash' }), 400, reason);
      delete process.env.PAYMENTS_SECRET_KEY;
      await execute(handler, req(valid), 503, 'payment_provider_not_connected');
      enableGateway();
    }
  });
  test('native provider readiness, callback, refund, retrieval and signature requirements fail before intent creation', async () => {
    for (const name of [
      'SHABABUNA_PROVIDER_READY',
      'SHABABUNA_PAYMENT_CALLBACKS_ENABLED',
      'PAYMENTS_WEBHOOK_SECRET',
      'PAYMENTS_REFUND_URL',
      'PAYMENTS_RETRIEVE_URL',
      'PAYMENTS_SESSION_URL',
    ]) {
      enableCV();
      enableGateway();
      delete process.env[name];
      await run(request, 503, 'payment_provider_not_connected');
    }
  });
  test('native intent requires authenticated principal and server-issued number, currency, amount and key', async () => {
    enableCV();
    for (const patch of [{ accountId: 'forged' }, { guestContext: '' }]) {
      await run({ ...request, ...patch }, 503, 'payment_session_unavailable');
    }
    for (const patch of [
      { number: ref + '0' },
      { currency: 'EUR' },
      { amount: 0 },
      { amount: 0.1 },
      { amount: -10 },
      { amount: 2 ** 53 },
      { key: null },
    ])
      await run(request, 409, 'order_not_payable', [intentRow(patch)]);
    process.env.SITE_URL = 'http://fixture-shop.invalid';
    await run(request, 409, 'order_not_payable', [intentRow()]);
  });
  test('native checkout binds transaction, principal and both monetary snapshots before exposing provider URL for each adapter', async () => {
    enableCV();
    enableGateway('LIBYAN_BANK_CARD');
    for (const paymentMethod of [method, 'libyan_bank_card']) {
      const {
        calls: [start, createProvider, bind],
      } = await run({ ...request, paymentMethod }, 200, { url: redirect, orderNumber: ref }, [
        intentRow(),
        sessionRow(),
        boundRow(),
      ]);
      const base = { number: ref, method: paymentMethod, principal: 'guest:' + sha(guest) };
      assert.deepEqual(json(start), base);
      assert.equal(start.init.headers.Authorization, 'Bearer ' + secret);
      assert.equal(createProvider.init.headers['Idempotency-Key'], 'trusted-intent');
      assert.equal(createProvider.init.headers.Authorization, 'Bearer ' + apiKey);
      assert.deepEqual(json(createProvider), {
        paymentMethod,
        provider: paymentMethod,
        trustedOrder: {
          orderNumber: ref,
          customerEmail: email,
          currency: 'LYD',
          amountMinor: 24866,
          amount: 248.66,
          paymentPlan: 'deposit',
          amountPaid: 23,
        },
        successUrl: site + '/checkout/success?order=' + ref,
        cancelUrl: site + '/checkout/cancelled?order=' + ref,
      });
      assert.deepEqual(json(bind), {
        ...base,
        expectedMinor: 24866,
        expectedPaid: 2300,
        transaction: 'session-42',
      });
    }
  });
  test('unbound transactions, invalid provider responses and CV conflicts never expose a payment URL or fall back to legacy orders', async () => {
    enableCV();
    for (const badSession of [
      { id: '' },
      { url: 'http://provider.invalid/test' },
      { url: 'https://user@provider.invalid' },
      { url: 'https://:pass@provider.invalid' },
    ]) {
      await run(request, 503, { error: 'payment_session_unavailable' }, [
        intentRow(),
        sessionRow(badSession),
      ]);
    }
    for (const [queue, status] of [
      [[intentRow({}, 409)], 409],
      [[intentRow({}, 500)], 503],
      [[intentRow(), sessionRow({}, 429)], 503],
      [[intentRow(), sessionRow(), boundRow(false)], 503],
      [[intentRow(), sessionRow(), post(intent, {}, 409)], 409],
      [[intentRow(), sessionRow(), post(intent, {}, 500)], 503],
    ]) {
      await run(request, status, { error: 'payment_session_unavailable' }, queue);
    }
  });
  test('legacy trusted order selection rejects unknown orders, disconnected services, timeouts, expired shipping or payment and paid/cancelled orders', async () => {
    await run(request, 404, 'trusted_order_not_found', [row(query(rest + 'orders'), [])]);
    await run(request, 502, 'trusted_order_lookup_failed', [orderRow({}, 503)]);
    await run(request, 502, 'offline', [{ ...orderRow(), error: 'offline' }]);
    await run(request, 502, 'lookup_unavailable', [
      { ...orderRow(), error: { status: 0, message: 'lookup_unavailable' } },
    ]);
    for (const patch of [
      { payment_method: 'cash' },
      { shipping_quote_required: true },
      { shipping_quote_expires_at: expires },
      { payment_expires_at: expires },
      { currency: 'LYD' },
      { amount_due_now: 'unknown' },
      { amount_due_now: 0 },
      { payment_status: 'paid' },
      { payment_status: null },
      { order_status: 'cancelled' },
      { order_status: null },
    ]) {
      await run(request, 409, 'order_not_payable', [orderRow({ ...trusted, ...patch })]);
    }
    for (const customerEmail of ['', 'wrong@example.test'])
      await run({ ...request, customerEmail }, 403, 'order_customer_mismatch', [orderRow()]);
    disableDB();
    await run(request, 503, 'trusted_order_store_not_connected');
  });
  test('legacy checkout uses server due, currency and stage-specific idempotency by trusted order or request ID', async () => {
    for (const idLookup of [false, true]) {
      const source = {
        ...trusted,
        payment_status: idLookup ? 'partially_paid' : 'failed',
        order_status: idLookup ? 'final_payment_required' : 'received',
        shipping_quote_expires_at: future,
        payment_expires_at: future,
      };
      const queryBody = idLookup ? { ...request, orderNumber: undefined, idempotencyKey } : request;
      const {
        calls: [select, created],
      } = await run(queryBody, 200, { url: redirect, orderNumber: ref }, [
        orderRow(source),
        sessionRow(),
      ]);
      assert.equal(
        new URL(select.url).searchParams.get(idLookup ? 'idempotency_key' : 'order_number'),
        'eq.' + (idLookup ? idempotencyKey : ref),
      );
      assert.equal(select.init.headers.apikey, service);
      assert.equal(created.init.headers['Idempotency-Key'], idempotencyKey + ':final:5.00:12.25');
      assert.deepEqual(json(created).trustedOrder, {
        id: 'order-id',
        orderNumber: ref,
        idempotencyKey,
        customerEmail: email,
        currency: 'USD',
        amount: 12.25,
        amountMinor: 1225,
        amountPaid: 5,
        remainingBalance: 12.25,
      });
    }
    await run(request, 429, 'provider_rejected', [orderRow(), sessionRow({}, 429)]);
    await run(request, 502, 'provider_missing_checkout_url', [
      orderRow(),
      sessionRow({ url: 'http://gateway.invalid' }),
    ]);
  });
  const quoteReq = { ...customer, quoteNumber: quote, amount: 0.01 };
  const quoteData = {
    id: 'q1',
    quote_number: quote,
    status: 'deposit_required',
    currency: 'USD',
    request_data: { customerEmail: email },
    amount_due_now: 12.34,
    amount_paid: 1,
    outstanding_balance: 17,
  };
  const specialReq = { ...customer, requestNumber: special, amount: 0.01 };
  const specialData = {
    id: 's1',
    request_number: special,
    customer_decision: 'accepted',
    status: 'awaiting_payment',
    quote_total: 9.25,
    currency: 'LYD',
    customer_email: email,
  };
  const qRow = (patch = {}, status) =>
    row(query(rest + 'quote_requests'), [{ ...quoteData, ...patch }], status);
  const sRow = (patch = {}, status) =>
    row(query(rest + 'special_requests'), [{ ...specialData, ...patch }], status);
  test('trusted quotes reject non-payable states, expired quotes, mismatched owners, upstream errors and missing checkout adapters', async () => {
    for (const patch of [
      { status: 'paid' },
      { status: null },
      { currency: 'EUR' },
      { expires_at: expires },
      { amount_due_now: 0 },
      { amount_due_now: 'x' },
    ])
      await execute(createQuote, req(quoteReq), 409, 'quote_not_payable', [qRow(patch)]);
    await execute(
      createQuote,
      req({ ...quoteReq, customerEmail: 'wrong@example.test' }),
      403,
      'quote_customer_mismatch',
      [qRow()],
    );
    await execute(createQuote, req(quoteReq), 404, 'quote_not_found', [
      row(query(rest + 'quote_requests'), []),
    ]);
    await execute(createQuote, req(quoteReq), 502, 'trusted_quote_lookup_failed', [qRow({}, 500)]);
    await execute(createQuote, req(quoteReq), 502, 'provider_rejected', [
      qRow(),
      sessionRow({}, 500),
    ]);
    disableDB();
    await execute(createQuote, req(quoteReq), 503, 'trusted_quote_store_not_connected');
  });
  test('both quote deposit and final payment sessions bind trusted server totals, balance, customer and distinct idempotency', async () => {
    for (const status of ['deposit_required', 'final_payment_required']) {
      const data =
        status === 'deposit_required'
          ? { expires_at: future }
          : {
              status,
              request_data: { email },
              outstanding_balance: undefined,
              remaining_balance: 17,
            };
      const {
        calls: [lookup, created],
      } = await execute(createQuote, req(quoteReq), 200, { url: redirect, quoteNumber: quote }, [
        qRow(data),
        sessionRow(),
      ]);
      assert.equal(new URL(lookup.url).searchParams.get('quote_number'), 'eq.' + quote);
      assert.equal(created.init.headers['Idempotency-Key'], 'quote:q1:' + status + ':1.00:12.34');
      assert.deepEqual(json(created).trustedOrder, {
        entityType: 'quote',
        id: 'q1',
        quoteNumber: quote,
        customerEmail: email,
        currency: 'USD',
        amount: 12.34,
        amountMinor: 1234,
        status,
        amountPaid: 1,
        outstandingBalance: 17,
      });
    }
  });
  test('only accepted, unexpired, customer-matched special requests can create payment sessions', async () => {
    for (const patch of [
      { status: 'paid' },
      { customer_decision: 'rejected' },
      { quote_expires_at: expires },
      { quote_total: 0 },
      { quote_total: 'x' },
    ])
      await execute(createSpecial, req(specialReq), 409, 'special_request_not_payable', [
        sRow(patch),
      ]);
    await execute(
      createSpecial,
      req({ ...specialReq, customerEmail: 'wrong@example.test' }),
      403,
      'special_request_customer_mismatch',
      [sRow()],
    );
    await execute(createSpecial, req(specialReq), 404, 'special_request_not_found', [
      row(query(rest + 'special_requests'), []),
    ]);
    await execute(createSpecial, req(specialReq), 502, 'trusted_request_lookup_failed', [
      sRow({}, 500),
    ]);
    await execute(createSpecial, req(specialReq), 429, 'provider_rejected', [
      sRow(),
      sessionRow({}, 429),
    ]);
    const {
      calls: [lookup, created],
    } = await execute(
      createSpecial,
      req(specialReq),
      200,
      { url: redirect, requestNumber: special },
      [sRow({ quote_expires_at: future }), sessionRow()],
    );
    assert.equal(new URL(lookup.url).searchParams.get('request_number'), 'eq.' + special);
    assert.equal(created.init.headers['Idempotency-Key'], 'special-request:s1:9.25');
    assert.deepEqual(json(created).trustedOrder, {
      entityType: 'special_request',
      id: 's1',
      requestNumber: special,
      customerEmail: email,
      currency: 'LYD',
      amount: 9.25,
      amountMinor: 925,
      status: 'awaiting_payment',
    });
    disableDB();
    await execute(createSpecial, req(specialReq), 503, 'trusted_request_store_not_connected');
  });
  test('legacy checkout handlers fail safely if a registered adapter loses its checkout function at runtime', async (t) => {
    const adapter = getPaymentAdapter(method),
      original = adapter.createSession;
    t.after(() => {
      adapter.createSession = original;
    });
    adapter.createSession = undefined;
    for (const [handler, body, lookup] of [
      [create, request, orderRow()],
      [createQuote, quoteReq, qRow()],
      [createSpecial, specialReq, sRow()],
    ])
      await execute(handler, req(body), 503, 'payment_provider_not_connected', [lookup]);
    await execute(
      retry,
      req({ orderNumber: ref }, { authorization: 'Bearer customer' }),
      503,
      'payment_recovery_unavailable',
      [orderRow({ ...trusted, user_id: 'fixture-staff' }), admin('customer')],
    );
  });
  test('every legacy checkout path can use a disconnected provider error mapper and returns a bounded code', async (t) => {
    const adapter = getPaymentAdapter(method),
      original = adapter.mapError;
    t.after(() => {
      adapter.mapError = original;
    });
    for (const [mode, reason] of [
      [undefined, 'payment_session_failed'],
      [() => ({ code: 'declined' }), 'declined'],
    ]) {
      adapter.mapError = mode;
      for (const [handler, body, lookup] of [
        [create, request, orderRow()],
        [createQuote, quoteReq, qRow()],
        [createSpecial, specialReq, sRow()],
      ]) {
        await execute(handler, req(body), 502, { error: reason }, [lookup, sessionRow({}, 500)]);
      }
    }
  });
  test('legacy session checks safely handle stale owner metadata. Missing optional balances preserve initial idempotency and trusted redirect origin', async () => {
    await run(request, 404, 'trusted_order_not_found', [row(query(rest + 'orders'), {})]);
    await run(request, 403, 'order_customer_mismatch', [
      orderRow({ ...trusted, customer_email: null }),
    ]);
    await execute(createQuote, req(quoteReq), 403, 'quote_customer_mismatch', [
      qRow({ request_data: null }),
    ]);
    delete process.env.SITE_URL;
    const {
      calls: [, simple],
    } = await run(request, 200, { url: redirect, orderNumber: ref }, [
      orderRow({ ...trusted, amount_paid: null, remaining_balance: null, payment_stage: null }),
      sessionRow(),
    ]);
    assert.equal(simple.init.headers['Idempotency-Key'], idempotencyKey + ':initial:0.00:12.25');
    assert.equal(new URL(json(simple).successUrl).origin, 'https://shababuna.ly');
    const {
      calls: [, q],
    } = await execute(createQuote, req(quoteReq), 200, { url: redirect, quoteNumber: quote }, [
      qRow({ amount_paid: null, outstanding_balance: null }),
      sessionRow(),
    ]);
    assert.equal(json(q).trustedOrder.amountPaid, 0);
    assert.equal(json(q).trustedOrder.outstandingBalance, 0);
    assert.equal(q.init.headers['Idempotency-Key'], 'quote:q1:deposit_required:0.00:12.34');
    const {
      calls: [, specialCall],
    } = await execute(
      createSpecial,
      req(specialReq),
      200,
      { url: redirect, requestNumber: special },
      [sRow({ currency: null }), sessionRow()],
    );
    assert.equal(json(specialCall).trustedOrder.currency, 'USD');
    enableCV();
    const {
      calls: [, native],
    } = await run(request, 200, { url: redirect, orderNumber: ref }, [
      intentRow(),
      sessionRow(),
      boundRow(),
    ]);
    assert.equal(new URL(json(native).successUrl).origin, 'https://shababunaly.vercel.app');
  });
});
