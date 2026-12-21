import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi, expect } from 'vitest';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import * as privateSession from '../../src/services/privateSession';
import { rememberCheckout } from '../../src/services/checkoutRecovery';
import OrderTrackingPage from '../../src/pages/OrderTrackingPage';

const identity = vi.hoisted(() => ({ user: null, loading: false }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => identity }));
const number = 'SHB-20261220-0000552';
const email = 'order@example.invalid';
const request = vi.fn();
const { readPrivateSession } = privateSession;
beforeEach(() => {
  identity.user = null;
  identity.loading = false;
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});
function Destination() {
  return <p>Verified order {useParams().orderNumber}</p>;
}
function tracking() {
  return (
    <MemoryRouter initialEntries={['/order-tracking']}>
      <LanguageProvider>
        <Routes>
          <Route path="/order-tracking" element={<OrderTrackingPage />} />
          <Route path="/order-tracking/:orderNumber" element={<Destination />} />
        </Routes>
      </LanguageProvider>
    </MemoryRouter>
  );
}

test('account history shows a partial result, hides other users, then offers safe retry after failure and a shop link when empty', async () => {
  identity.user = { id: 'shopper' };
  const order = {
    order_number: number,
    user_id: 'shopper',
    order_items: [{ sku: 'A', product_name: 'Shirt', quantity: 1 }],
    display_total: 125,
    display_currency: 'LYD',
    payment_status: 'partially_paid',
    order_status: 'processing',
  };
  request
    .mockResolvedValueOnce(
      Response.json({
        orders: [order, { ...order, user_id: 'other', order_number: 'foreign' }],
        unavailable: 1,
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ orders: [] }));
  render(tracking());
  expect(screen.getByText('Loading orders…')).toBeVisible();
  await screen.findByText(/Cloud synchronization is temporarily unavailable/);
  expect(screen.getByText(number)).toBeVisible();
  expect(screen.queryByText('foreign')).toBeNull();
  expect(screen.getByText('Partially Paid')).toBeVisible();
  expect(screen.getByText('View Details')).toHaveAttribute('href', '/order-tracking/' + number);
  fireEvent.click(screen.getByText('Retry'));
  await screen.findByText(/We could not load/);
  expect(screen.queryByText(number)).toBeNull();
  fireEvent.click(screen.getByText('Retry'));
  await screen.findByText('No orders yet.');
  expect(screen.getByText('Start shopping')).toHaveAttribute('href', '/shop');
  expect(request.mock.calls.every(([path]) => path === '/api/customer-orders?page=1')).toBe(true);
});

