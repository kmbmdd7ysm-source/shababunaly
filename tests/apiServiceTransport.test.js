import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getSupabaseAdminConfig,
  resolveSupabaseUser,
  supabaseAdminRequest,
  supabaseUserRequest,
} from '../api/_supabase-admin.ts';
import { normalizeProviderEvent } from '../api/payments/adapters/base.ts';
import onlineCard from '../api/payments/adapters/online-card.ts';
import sign from '../api/contract-sign.ts';
import payment from '../api/payment-webhook.ts';
import orderNotification from '../api/order-notification.ts';
import notification from '../api/notification-worker.ts';
import privacy from '../api/privacy-worker.ts';
import retention from '../api/retention-worker.ts';
import readiness, {
  connectivityChecks,
  featureReadiness,
  publicProviderMetadata,
} from '../api/readiness.ts';
import formFiles from '../api/formspree-files.ts';
import { invoke, isolate, isolatedDb, orderNumber, requestId } from './isolated-api.mjs';

const workerEnv = { ...isolatedDb, CRON_SECRET: 'scheduled-worker-sample' };
const workerHeaders = { authorization: 'Bearer ' + workerEnv.CRON_SECRET };
const plainDb = { ...workerEnv, SUPABASE_URL: 'http://db.invalid' };

test('private storage, auth and member RPCs reject unsupported transports before sending credentials', async (t) => {
  const calls = isolate(t, isolatedDb);
  for (const url of [
    'unconfigured',
    'ftp://db.invalid',
    'http://db.invalid',
    'https://user@db.invalid',
    'https://:pass@db.invalid',
    'https://db.invalid?query=1',
    'https://db.invalid#fragment',
  ]) {
    process.env.SUPABASE_URL = url;
    assert.throws(() => getSupabaseAdminConfig(), /supabase_not_configured/);
    await assert.rejects(resolveSupabaseUser('Bearer example'), /supabase_not_configured/);
    await assert.rejects(supabaseAdminRequest('/rest/v1/media_assets'), /supabase_not_configured/);
    await assert.rejects(
      supabaseUserRequest('/rest/v1/organization_contracts', 'Bearer example'),
      /supabase_not_configured/,
    );
  }
  assert.equal(calls.length, 0);
});

test('only local test and development databases can use HTTP, production requires HTTPS', async (t) => {
  isolate(t, isolatedDb);
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    process.env.SUPABASE_URL = 'http://' + host + ':54321/';
    for (const mode of ['test', 'development']) {
      process.env.NODE_ENV = mode;
      assert.equal(getSupabaseAdminConfig().base, 'http://' + host + ':54321');
    }
    process.env.NODE_ENV = 'production';
    assert.throws(() => getSupabaseAdminConfig(), /supabase_not_configured/);
  }
  process.env.SUPABASE_URL = isolatedDb.SUPABASE_URL + '/';
  assert.equal(getSupabaseAdminConfig().base, isolatedDb.SUPABASE_URL);
});

test('a non-TLS service cannot receive rate-limit, order receipt or notification credentials', async (t) => {
  const calls = isolate(t, plainDb);
  const strict = await invoke(sign, { headers: { authorization: 'Bearer sample' } });
  assert.equal(strict.code, 503);
  assert.equal(strict.data.error, 'security_service_unavailable');
  const receipt = await invoke(orderNotification, {
    body: { orderNumber, message: 'local receipt' },
  });
  assert.equal(receipt.code, 502);
  assert.equal(receipt.data.error, 'trusted_order_lookup_failed');
  const queued = await invoke(notification, { headers: workerHeaders });
  assert.equal(queued.code, 503);
  assert.equal(queued.data.error, 'notification_store_unavailable');
  assert.equal(calls.length, 0);
});

test('even a verified callback cannot write its event to an insecure ledger', async (t) => {
  const secret = 'isolated-provider-fixture';
  const calls = isolate(t, { ...plainDb, PAYMENTS_WEBHOOK_SECRET: secret });
  const raw = Buffer.from(
    JSON.stringify({
      id: 'local-event',
      status: 'payment.failed',
      metadata: { orderNumber },
      data: { object: { amount: 5480, currency: 'USD' } },
    }),
  );
  const signature = createHmac('sha256', secret).update(raw).digest('hex');
  const response = await invoke(
    (req, res) =>
      payment(
        {
          ...req,
          async *[Symbol.asyncIterator]() {
            yield raw;
          },
        },
        res,
      ),
    {
      headers: { 'x-signature': signature },
      query: { provider: ['online_card'] },
    },
  );
  assert.equal(response.code, 503);
  assert.deepEqual(response.data, { ok: false, error: 'trusted_order_store_not_connected' });
  assert.equal(calls.length, 0);
});

