import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import handler, { refundTerms } from '../api/refund.ts';
import { getPaymentAdapter } from '../api/payments/registry.ts';
import {
  useProviderFixtures,
  execute,
  admin,
  req,
  row,
  post,
  query,
  ref,
  rest,
  email,
  service,
  json,
  apiKey,
  token,
  invalidOrigin,
  enableAnalytics,
  blob,
  refund,
  sha,
} from './api-fixtures/provider.mjs';

describe('Refund delivery and audit', () => {
  useProviderFixtures();

  const provider = 'online_card',
    transactionId = 'fixture-tx-965';
  const purchase = {
    id: 'paid-order',
    order_number: ref,
    total: 119,
    amount_paid: '77.10',
    amount_refunded: '1.45',
    currency: 'USD',
    payment_provider: provider,
    payment_reference: transactionId,
    customer_email: email,
  };
  const fields = {
    orderNumber: ref,
    amount: 75.65,
    reason: 'Incorrect size',
    returnRequestId: 'fixture-return',
  };
  const auth = { authorization: token() };
  const lookup = (patch = {}) => row(query(rest + 'orders'), [{ ...purchase, ...patch }]);
  const body = (fields, status, reason, queue = [], headers = auth) =>
    execute(handler, req(fields, headers), status, reason, queue);
  const result = { id: 'r71', status: 'PENDING' };
  const upstream = () => post(refund, result);
  const audit = () => post(rest + 'security_events', {});
  const success = { ok: true, provider, refundId: 'r71', status: 'pending' };
  test('staff refund rejects wrong method and origin, excessive body, denied rate limit, missing/invalid identity, insufficient role and missing MFA', async () => {
    await execute(handler, { method: 'GET' }, 405, 'method_not_allowed');
    await body(fields, 403, 'origin_not_allowed', [], invalidOrigin);
    await body(fields, 413, 'request_too_large', [], { 'content-length': '32001' });
    await execute(handler, req(fields, auth), 429, 'rate_limited', [], false);
    await body(fields, 401, 'unauthorized', [], {});
    await body(fields, 401, 'invalid_access_token', [], { authorization: 'Bearer bad' });
    await body(fields, 401, 'unauthorized', [admin('operations', 401)]);
    await body(fields, 403, 'staff_required', [admin('sales')]);
    await body(fields, 403, 'mfa_required', [admin()], { authorization: token('aal1') });
    await body(fields, 503, 'refund_unconfirmed', [admin('operations', 503)]);
  });
  test('invalid order identifiers and non-positive, fractional-cent, unbounded, non-finite, exponent or malformed amounts cannot dispatch provider action', async () => {
    await body(undefined, 400, 'invalid_refund_request', [admin()]);
    await body({ ...fields, orderNumber: 'bad' }, 400, 'invalid_refund_request', [admin()]);
    for (const amount of [
      0,
      -1,
      '-1',
      '',
      null,
      false,
      undefined,
      {},
      ['10'],
      0.001,
      0.005,
      0.009,
      '75.6510',
      '75.650001',
      '1e1',
      'nan',
      '0.00000',
      Infinity,
      NaN,
      '10000000000000',
    ]) {
      assert.deepEqual(refundTerms(purchase, { amount }), { error: 'invalid_refund_request' });
      await body({ ...fields, amount }, 400, 'invalid_refund_request', [admin()]);
    }
  });
  test('precise remaining balance is the upper bound for numeric and fixed-precision strings including exhausted orders', async () => {
    for (const amount of [75.65, '75.65', '75.650000'])
      assert.deepEqual(refundTerms(purchase, { amount }), {
        provider,
        transactionId,
        amount: 75.65,
      });
    assert.deepEqual(
      refundTerms({ ...purchase, amount_paid: 0.3, amount_refunded: 0.2 }, { amount: 0.1 }),
      { provider, transactionId, amount: 0.1 },
    );
    assert.deepEqual(
      refundTerms(
        { ...purchase, amount_paid: '120', amount_refunded: '0.0000' },
        { amount: '100' },
      ),
      { provider, transactionId, amount: 100 },
    );
    for (const [patch, amount] of [
      [{}, 75.66],
      [{}, 77.1],
      [{ amount_paid: 0.3, amount_refunded: 0.2 }, 0.11],
      [{ amount_paid: 1, amount_refunded: 1 }, 0.01],
      [{ amount_paid: 1, amount_refunded: 2 }, 0.01],
      [{ amount_paid: 'wrong' }, 1],
      [{ amount_refunded: undefined }, 1],
      [{ amount_refunded: '-0.01' }, 1],
    ]) {
      await body({ ...fields, amount }, 409, 'refund_exceeds_refundable_amount', [
        admin(),
        lookup(patch),
      ]);
    }
  });
  test('refund requires an existing ledger order, a known and enabled provider, a recorded transaction and identical optional client references', async (t) => {
    for (const data of [[], {}, null])
      await body(fields, 404, 'order_not_found', [admin(), row(query(rest + 'orders'), data)]);
    for (const patch of [
      { payment_provider: '' },
      { payment_provider: null },
      { payment_reference: '  ' },
      { payment_reference: 42 },
      { payment_reference: 'x'.repeat(241) },
    ])
      await body(fields, 409, 'refund_payment_mismatch', [admin(), lookup(patch)]);
    for (const patch of [
      { provider: 'libyan_bank_card' },
      { transactionId: 'other-tx' },
      { provider: '' },
      { transactionId: 42 },
      { transactionId: ' ' + transactionId },
    ]) {
      await body({ ...fields, ...patch }, 409, 'refund_payment_mismatch', [admin(), lookup()]);
    }
    for (const payment_provider of ['manual-online_card', 'cash', 'offline'])
      await body(fields, 503, 'refund_provider_not_connected', [
        admin(),
        lookup({ payment_provider }),
      ]);
    const adapter = getPaymentAdapter(provider);
    const original = adapter.refund;
    t.after(() => {
      adapter.refund = original;
    });
    adapter.refund = undefined;
    await body(fields, 503, 'refund_provider_not_connected', [admin(), lookup()]);
    adapter.refund = original;
    delete process.env.PAYMENTS_REFUND_URL;
    await body(fields, 503, 'refund_provider_not_connected', [admin(), lookup()]);
  });
  test('provider errors and missing provider refund IDs never yield an accepted refund or an audit success', async () => {
    await body(fields, 429, 'provider_rejected', [admin(), lookup(), post(refund, {}, 429)]);
    await body(fields, 502, 'provider_rejected', [admin(), lookup(), post(refund, {}, 502)]);
    await body(fields, 504, 'refund_unconfirmed', [
      admin(),
      lookup(),
      { ...upstream(), error: Object.assign(new Error('timeout'), { name: 'AbortError' }) },
    ]);
    await body(fields, 503, 'refund_unconfirmed', [
      admin(),
      lookup(),
      { ...upstream(), error: 'offline' },
    ]);
    await body(fields, 503, 'refund_unconfirmed', [admin(), lookup(), post(refund, {})]);
  });
  test('accepted refund uses only the matched order, trusted currency and transaction. Retries are stable and audit data excludes raw customer email', async () => {
    enableAnalytics();
    const keys = [];
    for (const [patch, order, role] of [
      [{}, {}, 'operations'],
      [{ amount: '75.650000', provider, transactionId }, {}, 'admin'],
      [{ amount: '0.01' }, {}, 'super_admin'],
      [{}, { payment_reference: 'different-tx' }, 'admin'],
      [{ returnRequestId: null }, {}, 'admin'],
      [{ idempotencyKey: 'client-declared' }, {}, 'admin'],
    ]) {
      const request = { ...fields, ...patch };
      const paymentRef = order.payment_reference || transactionId;
      const {
        calls: [identity, read, dispatch, analytic, record],
      } = await body(request, 202, success, [
        admin(role),
        lookup(order),
        upstream(),
        blob('refund_requested', 'r71'),
        audit(),
      ]);
      assert.equal(identity.init.headers.Authorization, auth.authorization);
      assert.equal(read.init.headers.Authorization, 'Bearer ' + service);
      assert.equal(new URL(read.url).searchParams.get('order_number'), 'eq.' + ref);
      assert.equal(dispatch.init.headers.Authorization, 'Bearer ' + apiKey);
      assert.deepEqual(json(dispatch), {
        provider,
        paymentMethod: provider,
        transactionId: paymentRef,
        amount: Number(request.amount),
        amountMinor: Math.round(Number(request.amount) * 100),
        currency: 'USD',
        reason: fields.reason,
        metadata: {
          orderNumber: ref,
          returnRequestId: request.returnRequestId,
          requestedBy: 'fixture-staff',
        },
      });
      const key = dispatch.init.headers['Idempotency-Key'];
      assert.equal(
        key,
        'refund:' +
          sha(
            JSON.stringify([
              'paid-order',
              paymentRef,
              request.returnRequestId,
              Math.round(Number(request.amount) * 100),
              request.idempotencyKey || '',
            ]),
          ),
      );
      keys.push(key);
      assert.equal(json(analytic).source_event_id, 'r71');
      assert.equal(json(analytic).event_name, 'refund_requested');
      assert.match(json(analytic).customer_hash, /^[0-9a-f]{64}$/);
      assert.equal(json(record).user_id, 'fixture-staff');
      assert.equal(json(record).event_type, 'refund_requested');
      assert.equal(json(record).context.providerRefundId, 'r71');
      assert.equal(json(record).context.amount, Number(request.amount));
      for (const call of [dispatch, analytic, record]) assert(!call.init.body.includes(email));
    }
    assert.equal(keys[0], keys[1]);
    assert.equal(new Set(keys).size, 5);
  });
  test('legacy order service and post-dispatch audit failures never disclose private diagnostics', async () => {
    const rejected = { ok: false, error: 'refund_unconfirmed' };
    await body(fields, 503, rejected, [
      admin(),
      row(query(rest + 'orders'), 'private ' + service, 503),
    ]);
    await body(fields, 500, rejected, [
      admin(),
      lookup(),
      upstream(),
      post(rest + 'security_events', 'private ' + service, 500),
    ]);
    await body(fields, 503, rejected, [
      admin(),
      lookup(),
      { ...upstream(), error: new Error('private ' + service) },
    ]);
  });
  test('a valid return lacking optional currency keeps USD on both dispatch and audit. Missing failure status defaults to unconfirmed', async () => {
    enableAnalytics();
    const {
      calls: [, , dispatch, analytic],
    } = await body(fields, 202, success, [
      admin(),
      lookup({ currency: null }),
      upstream(),
      blob('refund_requested', 'r71'),
      audit(),
    ]);
    assert.equal(json(dispatch).currency, 'USD');
    assert.equal(json(analytic).currency, 'USD');
    await body(fields, 503, 'refund_unconfirmed', [
      admin(),
      lookup(),
      { ...upstream(), error: { status: 0, message: service } },
    ]);
  });
});