test.each([true, false])(
  'guest lookup pre-fills the owner receipt, retries private lookup and stores only an issued access link (%s)',
  async (linked) => {
    const orderNumber = linked ? number : 'SHB-20261220-0000553';
    await rememberCheckout({ owner: 'guest', requestId: 'test-request', lines: [] }, orderNumber);
    identity.loading = true;
    const { rerender } = render(tracking());
    let field = screen.getByLabelText('Order number');
    expect(field).toHaveValue('');
    trackDuringRestore(field);
    identity.loading = false;
    rerender(tracking());
    field = screen.getByLabelText('Order number');
    await waitFor(() => expect(field).toHaveValue(orderNumber));
    const track = () => fireEvent.submit(field.form);
    track();
    expect(screen.getByRole('alert')).toHaveTextContent(/Enter both/);
    fireEvent.change(field, { target: { value: orderNumber.toLowerCase() } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
    request
      .mockResolvedValueOnce(Response.json({ order: null }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(
        Response.json({
          order: { order_number: orderNumber },
          accessToken: linked ? 'issued-guest-test-link' : '',
        }),
      )
      .mockResolvedValueOnce(Response.json({ ok: true, status: 'confirmed' }));
    track();
    expect(screen.getByText('Checking…')).toBeDisabled();
    await screen.findByText(/No matching order/);
    track();
    await screen.findByText(/We could not check this order/);
    track();
    await screen.findByText('Verified order ' + orderNumber);
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ orderNumber, email });
    expect(await readPrivateSession('shababuna-order-access:' + orderNumber)).toBe(
      linked ? 'issued-guest-test-link' : null,
    );
    expect(JSON.stringify(sessionStorage)).not.toContain('issued-guest-test-link');
  },
);

test('typing takes priority over a late guest receipt and Arabic navigation keeps the support category', async () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  await rememberCheckout({ owner: 'guest', requestId: 'test-request', lines: [] }, number);
  render(tracking());
  const field = screen.getByLabelText('رقم الطلب');
  fireEvent.change(field, { target: { value: 'SHB-20261002-0001111' } });
  await act(async () => {
    await Promise.resolve();
  });
  expect(field).toHaveValue('SHB-20261002-0001111');
  expect(screen.getByText('تواصل مع الدعم')).toHaveAttribute('href', '/contact?type=order');
  expect(request).not.toHaveBeenCalled();
});
function trackDuringRestore(field) {
  expect(screen.getByText('Track Order')).toBeDisabled();
  fireEvent.submit(field.form);
  expect(request).not.toHaveBeenCalled();
}
test('owner change immediately clears loaded history, guest contact details and delayed guest navigation', async () => {
  identity.user = { id: 'first' };
  let reply;
  const lookupNumber = 'SHB-20261121-0000088';
  request
    .mockResolvedValueOnce(
      Response.json({ orders: [{ user_id: 'first', order_number: 'PRIVATE-A', order_items: [] }] }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    )
    .mockResolvedValueOnce(Response.json({ orders: [] }))
    .mockResolvedValueOnce(Response.json({ ok: true, status: 'confirmed' }));
  const { rerender } = render(tracking());
  await screen.findByText('PRIVATE-A');
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Order number'), { target: { value: lookupNumber } });
  fireEvent.click(screen.getByText('Track Order'));
  identity.user = { id: 'other' };
  rerender(tracking());
  expect(screen.queryByText('PRIVATE-A')).toBeNull();
  expect(screen.getByLabelText('Email')).toHaveValue('');
  expect(screen.getByLabelText('Order number')).toHaveValue('');
  await screen.findByText('No orders yet.');
  await act(async () =>
    reply(Response.json({ order: { order_number: lookupNumber }, accessToken: 'old-access-link' })),
  );
  expect(screen.queryByText(/Verified order/)).toBeNull();
  expect(await readPrivateSession('shababuna-order-access:' + lookupNumber)).toBeNull();
});
test('a guest lookup finishing private storage after sign-in cannot redirect the new account', async () => {
  const saved = Promise.withResolvers();
  const write = vi.spyOn(privateSession, 'savePrivateSession').mockReturnValueOnce(saved.promise);
  request
    .mockResolvedValueOnce(
      Response.json({ order: { order_number: number }, accessToken: 'guest-link' }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, status: 'confirmed' }))
    .mockResolvedValueOnce(Response.json({ orders: [] }));
  const { rerender } = render(tracking());
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Order number'), { target: { value: number } });
  fireEvent.click(screen.getByText('Track Order'));
  await waitFor(() =>
    expect(write).toHaveBeenCalledWith('shababuna-order-access:' + number, 'guest-link'),
  );
  identity.user = { id: 'new-owner' };
  rerender(tracking());
  await screen.findByText('No orders yet.');
  await act(async () => saved.resolve());
  expect(screen.getByLabelText('Order number')).toHaveValue('');
  expect(screen.getByLabelText('Email')).toHaveValue('');
  expect(screen.queryByText(/Verified order/)).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

test('stale account history cannot replace current account data', async () => {
  const saved = (id, reference) =>
    Response.json({ orders: [{ user_id: id, order_number: reference, order_items: [] }] });
  let reply;
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    )
    .mockResolvedValueOnce(saved('other', 'OWNER-B'));
  identity.user = { id: 'first' };
  const { rerender } = render(tracking());
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  identity.user = { id: 'other' };
  rerender(tracking());
  await screen.findByText('OWNER-B');
  await act(async () => reply(saved('first', 'PRIVATE-A')));
  expect(screen.queryByText('PRIVATE-A')).toBeNull();
  expect(screen.getByText('OWNER-B')).toBeVisible();
});

test('tracking warns on missing history and keeps the retry status visible while refreshing known orders', async () => {
  const block = Promise.withResolvers();
  identity.user = { id: 'buyer' };
  request
    .mockResolvedValueOnce(Response.json({ orders: [], unavailable: 2 }))
    .mockResolvedValueOnce(
      Response.json({
        orders: [{ id: 'entry', user_id: 'buyer', order_number: number, order_items: [] }],
        unavailable: 1,
      }),
    )
    .mockImplementationOnce(() => block.promise);
  render(tracking());
  fireEvent.click(await screen.findByText('Retry'));
  await screen.findByText(number);
  fireEvent.click(screen.getByText('Retry'));
  expect(screen.getByText('Retrying…')).toBeDisabled();
  expect(screen.getByText(number)).toBeVisible();
  await act(async () => block.resolve(Response.json({ orders: [], unavailable: 2 })));
  await screen.findByText('Retry');
  expect(screen.queryByText('No orders yet.')).toBeNull();
  expect(screen.queryByText('Start shopping')).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});
