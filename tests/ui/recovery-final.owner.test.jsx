import { webcrypto } from 'node:crypto';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { it, vi, expect, afterEach, beforeEach, describe } from 'vitest';
import OrderDetailPage from '../../src/pages/OrderDetailPage';
import {
  validateSpecialRequestFiles,
  submitSpecialRequest,
  startSpecialRequestPayment,
  getMySpecialRequests,
  respondToSpecialRequest,
} from '../../src/services/specialRequests';
const live = vi.hoisted(() => ({
  auth: { user: null, loading: false },
  lang: 'en',
  read: vi.fn(),
  save: vi.fn(),
  load: vi.fn(),
  pay: vi.fn(),
  legacy: vi.fn(),
}));
vi.mock('../../src/context/LanguageContext', () => ({
  useLanguage: () => ({ lang: live.lang, t: { nav: { home: 'Home' } }, pick: (m) => m[live.lang] }),
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => live.auth }));
vi.mock('../../src/services/orders', () => ({ getOrderDetails: live.load }));
vi.mock('../../src/services/privateSession', () => ({
  readPrivateSession: live.read,
  savePrivateSession: live.save,
}));
vi.mock('../../src/services/paymentRecovery', () => ({ retryOrderPayment: live.pay }));
vi.mock('../../src/services/supabase.ts', () => ({ getSupabase: live.legacy }));
const route = () => (
  <MemoryRouter initialEntries={['/order-tracking/LOCAL-SAMPLE']}>
    <Routes>
      <Route path="/order-tracking/:orderNumber" element={<OrderDetailPage />} />
    </Routes>
  </MemoryRouter>
);
const item = {
  name: 'Isolated shoe',
  quantity: 1,
  variant: JSON.stringify({ Size: 9, color: 'listed-colorway', option: 'Limited' }),
  unitPrice: 135,
  lineTotal: 135,
};
const order = {
  orderNumber: 'LOCAL-SAMPLE',
  createdAt: '2026-12-01T14:00:00Z',
  verifiedAt: '2026-12-10T12:00:00Z',
  paymentMethod: 'cash_deposit',
  paymentStatus: 'pending',
  orderStatus: 'awaiting_payment',
  fulfillmentStatus: 'pending',
  amountDueNow: 67.5,
  outstandingBalance: 135,
  items: [item],
  displayCurrency: 'USD',
  total: 135,
  subtotal: 135,
};
const success = (add = {}) => ({ state: 'success', order: { ...order, ...add } });
beforeEach(() => {
  live.lang = 'en';
  live.auth = { user: null, loading: false };
  live.read.mockResolvedValue('');
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
describe('Order disclosure, payment recovery and guest identity', () => {
  it('verifies email before issuing a browser session and does not carry guest authority across account changes', async () => {
    live.load
      .mockResolvedValueOnce({ state: 'verification-required' })
      .mockResolvedValueOnce({ ...success(), accessToken: 'local-only' })
      .mockResolvedValueOnce({ state: 'not-found' });
    const view = render(route());
    const open = await screen.findByRole('button', { name: 'Open Order' });
    expect(open).toBeDisabled();
    expect(screen.queryByText(item.name)).toBeNull();
    fireEvent.change(screen.getByLabelText('Order email'), {
      target: { value: 'qa@example.invalid' },
    });
    fireEvent.click(open);
    await screen.findByText(item.name);
    expect(live.load.mock.calls[1][0]).toEqual({
      orderNumber: order.orderNumber,
      email: 'qa@example.invalid',
    });
    expect(live.save).toHaveBeenCalledWith('shababuna-order-access:LOCAL-SAMPLE', 'local-only');
    expect(screen.getByText('Size 9 · Limited')).toBeVisible();
    expect(screen.getByText('67.50 USD')).toBeVisible();
    live.auth = { user: { id: 'second' }, loading: false };
    view.rerender(route());
    expect(screen.queryByText(item.name)).toBeNull();
    expect(await screen.findByRole('alert')).toHaveTextContent('not found');
    expect(live.load.mock.calls[2][0]).toEqual({
      orderNumber: order.orderNumber,
      userId: 'second',
    });
  });
  it('keeps a reference during a transient polling failure, reflects recovery and hides data upon revocation', async () => {
    let refresh;
    const interval = globalThis.setInterval;
    vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...args) => {
      if (ms === 180_000) {
        refresh = fn;
        return interval(() => {}, ms);
      }
      return interval(fn, ms, ...args);
    });
    live.read.mockResolvedValue('isolated-session');
    live.load
      .mockResolvedValueOnce(success())
      .mockResolvedValueOnce({ state: 'error' })
      .mockResolvedValueOnce(success({ displayAmountDueNow: 3.5 }))
      .mockResolvedValueOnce({ state: 'not-found' });
    render(route());
    await screen.findByText(item.name);
    expect(live.load.mock.calls[0][0].accessToken).toBe('isolated-session');
    await waitFor(() => expect(refresh).toBeTypeOf('function'));
    const tick = async () =>
      act(async () => {
        refresh();
        await Promise.resolve();
      });
    await tick();
    expect(screen.getByText(/last saved status/)).toBeVisible();
    expect(screen.getByText(item.name)).toBeVisible();
    await tick();
    expect(screen.queryByText(/last saved status/)).toBeNull();
    expect(screen.getByText('3.50 USD')).toBeVisible();
    await tick();
    expect(screen.queryByText(item.name)).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Order email' })).toBeRequired();
  });
  it('retries a failed guest read and renders legacy variants without exposing internal colour identifiers', async () => {
    live.lang = 'ar';
    live.load.mockResolvedValueOnce({ state: 'error' }).mockResolvedValueOnce(
      success({
        items: [
          '',
          { size: 8, colourway: 'Red', style: 'Red' },
          'Black',
          '{damaged',
          '[]',
          null,
          { size: 7, colour: 'standard', style: 'Tall' },
        ].map((variant) => ({ ...item, variant })),
      }),
    );
    render(route());
    fireEvent.click(await screen.findByRole('button', { name: 'إعادة المحاولة' }));
    expect(await screen.findByText('المقاس 8 · Red')).toBeVisible();
    expect(screen.getByText('المقاس 7 · Tall')).toBeVisible();
    expect(screen.getByText('Black')).toBeVisible();
    expect(screen.queryByText(/standard/)).toBeNull();
    expect(live.load).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['cash', 'Cash on Delivery'],
    ['gift', 'Gift card'],
    ['cash_deposit', 'Advance cash payment'],
    ['bank_transfer', 'Bank Transfer'],
  ])('does not offer duplicate online collection for %s', async (method, label) => {
    live.load.mockResolvedValueOnce(success({ paymentMethod: method, deliveryProfile: 'ready' }));
    render(route());
    await screen.findByText(item.name);
    expect(screen.getByText(label)).toBeVisible();
    if (method === 'cash') expect(screen.getByText('Pay on delivery')).toBeVisible();
    expect(screen.queryByText(/Retry Payment/)).toBeNull();
    expect(live.pay).not.toHaveBeenCalled();
  });
  it.each([
    ['payment_provider_not_connected', /temporarily unavailable/],
    ['network_failure', /No additional order/],
  ])('retains a previously issued online order on %s', async (error, message) => {
    live.pay.mockRejectedValueOnce(new Error(error));
    live.load.mockResolvedValueOnce(success({ paymentMethod: 'libyan_bank_card' }));
    render(route());
    fireEvent.click(await screen.findByRole('button', { name: /Retry Payment/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(live.pay).toHaveBeenCalledTimes(1);
    expect(live.pay.mock.calls[0][0].orderNumber).toBe(order.orderNumber);
    expect(screen.getByText(item.name)).toBeVisible();
  });
});
describe('Private inquiry attachments, retry and optional provider handling', () => {
  const file = (n, name = 'roster.csv', type = 'text/csv') =>
    new File([new Uint8Array(n)], name, { type });
  it('rejects swapped media, wrong roles, unsupported files and size boundary violations before sending', () => {
    expect(validateSpecialRequestFiles(null)).toEqual([]);
    expect(() => validateSpecialRequestFiles(file(45))).toThrow('product_image_must_be_image');
    expect(() => validateSpecialRequestFiles(file(5, 'x.jpg', 'text/csv'))).toThrow(
      'unsupported_file_type',
    );
    expect(() =>
      validateSpecialRequestFiles(null, [file(5, 'x.bin', 'application/octet-stream')]),
    ).toThrow('unsupported_file_type');
    expect(() => validateSpecialRequestFiles(null, Array(6).fill(file(1)))).toThrow(
      'too_many_files',
    );
    expect(() => validateSpecialRequestFiles(null, [file(0)])).toThrow('invalid_file_size');
    expect(() => validateSpecialRequestFiles(null, [file(1 + 2 ** 21)])).toThrow(
      'invalid_file_size',
    );
    expect(() => validateSpecialRequestFiles(null, [file(2 ** 21), file(1 + 2 ** 20)])).toThrow(
      'files_too_large',
    );
    expect(validateSpecialRequestFiles(null, [file(2 ** 21), file(2 ** 20)])).toHaveLength(2);
  });
  it('uses the same inquiry key after a dropped response, preserves roles and removes its key after confirmation', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce(Response.json({ ok: true, request: { reference: 'qa-only' } }));
    vi.stubGlobal('fetch', fetcher);
    const request = {
      payload: { product: 'Only for tests' },
      productImage: file(12, 'shoe.PNG', 'image/png'),
      additionalFiles: [file(8)],
      accessToken: 'local-only',
    };
    await expect(submitSpecialRequest(request)).rejects.toThrow('lost');
    expect(Object.keys(sessionStorage).length).toBe(1);
    expect(JSON.stringify(sessionStorage)).not.toMatch(/shoe|roster|Only for tests|local-only/);
    await expect(submitSpecialRequest(request)).resolves.toEqual({ reference: 'qa-only' });
    const [first, next] = fetcher.mock.calls;
    expect(first[0]).toBe('/api/special-request');
    expect(first[1].headers.Authorization).toBe('Bearer local-only');
    expect(JSON.parse(first[1].body).idempotencyKey).toBeTruthy();
    expect(first[1].body).toEqual(next[1].body);
    expect(JSON.parse(next[1].body).files.map((a) => [a.role, a.originalName])).toEqual([
      ['product_image', 'shoe.PNG'],
      ['additional_file', 'roster.csv'],
    ]);
    expect(sessionStorage.length).toBe(0);
  });
  it('refuses incomplete receipts and malformed payment results, and never navigates on error', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ error: 'unconfigured' }, { status: 400 }))
      .mockResolvedValueOnce(new Response('error', { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    const payment = {
      requestNumber: 'sample',
      customerEmail: 'qa@example.invalid',
      paymentMethod: 'online_card',
    };
    const before = location.href;
    for (let n = 0; n < 2; n++)
      await expect(submitSpecialRequest({ payload: {} })).rejects.toThrow(
        'special_request_unavailable',
      );
    await expect(startSpecialRequestPayment(payment)).rejects.toThrow('unconfigured');
    await expect(startSpecialRequestPayment(payment)).rejects.toThrow(
      'special_request_payment_failed',
    );
    expect(location.href).toEqual(before);
    expect(fetcher.mock.calls.every(([path]) => path.startsWith('/api/'))).toBe(true);
  });
  it('returns explicit errors when the legacy connector is absent or denies the customer', async () => {
    live.legacy.mockResolvedValue(null);
    await expect(getMySpecialRequests()).rejects.toThrow('cloud_not_configured');
    await expect(respondToSpecialRequest('x', 'accept')).rejects.toThrow('cloud_not_configured');
    const error = new Error('denied');
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ error })
      .mockResolvedValueOnce({ data: { status: 'declined' } });
    const list = vi.fn().mockResolvedValueOnce({ error }).mockResolvedValueOnce({ data: null });
    live.legacy.mockResolvedValue({ rpc, from: () => ({ select: () => ({ order: list }) }) });
    await expect(getMySpecialRequests()).rejects.toThrow('denied');
    await expect(getMySpecialRequests()).resolves.toEqual([]);
    await expect(respondToSpecialRequest('x', 'decline')).rejects.toThrow('denied');
    await expect(respondToSpecialRequest('x', 'decline', 'A'.repeat(2100))).resolves.toEqual({
      status: 'declined',
    });
    expect(rpc.mock.calls[1][1].p_note.length).toBe(2000);
  });
});
