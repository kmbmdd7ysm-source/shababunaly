import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useIsolatedEnvironment } from './api-fixtures/environment.mjs';
import worker from '../api/notification-worker.ts';
import order, { resolveOrderNotificationEndpoint } from '../api/order-notification.ts';
import {
  buildNotificationTemplate,
  notificationReference,
} from '../api/_notification-templates.ts';
import { sendInternalFormNotification as internal } from '../api/_internal-form-notification.ts';
import { FORMSPREE_CANONICAL_ENDPOINT as relay } from '../api/formspree.ts';

describe('Order notices and worker acknowledgements', () => {
  useIsolatedEnvironment();
  const db = 'https://unit-db.invalid';
  const rest = db + '/rest/v1/';
  const store = 'https://unit-operations.invalid/api';
  const service = 'test-only-database-role';
  const secret = 'test-only-worker-credential';
  const access = 'test-only-operator-store-credential-123456789';
  const cron = { authorization: 'Bearer ' + secret };
  const number = 'SHB-20261221-1000481';
  const email = 'buyer@example.invalid';
  const origin = 'https://shababuna.ly';
  let i = 0,
    queue = [],
    calls = [],
    unexpected = [];
  const database = () =>
    Object.assign(process.env, { SUPABASE_URL: db + '/', SUPABASE_SERVICE_ROLE_KEY: service });
  const enableStore = () =>
    Object.assign(process.env, {
      CENTER_VISION_API_BASE_URL: store,
      SHABABUNA_STORE_SECRET: access,
    });
  const json = (data, status = 200) => Response.json(data, { status });
  const plain = (data = '', status = 200) => new Response(data, { status });
  const failure = (error) => () => {
    throw error;
  };
  const result = (data) => (data instanceof Response ? data : json(data));
  const reply = (url, value, method = 'POST') => queue.push({ method, url, value });
  const patch = (id, status, attempts = 1) =>
    reply(
      (url) =>
        url.startsWith(
          rest +
            'commerce_notifications?id=eq.' +
            id +
            '&attempts=eq.' +
            attempts +
            '&delivery_status=eq.',
        ),
      [{ id, delivery_status: status, attempts }],
      'PATCH',
    );
  const hold = (id, attempts = 1) => patch(id, 'dead_letter', attempts);
  const send = (value = plain('accepted')) => reply(relay, value);
  const params = (index) => new URLSearchParams(calls[index].init.body);
  const body = (index) => JSON.parse(calls[index].init.body);
  const rate = (value = true) => reply(rest + 'rpc/consume_edge_rate_limit', value);
  const lookup = (value) => reply((url) => url.startsWith(rest + 'orders?select='), value, 'GET');
  const expire = (value = 0) => reply(rest + 'rpc/expire_stale_commerce_orders', value);
  const claim = (value = []) => reply(rest + 'rpc/claim_commerce_notifications', value);
  const runWorker = (method = 'POST') => invoke(worker, undefined, cron, method);
  const queued = (id = 1, changes = {}) => ({
    id,
    delivery_status: 'sending',
    event_type: 'order_created',
    entity_type: 'order',
    entity_id: number,
    recipient_email: email,
    attempts: 1,
    payload: { orderNumber: number },
    ...changes,
  });
  const orderBody = { orderNumber: number, message: 'fixture note', customerEmail: email };
  const record = {
    order_number: number,
    customer_email: email,
    currency: 'USD',
    payment_method: 'cash',
    payment_plan: 'half',
    order_status: 'confirmed',
    payment_status: 'unpaid',
    subtotal: 35,
    shipping_total: 5,
    tax_total: 2,
    discount_total: 2,
    total: 40,
    amount_due_now: 20,
    remaining_balance: 20,
    items_snapshot: [{ sku: 'SHIRT', quantity: 1 }],
    shipping_summary: {
      displayCurrency: 'LYD',
      displaySubtotal: 315,
      displayTotal: 360,
      displayShippingTotal: 45,
      displayAmountDueNow: 180,
      displayRemainingBalance: 180,
    },
    created_at: '2026-12-21T00:00:00Z',
  };
  beforeEach(() => {
    queue = [];
    calls = [];
    unexpected = [];
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input),
        method = init.method || 'GET',
        next = queue.shift();
      const call = { url, method, init };
      calls.push(call);
      if (
        !next ||
        next.method !== method ||
        !(typeof next.url === 'function' ? next.url(url) : next.url === url)
      ) {
        unexpected.push([method, new URL(url).hostname, new URL(url).pathname]);
        throw Error('unexpected fixture route');
      }
      return result(typeof next.value === 'function' ? await next.value(call) : next.value);
    };
  });
  afterEach(() => {
    assert.deepEqual(unexpected, [], 'Unexpected fetch, even if handler swallowed the error');
    assert.equal(queue.length, 0, 'Expected provider call omitted');
    for (const { url, init } of calls) {
      if (url.startsWith(rest)) {
        assert.equal(init.headers.apikey, service);
        assert.equal(init.headers.Authorization, 'Bearer ' + service);
      } else {
        assert.equal(init.headers?.apikey, undefined);
        assert.ok(!String(init.body).includes(service));
        assert.notEqual(init.headers?.Authorization, 'Bearer ' + secret);
      }
    }
  });
  async function invoke(handler, body, headers = {}, method = 'POST') {
    const res = {
      headers: {},
      status(code) {
        this.code = code;
        return this;
      },
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v;
      },
      json(data) {
        this.data = data;
        return this;
      },
    };
    await handler(
      { method, body, headers: { origin, 'x-forwarded-for': '192.0.2.' + ++i, ...headers } },
      res,
    );
    assert.equal(typeof res.code, 'number');
    if (handler === worker || method === 'POST') {
      assert.match(res.headers['cache-control'], /no-store/);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
    }
    return res;
  }
  function check(res, status, error) {
    assert.equal(res.code, status);
    if (error) assert.deepEqual({ ok: res.data.ok, error: res.data.error }, { ok: false, error });
    return res.data;
  }
  function work() {
    database();
    process.env.CRON_SECRET = secret;
  }

  test('worker denies disallowed methods, absent configuration, unrelated and absent credentials without touching the queue', async () => {
    const unsupported = await runWorker('PUT');
    check(unsupported, 405, 'method_not_allowed');
    assert.equal(unsupported.headers.allow, 'GET, POST');
    check(await runWorker(), 401, 'unauthorized');
    work();
    check(await invoke(worker, undefined, {}), 401, 'unauthorized');
    check(await invoke(worker, undefined, { authorization: 'Bearer wrong' }), 401, 'unauthorized');
    check(await invoke(worker, undefined, { authorization: secret }), 401, 'unauthorized');
    assert.equal(calls.length, 0);
  });
  test('worker requires a configured database and returns no misleading successful claim when RPC fails', async () => {
    process.env.CRON_SECRET = secret;
    check(await runWorker(), 503, 'notification_store_unavailable');
    database();
    expire(1);
    claim(plain('queue unavailable', 503));
    const data = check(await runWorker(), 503);
    assert.equal(data.error, 'notification_store_unavailable');
    assert.equal(calls.length, 2);
  });
  test('GET expiry RPC is optional and claim is bounded to 25', async () => {
    work();
    expire(plain('rpc missing', 404));
    claim([]);
    assert.deepEqual(check(await runWorker('GET'), 200), {
      ok: true,
      expiredOrders: 0,
      processed: 0,
      sent: 0,
      failed: 0,
    });
    assert.deepEqual(body(0), {});
    assert.deepEqual(body(1), { p_limit: 25 });
  });
  test('malformed claim JSON returns a generic outage without delivery', async () => {
    work();
    expire('4');
    claim(plain('not-json'));
    check(await runWorker(), 503, 'notification_store_unavailable');
    assert.equal(calls.length, 2);
  });
  test('worker sends localized content through only the canonical relay, bounds form fields and writes an encoded queue key', async () => {
    work();
    const id = 31;
    const row = queued(id, {
      payload: {
        ...orderBody,
        customerName: 'Test buyer',
        customerPhone: '0910000000',
        countryCode: 'LY',
        locale: 'AR',
        total: 39,
        currency: 'LYD',
        trackingUrl: 'https://tracking.invalid/one',
        details: 'a'.repeat(5200),
        'custom text': { item: 'one' },
        _subject: 'client override',
        _replyto: 'other@example.invalid',
      },
    });
    expire(3);
    claim([row]);
    hold(id);
    send();
    patch(id, 'sent');
    assert.deepEqual(check(await runWorker(), 200), {
      ok: true,
      expiredOrders: 3,
      processed: 1,
      sent: 1,
      failed: 0,
    });
    assert.equal(calls[3].url, resolveOrderNotificationEndpoint());
    assert.equal(calls[3].init.headers.Authorization, undefined);
    const p = params(3);
    assert.equal(p.get('_subject'), 'تم استلام الطلب');
    assert.equal(p.get('_replyto'), email);
    assert.equal(p.get('customer_email'), email);
    assert.equal(p.get('locale'), 'ar');
    assert.equal(p.get('reference_id'), number);
    assert.equal(p.get('phone'), '0910000000');
    assert.equal(p.get('country'), 'LY');
    assert.match(p.get('customer_message'), /المبلغ: 39 LYD/);
    assert.match(p.get('customer_message'), /الرابط الآمن: https:\/\/tracking.invalid\/one/);
    assert.equal(p.get('details').length, 5000);
    assert.deepEqual(JSON.parse(p.get('custom_text')), { item: 'one' });
    assert.match(p.get('admin_summary'), /Customer: Test buyer/);
    assert.ok(!p.get('customer_message').includes(email));
    assert.equal(body(4).delivery_status, 'sent');
    assert.equal(body(4).last_error, null);
    assert.ok(Number.isFinite(Date.parse(body(4).sent_at)));
    assert.equal(calls[4].init.headers.Prefer, 'return=representation');
  });
  test('one rejected delivery does not block other rows, billing values preserve zero, relay destinations remain fixed', async () => {
    work();
    const now = Date.now();
    expire();
    claim([
      queued(11, {
        attempts: 3,
        payload: { requestNumber: 'REQ-1', name: 'Test', staffNotes: 'for staff only' },
      }),
      queued(22, {
        event_type: 'quote_ready',
        subject: 'Quote test',
        payload: { quoteNumber: 'Q-2', amount: 0, totalUsd: 10 },
      }),
    ]);
    hold(11, 3);
    send(plain('private', 422));
    patch(11, 'failed', 3);
    hold(22);
    send();
    patch(22, 'sent');
    assert.deepEqual(check(await runWorker(), 200), {
      ok: true,
      expiredOrders: 0,
      processed: 2,
      sent: 1,
      failed: 1,
    });
    assert.equal(params(3).get('reference_id'), 'REQ-1');
    assert.ok(!params(3).get('customer_message').includes('for staff only'));
    assert.equal(body(4).delivery_status, 'failed');
    assert.equal(body(4).last_error, 'formspree_rejected');
    const retry = Date.parse(body(4).available_at);
    assert.ok(retry >= now + 8 * 60000 && retry <= Date.now() + 8 * 60000);
    assert.equal(params(6).get('_subject'), 'Quote test');
    assert.equal(params(6).get('reference_id'), 'Q-2');
    assert.equal(params(6).get('amount'), '0');
    assert.equal(body(7).delivery_status, 'sent');
  });
  test('manual review survives an alert store outage', async () => {
    work();
    expire();
    claim([queued()]);
    hold(1);
    send(failure(new Error('private')));
    reply(rest + 'security_events', plain('private', 503));
    check(await runWorker(), 503, 'notification_unconfirmed');
    assert.equal(body(2).delivery_status, 'dead_letter');
    assert.equal(body(4).context.error, 'delivery_unconfirmed');
    assert.equal(body(4).severity, 'error');
    assert.ok(!JSON.stringify(body(4)).includes('private'));
  });
  test('one stale worker lease does not block subsequent valid claims', async () => {
    work();
    expire();
    claim([queued(1), queued(2)]);
    reply((u) => u.includes('id=eq.1&'), [], 'PATCH');
    hold(2);
    send();
    patch(2, 'sent');
    const result = check(await runWorker(), 503, 'notification_unconfirmed');
    assert.equal(result.sent, 1);
    assert.equal(result.unconfirmed, 1);
    assert.equal(calls.filter((c) => c.url === relay).length, 1);
  });
  test('public order notifications reject cross-site requests, oversized requests, missing fields and non-POST methods', async () => {
    const res = await invoke(order, orderBody, {}, 'GET');
    check(res, 405, 'method_not_allowed');
    assert.equal(res.headers.allow, 'POST');
    check(
      await invoke(order, orderBody, { origin: 'https://unrelated.invalid' }),
      403,
      'origin_not_allowed',
    );
    check(await invoke(order, orderBody, { 'content-length': '32001' }), 413, 'request_too_large');
    check(await invoke(order, undefined), 400, 'missing_order_payload');
    check(await invoke(order, { orderNumber: number }), 400, 'missing_order_payload');
    check(await invoke(order, { message: 'note' }), 400, 'missing_order_payload');
    assert.deepEqual(check(await invoke(order, { ...orderBody, _gotcha: 'bot' }), 200), {
      ok: true,
    });
    assert.equal(calls.length, 0);
  });
  test('durable rate limit stops lookup and relay, without storing the raw requester address in the rate key', async () => {
    database();
    rate(false);
    const denied = await invoke(order, orderBody, { 'x-forwarded-for': '192.0.2.203' });
    check(denied, 429, 'rate_limited');
    assert.ok(Number(denied.headers['retry-after']) > 0);
    assert.equal(calls.length, 1);
    assert.equal(body(0).p_limit, 6);
    assert.match(body(0).p_subject_hash, /^[a-f0-9]{64}$/);
    assert.ok(!calls[0].init.body.includes('192.0.2.203'));
  });
  test('temporary limits still cap attempts when the durable rate service cannot answer', async () => {
    database();
    const headers = { 'x-forwarded-for': '198.51.100.239', 'user-agent': 'fixture-limit-case' };
    for (let ask = 1; ask <= 7; ask++) {
      rate(plain('down', 503));
      const result = await invoke(order, {}, headers);
      if (ask <= 6) check(result, 400, 'missing_order_payload');
      else check(result, 429, 'rate_limited');
    }
    assert.equal(calls.length, 7);
  });
  test('authoritative order fields take precedence over client amounts, free text, payment status and line items', async () => {
    database();
    rate();
    lookup([record]);
    send();
    const details = {
      ...orderBody,
      orderNumber: number.toLowerCase(),
      customerEmail: email.toUpperCase(),
      customerName: 'Fixture',
      total: 99999,
      currency: 'EUR',
      paymentMethod: 'forged',
      message: 'paid in full',
      items: ['other'],
    };
    const res = check(await invoke(order, details), 200);
    assert.deepEqual(res, { ok: true, provider: 'formspree', orderNumber: number.toLowerCase() });
    const query = new URL(calls[1].url).searchParams;
    assert.equal(query.get('order_number'), 'eq.' + number);
    assert.equal(query.get('limit'), '1');
    assert.ok(query.get('select').includes('shipping_summary'));
    assert.ok(!query.get('select').includes('*'));
    assert.equal(params(2).get('payment_method'), 'cash');
    assert.equal(params(2).get('total'), '360');
    assert.equal(params(2).get('currency'), 'LYD');
    assert.equal(params(2).get('canonical_currency'), 'USD');
    const message = JSON.parse(params(2).get('message'));
    assert.equal(message.orderNumber, number);
    assert.equal(message.paymentStatus, 'unpaid');
    assert.equal(message.orderStatus, 'confirmed');
    assert.equal(message.customerEmail, email);
    assert.equal(message.displayTotal, 360);
    assert.equal(message.displayShipping, 45);
    assert.equal(message.displaySubtotal, 315);
    assert.equal(message.displayAmountDueNow, 180);
    assert.equal(message.displayRemainingBalance, 180);
    assert.equal(message.total, 40);
    assert.deepEqual(message.items, record.items_snapshot);
    assert.ok(!JSON.stringify(message).includes('paid in full'));
    assert.equal(calls[2].init.headers.Authorization, undefined);
    assert.ok(calls[2].init.signal instanceof AbortSignal);
  });
  test('missing display metadata falls back to the recorded currency and preserves zero totals', async () => {
    database();
    rate();
    lookup([{ ...record, shipping_summary: null, total: 0 }]);
    send();
    check(
      await invoke(order, {
        orderNumber: number,
        email,
        name: 'Name',
        message: 'note',
        total: 100,
      }),
      200,
    );
    assert.equal(params(2).get('currency'), 'USD');
    assert.equal(params(2).get('total'), '0');
    assert.equal(JSON.parse(params(2).get('message')).displayCurrency, 'USD');
  });
  test('a known order with missing or different customer email never reaches the relay', async () => {
    database();
    for (const input of [{ customerEmail: 'other@example.invalid' }, { customerEmail: null }]) {
      rate();
      lookup([record]);
      check(await invoke(order, { ...orderBody, ...input }), 403, 'order_customer_mismatch');
    }
    assert.equal(calls.length, 4);
  });
  test('trusted lookup HTTP, parse and transport errors cannot trigger the free-text fallback', async () => {
    database();
    for (const response of [
      plain('private diagnostics', 500),
      plain('invalid data'),
      failure(new Error('private failure')),
    ]) {
      rate();
      lookup(response);
      const responseBody = check(
        await invoke(order, orderBody),
        502,
        'trusted_order_lookup_failed',
      );
      assert.deepEqual(responseBody, { ok: false, error: 'trusted_order_lookup_failed' });
    }
  });
  test('only legacy local checkout can use a rate-limited fallback when the order lookup returns no rows', async () => {
    database();
    rate();
    lookup([]);
    send();
    check(await invoke(order, orderBody), 200);
    assert.equal(params(2).get('message'), orderBody.message);
    enableStore();
    rate();
    lookup([]);
    check(await invoke(order, orderBody), 503, 'trusted_order_unavailable');
    rate();
    lookup({});
    check(await invoke(order, orderBody), 502, 'trusted_order_lookup_failed');
  });
  test('unconfigured legacy database uses the fallback and bounds customer-supplied fields', async () => {
    process.env.FORMSPREE_ENDPOINT = 'https://unrelated.invalid/form';
    send();
    check(
      await invoke(order, {
        orderNumber: number,
        email,
        name: '  test\0buyer',
        customerPhone: '1'.repeat(90),
        _subject: 'sub'.repeat(100),
        message: 'a'.repeat(13000),
        currency: 'LYD',
        paymentMethod: 'cash',
      }),
      200,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, relay);
    const p = params(0);
    assert.equal(p.get('message').length, 12000);
    assert.equal(p.get('customer_phone').length, 80);
    assert.equal(p.get('customer_name'), '  testbuyer');
    assert.equal(p.get('subject').length, 180);
    assert.equal(p.get('_subject'), p.get('subject'));
    assert.equal(p.get('email'), email);
    assert.equal(p.get('_replyto'), email);
    assert.equal(p.get('payment_method'), 'cash');
    assert.equal(p.get('_template'), 'table');
  });
  test('relay rejection and transport errors return a bounded 502 distinct from lookup failures', async () => {
    send(plain('provider diagnostic ' + 'x'.repeat(600), 422));
    const rejected = check(await invoke(order, orderBody), 502, 'formspree_rejected');
    assert.equal(rejected.status, 422);
    assert.equal(rejected.detail, undefined);
    for (const err of [new Error('temporary'), 'not connected']) {
      send(failure(err));
      const failed = check(await invoke(order, orderBody), 502, 'formspree_delivery_failed');
      assert.equal(failed.detail, undefined);
    }
  });
  test('order relay times out after 15 seconds and clears its abort timer', async (t) => {
    let delay,
      cleared = false;
    const key = { test: true };
    t.mock.method(globalThis, 'setTimeout', (cb, ms) => {
      delay = ms;
      queueMicrotask(cb);
      return key;
    });
    t.mock.method(globalThis, 'clearTimeout', (timer) => {
      if (timer === key) cleared = true;
    });
    send(
      ({ init }) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener('abort', () => reject(new Error('abort fixture')), {
            once: true,
          }),
        ),
    );
    check(await invoke(order, orderBody), 502, 'formspree_delivery_failed');
    assert.equal(delay, 15000);
    assert.equal(cleared, true);
    assert.equal(calls[0].init.signal.aborted, true);
  });

  test('all shipped event types have distinct localized titles and customer copy without private staff summaries', () => {
    const events = {
      order_created: 'Order received',
      payment_required: 'Payment required',
      shipping_quote_ready: 'Shipping quote ready',
      quote_ready: 'Quote ready',
      proof_ready: 'Design proof ready',
      refund_updated: 'Refund update',
      return_updated: 'Return update',
      special_request_updated: 'Special request update',
    };
    for (const [event_type, title] of Object.entries(events)) {
      for (const locale of ['en', 'ar']) {
        const built = buildNotificationTemplate({
          event_type,
          entity_type: 'order',
          entity_id: 'fallback',
          recipient_email: email,
          payload: {
            orderNumber: number,
            quoteNumber: 'quote',
            language: locale,
            staffNotes: 'private',
            total: 0,
            currency: 'LYD',
            customerAccountUrl: 'https://account.invalid',
            trackingUrl: 'https://tracking.invalid',
          },
        });
        assert.equal(built.locale, locale);
        if (locale === 'en') assert.equal(built.title, title);
        else assert.match(built.title, /\p{Script=Arabic}/u);
        assert.ok(built.customerMessage.includes(number));
        assert.ok(built.customerMessage.includes('0 LYD'));
        assert.equal(
          built.customerMessage.split('\n').at(-1),
          (locale === 'ar' ? 'الرابط الآمن' : 'Secure link') + ': https://account.invalid',
        );
        assert.ok(!built.customerMessage.includes('tracking.invalid'));
        assert.ok(!built.customerMessage.includes('private'));
        assert.ok(!built.customerMessage.includes(email));
        assert.ok(built.adminSummary.includes(email));
        assert.equal(built.templateVersion, '2026-08-01.1');
      }
    }
  });
  test('template fallback, reference precedence and zero monetary values remain meaningful', () => {
    assert.equal(notificationReference(), '');
    assert.equal(
      notificationReference(
        { entity_id: 'entity' },
        { requestNumber: 'request', quoteNumber: 'quote' },
      ),
      'quote',
    );
    assert.equal(
      notificationReference(
        { entity_id: 'entity' },
        { referenceId: 'generic', requestNumber: 'request' },
      ),
      'request',
    );
    assert.equal(
      notificationReference({ entity_id: 'entity' }, { referenceId: 'generic' }),
      'generic',
    );
    assert.equal(notificationReference({ entity_id: 'entity' }), 'entity');
    assert.equal(buildNotificationTemplate().title, 'SHABABUNA update');
    assert.equal(
      buildNotificationTemplate({ subject: ' \0Custom ', payload: null }).title,
      'Custom',
    );
    const generic = buildNotificationTemplate({
      event_type: 'unknown',
      payload: {
        locale: 'ar',
        amount: 0,
        total: 9,
        paymentRecoveryUrl: 'https://recovery.invalid',
      },
    });
    assert.equal(generic.title, 'تحديث من شبابنا');
    assert.ok(generic.customerMessage.includes('0 USD'));
    assert.equal(
      generic.customerMessage.split('\n').at(-1),
      'الرابط الآمن: https://recovery.invalid',
    );
  });
  test('internal forms choose the customer reply address, bound object fields and avoid forwarding empty keys', async () => {
    for (const source of ['customerEmail', 'customer_email', 'email']) {
      send(plain('', 202));
      const answer = await internal(
        {
          [source]: ' ' + email + ' ',
          skip: null,
          '': true,
          'order data': { reference: number },
          long: 'z'.repeat(12500),
        },
        ' \0Test receipt ',
      );
      assert.deepEqual(answer, { delivered: true, status: 202 });
      const p = params(calls.length - 1);
      assert.equal(p.get('subject'), 'Test receipt');
      assert.equal(p.get('_subject'), 'Test receipt');
      assert.equal(p.get('email'), email);
      assert.equal(p.get('_replyto'), email);
      assert.ok(!p.has('skip'));
      assert.ok(!p.has(''));
      assert.equal(p.get('long').length, 12000);
      assert.deepEqual(JSON.parse(p.get('order_data')), { reference: number });
    }
  });
  test('internal forms distinguish provider rejection from unavailable delivery without leaking diagnostics', async () => {
    send(plain('private', 400));
    send(failure(new Error('private')));
    assert.deepEqual(await internal({ message: 'one' }, 'Test'), { delivered: false, status: 400 });
    assert.equal(params(0).has('_replyto'), false);
    assert.deepEqual(await internal({ message: 'two' }, 'Test'), { delivered: false });
  });
});
