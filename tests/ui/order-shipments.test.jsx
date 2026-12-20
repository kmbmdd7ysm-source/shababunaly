import { test, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import OrderShipments from '../../src/components/account/OrderShipments';

test('shows each verified parcel once in Arabic with isolated tracking numbers and a valid update time', () => {
  const first = {
    status: 'PICKED_UP',
    trackingNumber: 'FIRST',
    carrier: 'مندوب',
    updatedAt: '2026-12-01T10:00:00Z',
  };
  const { container } = render(
    <dl>
      <OrderShipments
        lang="ar"
        shipment={first}
        shipments={[
          first,
          null,
          { status: 'DELIVERED', trackingNumber: 'SECOND', updatedAt: 'bad' },
          { status: 'invalid', trackingNumber: 'NOT-PUBLIC' },
        ]}
      />
    </dl>,
  );
  expect(screen.getByText('FIRST')).toHaveAttribute('dir', 'ltr');
  expect(screen.getByText('الشحنة 2')).toBeVisible();
  expect(screen.getByText('تم التسليم')).toBeVisible();
  expect(screen.getByText('SECOND')).toBeVisible();
  expect(screen.queryByText('NOT-PUBLIC')).toBeNull();
  expect(container.querySelectorAll('time')).toHaveLength(1);
});
test('keeps a single shipment readable for earlier orders', () => {
  render(
    <dl>
      <OrderShipments
        lang="en"
        shipment={{ status: 'ISSUE', trackingNumber: 'TRACK-1' }}
        shipments={[]}
      />
    </dl>,
  );
  expect(screen.getByText('Delivery Issue')).toBeVisible();
  expect(screen.getByText('Tracking number')).toBeVisible();
  expect(screen.getByText('TRACK-1')).toBeVisible();
});

test('parcel numbers follow dispatch even if an older delivery gets another update', () => {
  const rows = [
    { status: 'PICKED_UP', trackingNumber: 'SECOND', shippedAt: '2026-11-02T10:00:00Z' },
    { status: 'DELIVERED', trackingNumber: 'FIRST', pickedUpAt: '2026-11-01T10:00:00Z' },
  ];
  render(
    <dl>
      <OrderShipments lang="en" shipments={rows} />
    </dl>,
  );
  expect(screen.getByText('Tracking number 1').nextElementSibling).toHaveTextContent('FIRST');
  expect(screen.getByText('Tracking number 2').nextElementSibling).toHaveTextContent('SECOND');
  expect(rows[0].trackingNumber).toBe('SECOND');
});
