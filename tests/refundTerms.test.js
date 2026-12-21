import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refundTerms } from '../api/refund.ts';

const order = {
  payment_provider: 'online_card',
  payment_reference: 'paid-order-1',
  amount_paid: '0.30',
  amount_refunded: '0.1000',
};
test('refund uses the recorded transaction and exact remaining minor units', () => {
  for (const amount of [0.2, '0.2000'])
    assert.deepEqual(refundTerms(order, { amount }), {
      provider: 'online_card',
      transactionId: 'paid-order-1',
      amount: 0.2,
    });
  assert.equal(refundTerms(order, { amount: 0.21 }).error, 'refund_exceeds_refundable_amount');
  for (const invalid of [null, false, {}, [], Number.NaN, 0, -1, 0.001, '1e-2', '0.0101', ''])
    assert.equal(refundTerms(order, { amount: invalid }).error, 'invalid_refund_request');
  for (const bad of [
    { amount_paid: null },
    { amount_refunded: 'missing' },
    { amount_refunded: '0.301' },
  ])
    assert.equal(
      refundTerms({ ...order, ...bad }, { amount: 0.01 }).error,
      'refund_exceeds_refundable_amount',
    );
});
test('a refund cannot change the payment channel or target another transaction', () => {
  for (const input of [
    { provider: 'libyan_bank_card' },
    { transactionId: 'other' },
    { transactionId: ['paid-order-1'] },
  ])
    assert.equal(refundTerms(order, { amount: 0.01, ...input }).error, 'refund_payment_mismatch');
  for (const bad of [
    { payment_provider: null },
    { payment_reference: '' },
    { payment_reference: 'x'.repeat(241) },
  ])
    assert.equal(
      refundTerms({ ...order, ...bad }, { amount: 0.01 }).error,
      'refund_payment_mismatch',
    );
});
