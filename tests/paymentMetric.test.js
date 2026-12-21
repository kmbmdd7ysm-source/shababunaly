import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paymentMetric } from '../api/payment-webhook.ts';
test('failed retries and expired sessions cannot credit an earlier deposit again', () => {
  for (const balance of ['', 'failed', 'partially_paid', 'paid']) {
    assert.equal(paymentMetric('payment', 'failed', balance), 'payment_failed');
    for (const status of ['cancelled', 'expired', 'pending'])
      assert.equal(paymentMetric('payment', status, balance), null);
  }
});
test('record a financial event only when the provider and ledger agree', () => {
  assert.equal(paymentMetric('payment', 'succeeded', 'paid'), 'purchase_completed');
  assert.equal(paymentMetric('payment', 'succeeded', 'partially_paid'), 'deposit_paid');
  for (const balance of ['refunded', 'partially_refunded'])
    assert.equal(paymentMetric('refund', 'refunded', balance), 'refund_completed');
  for (const status of ['pending', 'failed', ''])
    assert.equal(paymentMetric('payment', 'succeeded', status), null);
  assert.equal(paymentMetric('refund', 'refunded', 'paid'), null);
  assert.equal(paymentMetric('refund', 'failed', 'refunded'), null);
  assert.equal(paymentMetric('other', 'succeeded', 'paid'), null);
});
