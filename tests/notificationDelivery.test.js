import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import worker from '../api/notification-worker.ts';
import orderNotification, { resolveOrderNotificationEndpoint } from '../api/order-notification.ts';

const database = 'https://notification-test.invalid';
const rest = database + '/rest/v1/';
const relay = resolveOrderNotificationEndpoint();
const number = 'SHB-20261221-1000481';
const email = 'buyer@example.invalid';
const notification = {
  id: 12,
  attempts: 3,
  delivery_status: 'sending',
  event_type: 'order_created',
  entity_type: 'order',
  entity_id: number,
  recipient_email: email,
  payload: { orderNumber: number, locale: 'ar' },
};
const order = { orderNumber: number, customerEmail: email, message: 'client copy' };
const trusted = {
  order_number: number,
  customer_email: email,
  total: 40,
  currency: 'USD',
  payment_method: 'cash',
  payment_status: 'unpaid',
  shipping_summary: { displayTotal: 360, displayCurrency: 'LYD' },
};

function fixture(t) {
  const config = {
    CRON_SECRET: randomUUID(),
    SUPABASE_URL: database,
    SUPABASE_SERVICE_ROLE_KEY: randomUUID(),
    CENTER_VISION_API_BASE_URL: '',
    SHABABUNA_STORE_SECRET: '',
  };
  for (const [key, value] of Object.entries(config)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  const calls = [],
    deliveries = [],
    updates = [],
    alerts = [];
  const state = {
    rows: [notification],
    outcomes: [trusted],
    deliver: () => new Response(null, { status: 202 }),
    persist: (row) => Response.json([row]),
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init });
    if (url === relay) {
      deliveries.push(new URLSearchParams(init.body));
      return state.deliver();
    }
    if (url === rest + 'rpc/expire_stale_commerce_orders') return Response.json(2);
    if (url === rest + 'rpc/claim_commerce_notifications')
      return state.rows instanceof Response ? state.rows : Response.json(state.rows);
    if (url === rest + 'rpc/consume_edge_rate_limit') return Response.json(true);
    if (url.startsWith(rest + 'orders?')) return Response.json(state.outcomes);
    if (url === rest + 'security_events') {
      alerts.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (url.startsWith(rest + 'commerce_notifications?')) {
      const query = new URL(url).searchParams;
      const update = JSON.parse(init.body);
      updates.push({ query, update, init });
      return state.persist(
        {
          id: Number(query.get('id').slice(3)),
          attempts: Number(query.get('attempts').slice(3)),
          delivery_status: update.delivery_status,
        },
        updates.length,
      );
    }
    throw new Error('unexpected request');
  });
  t.after(() => {
    for (const { url, init } of calls) {
      assert.ok(url === relay || url.startsWith(rest));
      if (url !== rest + 'rpc/consume_edge_rate_limit') {
        assert.equal(init.redirect, 'error');
        assert.equal(init.cache, 'no-store');
        assert.ok(init.signal instanceof AbortSignal);
      }
      if (url === relay) {
        assert.equal(init.headers.Authorization, undefined);
        assert.equal(init.headers.apikey, undefined);
        assert.ok(!init.body.includes(config.SUPABASE_SERVICE_ROLE_KEY));
      } else assert.equal(init.headers.Authorization, 'Bearer ' + config.SUPABASE_SERVICE_ROLE_KEY);
    }
  });
  const run = async (handler = worker, body, auth = config.CRON_SECRET) => {
    const res = {
      status(code) {
        this.code = code;
        return this;
      },
      json(data) {
        this.data = data;
        return this;
      },
      setHeader(k, v) {
        this[k] = v;
      },
    };
    await handler(
      {
        method: 'POST',
        body,
        headers: {
          authorization: 'Bearer ' + auth,
          origin: 'https://shababuna.ly',
          'user-agent': randomUUID(),
        },
      },
      res,
    );
    assert.match(res['Cache-Control'], /no-store/);
    assert.ok(!JSON.stringify(res.data).includes('private fixture'));
    return res;
  };
  return { state, calls, deliveries, updates, alerts, run };
}

test('worker validates authorization and the entire claim before any send or write', async (t) => {
  const { state, run, calls, updates, deliveries } = fixture(t);
  assert.equal((await run(worker, undefined, 'invalid')).code, 401);
  assert.equal(calls.length, 0);
  for (const bad of [
    new Response('malformed'),
    null,
    {},
    [notification, null],
    [notification, notification],
    ...[
      { id: 0 },
      { attempts: 0 },
      { delivery_status: 'sent' },
      { payload: [] },
      { entity_id: '' },
    ].map((change) => [{ ...notification, ...change }]),
  ]) {
    state.rows = bad;
    assert.equal((await run()).code, 503);
  }
  assert.equal(deliveries.length, 0);
  assert.equal(updates.length, 0);
});

test('worker requires a matching durable hold before sending, then confirms the same claim', async (t) => {
  const { run, updates, deliveries } = fixture(t);
  const response = await run();
  assert.deepEqual(response.data, { ok: true, processed: 1, expiredOrders: 2, sent: 1, failed: 0 });
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].get('_subject'), 'تم استلام الطلب');
  assert.equal(deliveries[0].get('reference_id'), number);
  assert.deepEqual(
    updates.map((x) => x.update.delivery_status),
    ['dead_letter', 'sent'],
  );
  assert.deepEqual(
    updates.map((x) => x.query.get('delivery_status')),
    ['eq.sending', 'eq.dead_letter'],
  );
  for (const { query, init } of updates) {
    assert.equal(init.method, 'PATCH');
    assert.equal(query.get('id'), 'eq.12');
    assert.equal(query.get('attempts'), 'eq.3');
    assert.equal(init.headers.Prefer, 'return=representation');
  }
  assert.equal(updates[1].update.last_error, null);
  assert.equal(updates[1].update.dead_letter_at, null);
});