test('payment adapters require explicit supported event mappings and preserve top-level order metadata', () => {
  const event = {
    id: 'local-event',
    status: 'payment.failed',
    metadata: { orderNumber },
    data: { object: { amount: 5480, currency: 'usd' } },
  };
  assert.throws(() => normalizeProviderEvent(event, 'sample'), {
    status: 400,
    message: 'unsupported_provider_event',
  });
  const data = onlineCard.normalizeEvent(event);
  assert.equal(data.orderNumber, orderNumber);
  assert.equal(data.amount, 54.8);
  assert.equal(data.currency, 'USD');
  assert.equal(data.eventStatus, 'failed');
  assert.deepEqual(onlineCard.mapError('private provider text'), {
    status: 502,
    code: 'payment_provider_error',
    providerCode: '',
  });
});

test('background handlers reject absent HTTP methods before touching queues', async (t) => {
  const calls = isolate(t, workerEnv);
  for (const handler of [notification, privacy, retention, readiness]) {
    const response = await invoke(handler, { method: '', headers: workerHeaders });
    assert.equal(response.code, 405);
    assert.equal(response.data.error, 'method_not_allowed');
    assert.equal(response.headers.allow, handler === readiness ? 'GET, HEAD' : 'GET, POST');
  }
  assert.equal(calls.length, 0);
});

test('a queued Arabic proof uses its entity reference and records a hold before delivery', async (t) => {
  const claim = {
    id: 21,
    attempts: 2,
    delivery_status: 'sending',
    event_type: 'proof_ready',
    entity_type: 'proof',
    entity_id: 'sample-proof',
    payload: { locale: 'ar' },
  };
  const calls = isolate(t, workerEnv, ({ path, host, init }) => {
    if (path.endsWith('/expire_stale_commerce_orders')) return Response.json(0);
    if (path.endsWith('/claim_commerce_notifications')) return Response.json([claim]);
    if (path === '/rest/v1/commerce_notifications')
      return Response.json([
        {
          id: claim.id,
          attempts: claim.attempts,
          delivery_status: JSON.parse(init.body).delivery_status,
        },
      ]);
    if (host === 'formspree.io') return Response.json({ accepted: true });
  });
  const response = await invoke(notification, { headers: workerHeaders });
  assert.equal(response.code, 200);
  assert.equal(response.data.sent, 1);
  assert.equal(response.data.failed, 0);
  assert.deepEqual(
    calls.map((c) => c.method),
    ['POST', 'POST', 'PATCH', 'POST', 'PATCH'],
  );
  assert.equal(JSON.parse(calls[2].init.body).delivery_status, 'dead_letter');
  const form = new URLSearchParams(calls[3].init.body);
  assert.equal(form.get('reference_id'), claim.entity_id);
  assert.equal(form.get('locale'), 'ar');
  assert.match(form.get('customer_message'), /المرجع: sample-proof/);
  assert.equal(calls[4].url.searchParams.get('delivery_status'), 'eq.dead_letter');
  assert.equal(JSON.parse(calls[4].init.body).delivery_status, 'sent');
});

test('an unclaimable privacy export cannot read personal data or create an object', async (t) => {
  const calls = isolate(t, workerEnv, ({ path, method }) => {
    if (path === '/rest/v1/privacy_export_requests')
      return method === 'GET'
        ? Response.json([{ id: requestId, user_id: null }])
        : Response.json([]);
  });
  const response = await invoke(privacy, { headers: workerHeaders });
  assert.equal(response.code, 200);
  assert.deepEqual(response.data, { ok: true, processed: 0, ready: 0, failed: 0 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url.searchParams.get('user_id'), 'eq.');
  assert.equal(calls[1].url.searchParams.get('status'), 'eq.requested');
  assert.equal(calls[1].url.searchParams.get('id'), 'eq.' + requestId);
});

test('readiness defaults require configured services and avoid returning secrets', async (t) => {
  const calls = isolate(t, { ...isolatedDb, READINESS_SKIP_NETWORK_CHECKS: 'true' });
  delete process.env.NODE_ENV;
  assert.equal(publicProviderMetadata().environment, 'unknown');
  const features = featureReadiness();
  assert.equal(features.core_commerce, false);
  assert.equal(features.notification_outbox, false);
  assert.equal(features.online_card, false);
  assert.equal(features.monitoring, false);
  assert.deepEqual(await connectivityChecks(), {
    supabase_catalog: true,
    form_endpoint: true,
    skipped: true,
  });
  assert.equal(calls.length, 0);
  assert.ok(
    !JSON.stringify(publicProviderMetadata()).includes(isolatedDb.SUPABASE_SERVICE_ROLE_KEY),
  );
});

test('multipart form interruptions are bounded and never return provider payloads', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = isolate(t, { ...isolatedDb, TURNSTILE_TEST_MODE: 'true' }, ({ host, init }) => {
    if (host === 'formspree.io')
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(null), { once: true });
        t.mock.timers.tick(25000);
      });
  });
  const response = await invoke(formFiles, {
    body: { turnstileToken: 'test-pass', payload: { message: 'Product question' } },
  });
  assert.equal(response.code, 502);
  assert.deepEqual(response.data, { ok: false, error: 'formspree_delivery_failed' });
  const attempt = calls.find((c) => c.host === 'formspree.io');
  assert.equal(attempt.init.signal.aborted, true);
  assert.equal(attempt.init.redirect, 'error');
});
