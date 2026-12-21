import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import handler, { paymentMetric } from '../api/payment-webhook.ts';
import { getPaymentAdapter } from '../api/payments/registry.ts';
import {
  useProviderFixtures,
  execute,
  post,
  ref,
  quote,
  rest,
  blob,
  json,
  sha,
  service,
  secret,
  enableCV,
  enableGateway,
  enableAnalytics,
  disableDB,
  hmac,
  event,
} from './api-fixtures/provider.mjs';

describe('Payment callback responses', () => {
  useProviderFixtures();

  const baseline = {
    id: 'event-1',
    type: 'payment.succeeded',
    data: {
      object: {
        amount_received: 2782,
        metadata: { orderNumber: ref },
        payment_intent: 'tx-777',
        currency: 'usd',
      },
    },
  };
  const make = (overrides = {}) => ({
    ...baseline,
    data: { object: { ...baseline.data.object, ...overrides } },
  });
  function callback(payload = baseline, options = {}) {
    const raw = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
    const headers = {
      'x-payment-provider': 'online_card',
      'x-shababuna-signature': hmac(raw),
      ...options.headers,
    };
    return {
      method: 'POST',
      raw,
      async *[Symbol.asyncIterator]() {
        yield raw.subarray(0, 3);
        yield new Uint8Array(raw.subarray(3));
      },
      ...options,
      headers,
    };
  }
  const run = (request, status, data, queue = []) => execute(handler, request, status, data, queue);
  const rpc = (name, body, status) =>
    post(rest + 'rpc/apply_verified_' + name + '_event', body, status);
  const validStore = { version: 1, duplicate: false, paymentStatus: 'PAID' };
  test('webhook checks HTTP method, bounded raw stream, provider, signature before JSON and signed JSON syntax', async () => {
    await run({ method: 'GET' }, 405, 'method_not_allowed');
    await run(callback('x'.repeat(128001)), 413, 'request_too_large');
    for (const error of ['broken_stream', new Error('stream_cancelled')]) {
      await run(
        {
          method: 'POST',
          async *[Symbol.asyncIterator]() {
            yield Buffer.from('{');
            throw error;
          },
        },
        400,
        'invalid_request_body',
      );
    }
    await run(
      callback(baseline, { headers: { 'x-payment-provider': 'offline' } }),
      400,
      'unknown_payment_provider',
    );
    await run(
      callback('broken', { headers: { 'x-shababuna-signature': 'wrong' } }),
      401,
      'invalid_webhook_signature',
    );
    await run(callback('broken'), 400, 'invalid_json');
    await run(
      callback('broken', {
        headers: { 'x-payment-provider': undefined },
        query: { provider: 'online_card' },
      }),
      400,
      'invalid_json',
    );
    await run(
      callback(baseline, {
        headers: { 'x-shababuna-signature': hmac(' ' + JSON.stringify(baseline)) },
      }),
      401,
      'invalid_webhook_signature',
    );
    const missing = callback();
    delete missing.headers;
    missing.query = { provider: ['online_card'] };
    await run(missing, 401, 'invalid_webhook_signature');
  });
  test('unsupported fields, incomplete references, negative or zero money and malformed metadata never reach either ledger', async () => {
    enableCV();
    for (const [payload, why] of [
      [{ ...baseline, type: 'unknown' }, 'unsupported_provider_event'],
      [make({ amount_received: -1 }), 'invalid_provider_amount'],
      [{ ...baseline, id: '' }],
      [make({ metadata: { orderNumber: 'BAD' } })],
      [make({ metadata: { entityType: 'quote' } })],
      [make({ metadata: { quoteNumber: 'QT-bad' } })],
      [make({ metadata: {} })],
      [make({ amount_received: 0 })],
      [make({ payment_intent: undefined })],
      [make({ amount_received: 0.1 })],
      [make({ amount_received: 17.125 })],
      [make({ amount_received: Number.MAX_SAFE_INTEGER * 2 })],
    ]) {
      await run(callback(payload), 400, why || 'invalid_payment_event');
    }
  });
  test('normalized provider events require a status; a disconnected adapter returns 503 without any downstream writes', async (t) => {
    const adapter = getPaymentAdapter('online_card');
    const original = adapter.normalizeEvent;
    t.after(() => {
      adapter.normalizeEvent = original;
    });
    adapter.normalizeEvent = undefined;
    await run(callback(), 503, 'payment_provider_not_connected');
    adapter.normalizeEvent = (payload) => ({ ...original(payload), eventStatus: '' });
    await run(callback(), 400, 'invalid_payment_event');
    adapter.normalizeEvent = () => {
      throw 'provider_event_unavailable';
    };
    await run(callback(), 400, 'provider_event_unavailable');
  });
  test('native callback gate, malformed responses, order conflicts and abandoned upstream connections never fall back to legacy order writes', async () => {
    enableCV();
    delete process.env.SHABABUNA_PAYMENT_CALLBACKS_ENABLED;
    await run(callback(), 503, 'store_callbacks_disabled');
    enableCV();
    for (const [response, status] of [
      [post(event, {}, 400), 409],
      [post(event, {}, 409), 409],
      [post(event, {}, 503), 503],
      [post(event, { version: 2 }), 503],
      [post(event, { version: 1, duplicate: false }), 503],
      [post(event, { version: 1, paymentStatus: 'paid' }), 503],
      [{ ...post(event), error: new Error('offline') }, 503],
    ]) {
      await run(callback(), status, 'store_callback_unconfirmed', [response]);
    }
  });
  test('successful native callbacks deliver the signed payload digest, exact minor units and transaction; a duplicate response is preserved', async () => {
    enableCV();
    for (const duplicate of [false, true]) {
      const request = callback(baseline, {
        headers: { 'x-payment-provider': ['ONLINE_CARD', 'ignored'] },
      });
      const {
        calls: [call],
      } = await run(
        request,
        200,
        {
          ok: true,
          duplicate,
          eventKind: 'payment',
          entityType: 'order',
          referenceNumber: ref,
          paymentStatus: 'paid',
        },
        [post(event, { ...validStore, duplicate })],
      );
      assert.deepEqual(json(call), {
        number: ref,
        method: 'online_card',
        id: 'event-1',
        transaction: 'tx-777',
        currency: 'USD',
        minor: 2782,
        status: 'succeeded',
        payloadHash: sha(request.raw),
      });
      assert.equal(call.init.redirect, 'error');
      assert.equal(call.init.headers.Authorization, 'Bearer ' + secret);
    }
  });
  test('second adapter accepts a signed LYD refund and normalizes major units using the provider declaration', async () => {
    enableCV();
    enableGateway('LIBYAN_BANK_CARD');
    process.env.LIBYAN_BANK_CARD_WEBHOOK_AMOUNT_UNIT = 'major';
    const refund = {
      ...make({ currency: 'lyd', amount_refunded: 11.52 }),
      type: 'refund.succeeded',
    };
    const request = callback(refund, {
      query: { provider: ['libyan_bank_card'] },
      headers: {
        'x-payment-provider': undefined,
        'x-shababuna-signature': 'sha256=' + hmac(JSON.stringify(refund), undefined, 'base64'),
      },
    });
    const {
      calls: [call],
    } = await run(
      request,
      200,
      {
        ok: true,
        duplicate: false,
        eventKind: 'refund',
        entityType: 'order',
        referenceNumber: ref,
        paymentStatus: 'refunded',
      },
      [post(event, { ...validStore, paymentStatus: 'REFUNDED' })],
    );
    assert.deepEqual(json(call), {
      number: ref,
      method: 'libyan_bank_card',
      id: 'event-1',
      transaction: 'tx-777',
      currency: 'LYD',
      minor: 1152,
      status: 'refunded',
      payloadHash: sha(request.raw),
    });
  });
  test('verified legacy events route to the matching RPC once and log only their classified event, including partial payments', async () => {
    enableAnalytics();
    for (const [kind, type, result, name, status] of [
      ['payment', 'payment.succeeded', { payment_status: 'paid' }, 'purchase_completed', 'paid'],
      [
        'payment',
        'payment.succeeded',
        { paymentStatus: 'PARTIALLY_PAID' },
        'deposit_paid',
        'partially_paid',
      ],
      ['payment', 'payment.failed', { payment_status: 'failed' }, 'payment_failed', 'failed'],
      [
        'refund',
        'refund.succeeded',
        { payment_status: 'refunded' },
        'refund_completed',
        'refunded',
      ],
      [
        'quote_payment',
        'payment.succeeded',
        { payment_status: 'paid' },
        'purchase_completed',
        'paid',
      ],
    ]) {
      const isQuote = kind === 'quote_payment',
        isRefund = kind === 'refund';
      const payload = {
        ...make({
          metadata: isQuote ? { entityType: 'quote', quoteNumber: quote } : { orderNumber: ref },
          amount_refunded: 2782,
        }),
        type,
      };
      const req = callback(payload);
      const {
        calls: [write, analytics],
      } = await run(
        req,
        200,
        {
          ok: true,
          eventKind: isRefund ? 'refund' : 'payment',
          entityType: isQuote ? 'quote' : 'order',
          referenceNumber: isQuote ? quote : ref,
          paymentStatus: status,
        },
        [rpc(kind, result), blob(name, 'event-1')],
      );
      assert.equal(write.init.headers.Authorization, 'Bearer ' + service);
      assert.deepEqual(json(write), {
        p_provider: 'online_card',
        p_event_id: 'event-1',
        p_amount: 27.82,
        p_currency: 'USD',
        p_transaction_id: 'tx-777',
        p_payload_hash: sha(req.raw),
        ...(isQuote ? { p_quote_number: quote } : { p_order_number: ref }),
        ...(isRefund ? {} : { p_event_status: type.split('.')[1] }),
      });
      assert.equal(json(analytics).event_name, name);
      assert.equal(json(analytics).entity_reference, isQuote ? quote : ref);
      assert.equal(analytics.init.headers['x-allow-overwrite'], '0');
    }
  });
  test('missing trusted ledger, disallowed quote refunds, ledger rejections and network errors never acknowledge receipt', async () => {
    const refund = {
      ...make({ metadata: { quoteNumber: quote }, amount_refunded: 100 }),
      type: 'refunded',
    };
    await run(callback(refund), 409, 'quote_refund_requires_staff_workflow');
    for (const [upstream, status] of [
      [409, 409],
      [500, 502],
    ])
      await run(callback(), status, 'payment_event_rejected', [
        rpc('payment', 'private db details ' + service, upstream),
      ]);
    await run(callback(), 502, 'payment_event_unconfirmed', [
      { ...rpc('payment'), error: 'offline' },
    ]);
    disableDB();
    await run(callback(), 503, 'trusted_order_store_not_connected');
  });
  test('malformed, empty and missing ledger acknowledgements return an opaque 502, with no analytics', async () => {
    enableAnalytics();
    for (const data of [
      'non-json private ' + secret,
      '',
      'null',
      'true',
      [],
      {},
      { unrelated: service },
      { payment_status: '' },
    ]) {
      await run(callback(), 502, { ok: false, error: 'payment_event_unconfirmed' }, [
        rpc('payment', data),
      ]);
    }
    await run(callback(), 502, { ok: false, error: 'payment_event_unconfirmed' }, [
      { ...rpc('payment'), error: new Error('private ' + secret) },
    ]);
  });
  test('expired and cancelled events and unsettled balances never book purchases. Failure with an existing deposit logs only a failure', async () => {
    enableAnalytics();
    for (const [type, status, metric] of [
      ['payment.expired', 'partially_paid'],
      ['payment.cancelled', 'paid'],
      ['payment.succeeded', 'pending'],
      ['payment.failed', 'partially_paid', 'payment_failed'],
    ]) {
      const data = { ...baseline, type };
      const sideEffects = [rpc('payment', { payment_status: status })];
      if (metric) sideEffects.push(blob(metric, 'event-1'));
      await run(
        callback(data),
        200,
        {
          ok: true,
          entityType: 'order',
          referenceNumber: ref,
          paymentStatus: status,
          eventKind: 'payment',
        },
        sideEffects,
      );
    }
    const refund = { ...make({ amount_refunded: 2782 }), type: 'refund.succeeded' };
    await run(
      callback(refund),
      200,
      {
        ok: true,
        entityType: 'order',
        referenceNumber: ref,
        paymentStatus: 'paid',
        eventKind: 'refund',
      },
      [rpc('refund', { payment_status: 'paid' })],
    );
    assert.equal(paymentMetric('unrelated', 'succeeded', 'paid'), null);
    assert.equal(paymentMetric('refund', 'failed', 'refunded'), null);
    assert.equal(paymentMetric('refund', 'refunded', 'partially_refunded'), 'refund_completed');
  });
  test('missing provider metadata never broadens a transaction; statusless infrastructure errors fail without internal details', async (t) => {
    const adapter = getPaymentAdapter('online_card');
    const original = adapter.normalizeEvent;
    t.after(() => {
      adapter.normalizeEvent = original;
    });
    await run(
      {
        method: 'POST',
        async *[Symbol.asyncIterator]() {
          yield Buffer.from('{');
          throw { status: 0, message: secret };
        },
      },
      400,
      'invalid_request_body',
    );
    await run(callback(), 502, 'payment_event_unconfirmed', [
      { ...rpc('payment'), error: { status: 0, message: secret } },
    ]);
    adapter.normalizeEvent = () => {
      throw { status: 0, message: 'unsupported_provider_event' };
    };
    await run(callback(), 400, 'unsupported_provider_event');
    adapter.normalizeEvent = (payload) => ({ ...original(payload), amount: NaN });
    await run(callback(), 400, 'invalid_payment_event');
  });
  test('unknown and incorrectly typed balances cannot leak diagnostics or acknowledge events in either schema', async () => {
    enableAnalytics();
    const invalid = [
      ['paid'],
      'private diagnostic',
      'PAID ',
      'unknown',
      '',
      false,
      42,
      { status: 'paid' },
      null,
    ];
    for (const balance of [...invalid, 'unpaid']) {
      await run(callback(), 502, { ok: false, error: 'payment_event_unconfirmed' }, [
        rpc('payment', { payment_status: balance }),
      ]);
      await run(callback(), 502, { ok: false, error: 'payment_event_unconfirmed' }, [
        rpc('payment', { paymentStatus: balance }),
      ]);
    }
    enableCV();
    for (const balance of [...invalid, 'failed', 'pending']) {
      await run(callback(), 503, { ok: false, error: 'store_callback_unconfirmed' }, [
        post(event, { ...validStore, paymentStatus: balance }),
      ]);
    }
  });
  test('recognized store statuses normalize case without relying on the legacy status vocabulary', async () => {
    enableCV();
    for (const paymentStatus of [
      'unpaid',
      'partially_paid',
      'paid',
      'partially_refunded',
      'refunded',
    ]) {
      await run(
        callback(),
        200,
        {
          ok: true,
          duplicate: false,
          eventKind: 'payment',
          entityType: 'order',
          referenceNumber: ref,
          paymentStatus,
        },
        [post(event, { ...validStore, paymentStatus: paymentStatus.toUpperCase() })],
      );
    }
  });
});