test('missing, stale or mismatched claim acknowledgements block delivery', async (t) => {
  const { state, run, deliveries } = fixture(t);
  for (const rows of [
    [],
    [{ id: 12, attempts: 4, delivery_status: 'dead_letter' }],
    [{ id: 13, attempts: 3, delivery_status: 'dead_letter' }],
    [notification],
  ]) {
    state.persist = () => Response.json(rows);
    assert.equal((await run()).code, 503);
  }
  assert.equal(deliveries.length, 0);
});

test('an accepted delivery with a lost database acknowledgement is never queued again', async (t) => {
  const { state, run, deliveries, updates } = fixture(t);
  state.persist = (row, step) =>
    step === 1 ? Response.json([row]) : new Response('private fixture', { status: 503 });
  const result = await run();
  assert.equal(result.code, 503);
  assert.equal(result.data.sent, 0);
  assert.equal(result.data.unconfirmed, 1);
  assert.equal(deliveries.length, 1);
  assert.deepEqual(
    updates.map((x) => x.update.delivery_status),
    ['dead_letter', 'sent'],
  );
});

test('uncertain outcome stays on manual review and provider errors are never copied into alerts', async (t) => {
  const { state, run, updates, alerts } = fixture(t);
  state.deliver = () => {
    throw new Error('private fixture');
  };
  const result = await run();
  assert.equal(result.code, 503);
  assert.deepEqual(
    updates.map((x) => x.update.delivery_status),
    ['dead_letter'],
  );
  assert.equal(alerts[0].context.error, 'delivery_unconfirmed');
  assert.ok(!JSON.stringify([alerts, updates]).includes('private fixture'));
});

test('definite rejection retries with backoff until the eighth attempt, then alerts staff', async (t) => {
  const { state, run, alerts, updates } = fixture(t);
  state.rows = [notification, { ...notification, id: 13, attempts: 8 }];
  state.deliver = () => new Response('private fixture', { status: 422 });
  const start = Date.now();
  assert.deepEqual((await run()).data, {
    ok: true,
    processed: 2,
    expiredOrders: 2,
    sent: 0,
    failed: 2,
  });
  assert.deepEqual(
    updates.map((x) => x.update.delivery_status),
    ['dead_letter', 'failed', 'dead_letter', 'dead_letter'],
  );
  assert.ok(Date.parse(updates[1].update.available_at) >= start + 8 * 60000);
  assert.equal(alerts.length, 1);
  assert.deepEqual(Object.keys(alerts[0]).sort(), [
    'context',
    'event_type',
    'message',
    'severity',
    'source',
  ]);
  assert.equal(alerts[0].severity, 'error');
  assert.equal(alerts[0].context.entityId, number);
  assert.equal(alerts[0].context.entityType, 'order');
  assert.ok(alerts[0].message);
  assert.equal(alerts[0].context.notificationId, 13);
  assert.equal(alerts[0].context.error, 'formspree_rejected');
  assert.ok(!JSON.stringify([alerts, updates]).includes('private fixture'));
});

test('verified order notifications keep display currency and amount paired and preserve the canonical value', async (t) => {
  const { run, deliveries } = fixture(t);
  const result = await run(orderNotification, {
    ...order,
    currency: 'EUR',
    total: 1000,
    paymentMethod: 'client value',
  });
  assert.equal(result.code, 200);
  const form = deliveries[0];
  assert.equal(form.get('currency'), 'LYD');
  assert.equal(form.get('total'), '360');
  assert.equal(form.get('canonical_currency'), 'USD');
  assert.equal(form.get('payment_method'), 'cash');
  const copy = JSON.parse(form.get('message'));
  assert.equal(copy.total, 40);
  assert.equal(copy.paymentStatus, 'unpaid');
});

test('malformed and mismatched order results never authorize free-text delivery', async (t) => {
  const { state, run, deliveries } = fixture(t);
  for (const value of [{}, [null], [trusted, trusted], [{ ...trusted, order_number: 'other' }]]) {
    state.outcomes = value;
    assert.equal((await run(orderNotification, order)).code, 502);
  }
  state.outcomes = [trusted];
  assert.equal(
    (await run(orderNotification, { ...order, customerEmail: 'invalid@example.invalid' })).code,
    403,
  );
  process.env.CENTER_VISION_API_BASE_URL = 'https://store.invalid/api';
  state.outcomes = [];
  assert.equal((await run(orderNotification, order)).code, 503);
  assert.equal(deliveries.length, 0);
});

test('public delivery failure responses never include upstream text or transport detail', async (t) => {
  const { state, run } = fixture(t);
  state.deliver = () => new Response('private fixture', { status: 422 });
  assert.deepEqual((await run(orderNotification, order)).data, {
    ok: false,
    error: 'formspree_rejected',
    status: 422,
  });
  state.deliver = () => {
    throw new Error('private fixture');
  };
  assert.deepEqual((await run(orderNotification, order)).data, {
    ok: false,
    error: 'formspree_delivery_failed',
  });
});
