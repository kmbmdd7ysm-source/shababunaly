import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi, expect } from 'vitest';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import AddressesSection from '../../src/components/account/AddressesSection';
import ReturnsSection from '../../src/components/account/ReturnsSection';
import {
  listAddresses,
  setDefaultAddress,
  saveAddress,
  validateAddress,
} from '../../src/services/account/addressService';
import {
  listMyReturns,
  createReturnRequest,
  cancelReturnRequest,
} from '../../src/services/returns';

const state = vi.hoisted(() => ({ user: null, client: null }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('../../src/services/supabase.ts', () => ({ getSupabase: async () => state.client }));
const request = vi.fn();
const owner = 'shopper';
const address = {
  id: 'desk',
  label: 'Office',
  first_name: 'Buyer',
  last_name: 'Test',
  address_line_1: 'Central',
  address_line_2: 'Room 1',
  city: 'Tripoli',
  region: 'West',
  country: 'LY',
  postal_code: '12345',
  company: 'Team',
  phone: '123',
};
const input = {
  firstName: 'Buyer',
  lastName: 'Test',
  addressLine1: 'Office',
  city: 'Tripoli',
  country: 'LY',
};
const book = () => render(<AddressesSection userId={owner} language="en" pick={(v) => v.en} />);
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const change = (target, value) => fireEvent.change(target, { target: { value } });
const error = (error) => Response.json({ error }, { status: 409 });
const addresses = (...rows) => Response.json({ addresses: rows });
beforeEach(() => {
  state.user = { id: owner };
  state.client = null;
  vi.stubGlobal('fetch', request);
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});
test('address editing handles legacy lines, local validation, country postal rules, cancellation and a concurrent deletion', async () => {
  request
    .mockResolvedValueOnce(addresses(address))
    .mockResolvedValueOnce(error('address_not_found'))
    .mockResolvedValueOnce(addresses({ ...address, is_default: true }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(addresses());
  book();
  await screen.findByText('Office');
  click('Set default');
  await screen.findByText(/no longer exists/);
  click('Set default');
  await screen.findByText('Default address updated.');
  expect(screen.queryByText('Set default')).toBeNull();
  click('Edit');
  expect(screen.getByLabelText('Company (optional)')).toHaveValue('Team');
  click('Cancel');
  expect(screen.getByLabelText('Company (optional)')).toHaveValue('');
  click('Edit');
  const select = (code) => {
    fireEvent.click(document.querySelector('#address-country'));
    const search = screen.getByRole('combobox');
    change(search, code);
    fireEvent.keyDown(search, { key: 'Enter' });
  };
  select('US');
  const postal = document.querySelector('[name=postalCode]');
  expect(postal).toHaveValue('12345');
  change(postal, 'invalid');
  click('Save address');
  expect(screen.getByText('Invalid value')).toBeVisible();
  select('LY');
  expect(postal).toHaveValue('');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  confirm.mockReturnValueOnce(false);
  click('Delete');
  expect(request).toHaveBeenCalledTimes(3);
  click('Delete');
  await screen.findByText('Address deleted.');
  expect(screen.getByText('Add address')).toBeVisible();
  expect(screen.queryByText('Office')).toBeNull();
  const payloads = request.mock.calls
    .filter(([, init]) => init.method === 'POST')
    .map(([, init]) => JSON.parse(init.body));
  expect(payloads).toEqual([
    { action: 'default', id: 'desk' },
    { action: 'default', id: 'desk' },
    { action: 'delete', id: 'desk' },
  ]);
  for (const [url, init] of request.mock.calls) {
    expect(url).toBe('/api/customer-addresses');
    expect(init).toMatchObject({
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'X-Shababuna-Account': owner },
    });
  }
});

test('saved address limits, server errors and reload failures do not report false success', async () => {
  request
    .mockResolvedValueOnce(addresses({ id: 'thin' }, { id: 'wrong', country: 'not-a-country' }))
    .mockResolvedValueOnce(error('address_limit'))
    .mockResolvedValueOnce(new Response('invalid', { status: 500 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(error('address_not_found'))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(new Response('down', { status: 500 }));
  book();
  const edit = await screen.findAllByText('Edit');
  fireEvent.click(edit[1]);
  expect(document.querySelector('[name=country]')).toHaveValue('US');
  click('Cancel');
  fireEvent.click(edit[0]);
  expect(screen.getByLabelText('Label')).toHaveValue('Home');
  expect(screen.getByLabelText('Address line 1')).toHaveValue('');
  for (const [name, value] of Object.entries(input))
    if (name !== 'country') change(document.querySelector('[name=' + name + ']'), value);
  click('Save address');
  await screen.findByText(/30 addresses/);
  expect(screen.getByLabelText('Address line 1')).toHaveValue('Office');
  fireEvent.click(screen.getAllByText('Delete')[0]);
  await screen.findByText(/Something went wrong/);
  fireEvent.click(screen.getAllByText('Delete')[0]);
  await screen.findByText(/no longer exists/);
  expect(screen.queryByText('Address deleted.')).toBeNull();
  for (const [name, value] of Object.entries(input))
    if (name !== 'country') change(document.querySelector('[name=' + name + ']'), value);
  click('Save address');
  await screen.findByText(/Something went wrong/);
  expect(screen.queryByText('Address saved.')).toBeNull();
});

test('confirms address creation only after the refreshed address book contains the saved row', async () => {
  const refresh = Promise.withResolvers();
  request
    .mockResolvedValueOnce(addresses())
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockImplementationOnce(() => refresh.promise);
  book();
  await screen.findByText('No saved addresses');
  for (const [name, value] of Object.entries(input))
    if (name !== 'country') change(document.querySelector('[name=' + name + ']'), value);
  click('Save address');
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(screen.queryByText('Address saved.')).toBeNull();
  refresh.resolve(addresses({ ...address, label: 'New office' }));
  expect(await screen.findByText('Address saved.')).toBeVisible();
  expect(screen.getByText(/New office/)).toBeVisible();
  expect(screen.getByLabelText('Address line 1')).toHaveValue('');
  expect(request.mock.calls.map(([, init]) => init.method || 'GET')).toEqual([
    'GET',
    'POST',
    'GET',
  ]);
});

test('aborting an address read on unmount does not replace the next account with an error', async () => {
  request.mockImplementationOnce(
    (_, { signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      ),
  );
  const page = book();
  const signal = request.mock.calls[0][1].signal;
  await act(async () => page.unmount());
  expect(signal.aborted).toBe(true);
  request.mockResolvedValueOnce(addresses(address));
  book();
  expect(await screen.findByText('Office')).toBeVisible();
  expect(screen.queryByText(/Something went wrong/)).toBeNull();
});

test('address API normalizes sparse legacy lines and rejects incomplete Canadian addresses before saving', async () => {
  request
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(addresses({ id: 'old', line1: 'Before', line2: 'Unit 3' }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({}));
  expect(await listAddresses(owner)).toEqual([]);
  expect(await listAddresses(owner)).toMatchObject([
    { address_line_1: 'Before', address_line_2: 'Unit 3' },
  ]);
  expect(await setDefaultAddress(owner, 'old')).toEqual([]);
  expect(await saveAddress(owner, input)).toMatchObject({
    address_line_1: '',
    address_line_2: null,
  });
  expect(validateAddress({ ...input, country: 'CA', postalCode: 'wrong' }).errors.postalCode).toBe(
    'invalid',
  );
  expect(
    validateAddress({ ...input, country: 'CA', region: 'AB', postalCode: 'A1A 1A1' }).valid,
  ).toBe(true);
});

const now = '2026-12-20T00:00:00.000Z';
const today = () => new Date(Date.now() - 60000).toISOString();
const retail = { name: 'Jersey', sku: 'BLUE', variantId: 'B', quantity: 3 };
const delivered = (orderNumber, extra = {}) => ({
  orderNumber,
  source: 'cloud',
  orderStatus: 'delivered',
  deliveredAt: today(),
  items: [retail],
  ...extra,
});
const prior = {
  id: 'return-A',
  order_number: 'A',
  return_number: 'R-1',
  status: 'requested',
  created_at: now,
  reason: 'Too large',
};
function returnsDb() {
  const db = {
    from: vi.fn(() => db),
    select: () => db,
    eq: vi.fn(() => db),
    order: () => db,
    limit: vi.fn(async () => ({ data: [] })),
    rpc: vi.fn(),
  };
  state.client = db;
  return db;
}
test('returns list recovers from failures, excludes stale, customized, wholesale and active claims and handles both forms of cancellation error', async () => {
  const db = returnsDb();
  db.limit
    .mockResolvedValueOnce({ error: new Error('Disconnected') })
    .mockResolvedValueOnce({ error: 'offline' })
    .mockResolvedValueOnce({
      data: [
        prior,
        { id: 'unknown', created_at: now, refund_amount: 12.5 },
        { id: 'external', created_at: now, status: 'deferred' },
      ],
    })
    .mockResolvedValueOnce({ data: [{ ...prior, status: 'cancelled' }] });
  db.rpc
    .mockResolvedValueOnce({ error: new Error('Already reviewed') })
    .mockResolvedValueOnce({ error: 'Refused' })
    .mockResolvedValueOnce({ data: null });
  request.mockResolvedValue(new Response(null, { status: 503 }));
  render(
    <LanguageProvider>
      <ReturnsSection
        orders={[
          delivered('A'),
          delivered('B', { deliveredAt: null, updatedAt: today() }),
          delivered('local', { source: 'local' }),
          delivered('shipped', { orderStatus: 'shipped' }),
          delivered('custom', { items: [{ ...retail, customizable: true }] }),
          delivered('bulk', { items: [{ ...retail, purchaseMode: 'wholesale' }] }),
          delivered('dated', { deliveredAt: '1999-01-02' }),
          delivered('future', { deliveredAt: '2099-01-02' }),
          delivered('none', { deliveredAt: null }),
          delivered('unknown', { items: null }),
          delivered('bad', { items: [{ sku: 'missing' }] }),
        ]}
      />
    </LanguageProvider>,
  );
  await screen.findByText(/Returns could not be loaded. Disconnected/);
  click('Refresh');
  await screen.findByText(/^Returns could not be loaded\.$/);
  click('Refresh');
  await screen.findByText('Unknown');
  expect(screen.getByText('deferred')).toBeVisible();
  expect(screen.getByText('$12.50 USD')).toBeVisible();
  expect(screen.getAllByRole('option').map((o) => o.value)).toEqual(['B']);
  expect(db.eq).toHaveBeenCalledWith('user_id', owner);
  click('Cancel request');
  await screen.findByText(/Could not cancel: Already reviewed/);
  click('Cancel request');
  await screen.findByText(/Could not cancel: Refused/);
  click('Cancel request');
  await screen.findByText('Cancelled');
  expect(db.rpc).toHaveBeenLastCalledWith('customer_cancel_return_request', {
    p_return_id: 'return-A',
    p_note: 'Cancelled by customer.',
  });
  expect(screen.getAllByRole('option').map((o) => o.value)).toEqual(['A', 'B']);
});

test('return submission caps quantities for the selected delivery, strips unsafe text, preserves a failed draft and reloads the committed claim', async () => {
  const db = returnsDb();
  db.limit
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: [{ ...prior, order_number: 'B', status: 'under_review' }] });
  db.rpc
    .mockResolvedValueOnce({ error: 'pending review' })
    .mockResolvedValueOnce({ error: new Error('not available') })
    .mockResolvedValueOnce({ data: null });
  request.mockResolvedValueOnce(Response.json({ ok: true }));
  render(
    <LanguageProvider>
      <ReturnsSection
        orders={[delivered('A'), delivered('B', { items: [{ variantId: 'red' }, retail] })]}
      />
    </LanguageProvider>,
  );
  const select = await screen.findByLabelText('Delivered order');
  change(select, 'B');
  const reason = screen.getByLabelText('Reason');
  change(reason, '<Size mismatch>');
  change(screen.getByLabelText('Details'), ' <other> ');
  fireEvent.submit(reason.form);
  expect(screen.getByText(/Choose at least/)).toBeVisible();
  for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
  const [one, three] = screen.getAllByRole('spinbutton');
  change(one, '0');
  change(three, '99');
  fireEvent.submit(reason.form);
  await screen.findByText(/Return request failed: pending review/);
  expect(reason).toHaveValue('<Size mismatch>');
  fireEvent.submit(reason.form);
  await screen.findByText(/Return request failed: not available/);
  fireEvent.submit(reason.form);
  await screen.findByText('Under review');
  expect(db.rpc).toHaveBeenLastCalledWith('create_return_request', {
    p_order_number: 'B',
    p_reason: 'Size mismatch',
    p_details: 'other',
    p_items: [
      { variantId: 'red', sku: 'red', name: '', quantity: 1 },
      { variantId: 'B', sku: 'BLUE', name: 'Jersey', quantity: 3 },
    ],
  });
  expect(screen.getByLabelText('Delivered order')).toHaveValue('A');
  expect(screen.getByLabelText('Reason')).toHaveValue('');
});

test('Arabic return history displays refunds and unknown states without requiring a delivered order', async () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  const db = returnsDb();
  db.limit.mockResolvedValueOnce({
    data: [
      { id: 'missing', created_at: now },
      { ...prior, status: 'refunded', refund_amount: 2 },
    ],
  });
  render(
    <LanguageProvider>
      <ReturnsSection />
    </LanguageProvider>,
  );
  await screen.findByText('تم رد المبلغ');
  expect(screen.getByText('غير معروف')).toBeVisible();
  expect(screen.getByText('$2.00 USD')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'إلغاء الطلب' })).toBeNull();
});

test('a missing cloud client cannot create or cancel requests, and a missing user never issues a read', async () => {
  expect(await listMyReturns(null)).toEqual([]);
  expect(await listMyReturns(owner)).toEqual([]);
  const payload = {
    orderNumber: 'shb-test',
    reason: 'Fit',
    items: [{ variant_id: 'RED' }, { sku: 'GREEN' }, {}],
  };
  await expect(createReturnRequest({ ...payload, items: [] })).rejects.toThrow(
    'invalid_return_request',
  );
  await expect(createReturnRequest(payload)).rejects.toThrow('cloud_not_configured');
  await expect(cancelReturnRequest({ returnId: 'A' })).rejects.toThrow('cloud_not_configured');
  const db = returnsDb();
  db.rpc.mockResolvedValue({ data: { return_number: 'R-Test' } });
  request.mockResolvedValue(new Response(null, { status: 503 }));
  await expect(createReturnRequest(payload)).resolves.toMatchObject({ return_number: 'R-Test' });
  await expect(cancelReturnRequest({ returnId: 'A' })).resolves.toMatchObject({
    return_number: 'R-Test',
  });
  expect(db.rpc.mock.calls[0][1].p_items.map((i) => i.sku)).toEqual(['RED', 'GREEN']);
  expect(request.mock.calls.every(([path]) => path === '/api/formspree')).toBe(true);
  state.user = null;
  render(
    <LanguageProvider>
      <ReturnsSection />
    </LanguageProvider>,
  );
  expect(screen.getByText('Loading returns…')).toBeVisible();
  expect(db.limit).not.toHaveBeenCalled();
});
