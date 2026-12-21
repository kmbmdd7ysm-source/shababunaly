import assert from 'node:assert/strict';
import test from 'node:test';
import { validOrder, orderItems } from '../supabase/functions/_shared/order-input.ts';
const item = { productId: 'p', variantId: 'v', quantity: 1 };
const input = {
  idempotencyKey: '00000000-0000-4000-8000-000000000001',
  paymentMethod: 'bank_transfer',
  currency: 'USD',
  shipping: { country: 'LY' },
  items: [item],
};
test('order validation retains separate guest and authenticated address requirements', () => {
  assert.ok(validOrder(input, false));
  assert.equal(validOrder(input, true), false);
  const guest = {
    ...input,
    email: 'shop@example.invalid',
    shipping: {
      ...input.shipping,
      firstName: 'Test',
      lastName: 'Example',
      line1: 'Test road',
      city: 'Tripoli',
    },
  };
  assert.ok(validOrder(guest, true));
  for (const email of [false, undefined, ['shop@example.invalid'], 'missing'])
    assert.equal(validOrder({ ...guest, email }, true), false);
  for (const field of Object.keys(guest.shipping))
    assert.equal(
      validOrder({ ...guest, shipping: { ...guest.shipping, [field]: '' } }, true),
      false,
    );
});
test('rejects malformed lines and never forwards a client price to the order RPC', () => {
  for (const body of [
    null,
    [],
    {},
    { items: [] },
    { items: new Array(51).fill(item) },
    { idempotencyKey: '-'.repeat(36) },
    { shipping: null },
    { currency: 'EUR' },
    { paymentMethod: ['cash'] },
    { paymentMethod: 'unknown' },
  ])
    assert.equal(
      validOrder(body && Object.keys(body).length ? { ...input, ...body } : body, false),
      false,
    );
  for (const line of [
    null,
    [],
    ...['1', -1, 0, 1.5, 1000].map((quantity) => ({ ...item, quantity })),
    { ...item, variantId: ' ' },
    { ...item, productId: 'x'.repeat(81) },
    { ...item, purchaseMode: ['retail'] },
    { ...item, purchaseMode: 'invalid' },
  ])
    assert.equal(validOrder({ ...input, items: [line] }, false), false);
  const lines = [
    { ...item, price: 0 },
    { ...item, quantity: 999, purchaseMode: 'WHOLESALE', price: -1 },
  ];
  assert.ok(validOrder({ ...input, items: lines }, false));
  assert.deepEqual(orderItems(lines), [
    { ...item, purchaseMode: 'retail' },
    { ...item, quantity: 999, purchaseMode: 'wholesale' },
  ]);
});
