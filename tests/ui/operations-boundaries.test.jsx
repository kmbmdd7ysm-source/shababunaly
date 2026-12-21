import { render, fireEvent, screen, within, waitFor, act } from '@testing-library/react';
import { vi, beforeEach, afterEach, expect, it } from 'vitest';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import Dashboard from '../../src/pages/OperationsDashboardPage';
import {
  MasterDataManager,
  ShippingRatesManager,
  HeroContentManager,
  StockMovementManager,
} from '../../src/components/operations/OperationsMasterData';
import {
  InventoryCsvManager,
  EnterpriseOperationsPanel,
} from '../../src/components/operations/OperationsEnterpriseModules';
import OperationsControlCenter from '../../src/components/operations/OperationsControlCenter';
import {
  OrderOperationsCard,
  QuoteCard,
  ReturnOperationsCard,
  DesignProofCard,
  SpecialRequestOperationsCard,
  ShippingQuoteRow,
  ProductContentCard,
  CatalogRow,
} from '../../src/components/operations/OperationsCommerceModules';
const api = vi.hoisted(() => ({
  session: {},
  load: vi.fn(),
  staff: vi.fn(),
  notify: vi.fn(),
  rpc: vi.fn(),
  write: vi.fn(),
  drop: vi.fn(),
  refresh: vi.fn(),
  metrics: vi.fn(),
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => api.session }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ refresh: api.refresh }),
}));
vi.mock('../../src/services/operations', async (original) => ({
  ...(await original()),
  loadOperationsDashboard: api.load,
  loadAdminUsers: api.staff,
}));
vi.mock('../../src/services/formspree', () => ({ sendFormspree: api.notify }));
vi.mock('../../src/services/supabase', () => ({
  getSupabase: async () => ({
    rpc: api.rpc,
    from: (table) => ({
      select: () => ({ maybeSingle: api.metrics }),
      upsert: (row) => ({ select: () => ({ single: () => api.write(table, row) }) }),
      delete: () => ({ eq: (field, id) => api.drop(table, field, id) }),
    }),
  }),
}));
const actor = (role) => ({ id: 'staff-1', email: 'team@example.invalid', app_metadata: { role } });
const order = {
  id: 'order',
  order_number: 'O-1',
  order_status: 'received',
  payment_status: 'partially_paid',
  customer_email: 'qa@example.invalid',
  amount_paid: 30,
  amount_due_now: 45,
  subtotal: 75,
  total: 75,
  outstanding_balance: 45,
  shipping_country_code: 'TN',
  shipping_quote_required: true,
};
const variant = {
  sku: 'S-1',
  product_name: 'First shirt',
  product_id: 'shirt',
  variant_id: 'shirt-S',
  unit_price: 51,
  inventory_quantity: 2,
  active: true,
  variant_data: { color: 'navy', size: 'S' },
};
const quote = {
  id: 'quote',
  quote_number: 'Q-1',
  status: 'deposit_required',
  subtotal: 100,
  amount_due_now: 25,
  amount_paid: 25,
  outstanding_balance: 75,
  total: 100,
  request_data: { customerEmail: 'qa@example.invalid' },
};
const design = { id: 'design', name: 'Custom jersey', status: 'draft' };
const request = {
  id: 'request',
  request_number: 'R-1',
  status: 'submitted',
  order_id: 'order',
  order_number: 'O-1',
  refund_amount: 3,
};
const state = {
  catalog: [
    variant,
    { ...variant, sku: 'S-2', variant_id: 'shirt-M' },
    {
      ...variant,
      sku: 'J-1',
      product_id: 'jumper',
      product_name: 'Blue jumper',
      variant_id: 'jumper-S',
    },
  ],
  orders: [
    order,
    { id: 'prior', order_status: 'delivered', order_number: 'O-2' },
    { id: 'cancel', order_number: 'O-3', order_status: 'cancelled' },
  ],
  quotes: [quote],
  designs: [design],
  returns: [request],
  specialRequests: [{ ...request, id: 'special', request_number: 'SR-2' }],
  brands: [{ id: 'brand', name: 'Studio', slug: 'studio' }],
  categories: [{ id: 'category', name_en: 'Jerseys' }],
  warehouses: [
    { id: 'ly', code: 'LY', name: 'Tripoli' },
    { id: 'cn', code: 'CN', name: 'Yiwu' },
  ],
  organizations: [
    { id: 'club', name: 'Club' },
    { id: 'club2', name: 'Club 2' },
  ],
  contracts: [{ id: 'contract', title: 'Team supply', status: 'draft' }],
  lockers: [
    { id: 'locker', name: 'Locker', slug: 'locker' },
    { id: 'locker2', name: 'Locker 2' },
  ],
  paymentProofs: [{ id: 'proof', status: 'submitted', amount: 9, proof_number: 'PP-1' }],
  inventoryImports: [
    { id: 'batch', status: 'applied', batch_id: 'batch', source_name: 'old.csv', row_count: 2 },
  ],
  securityEvents: [{ id: 'audit1', severity: 'critical', event_type: 'login' }],
  notifications: [{ id: 13, delivery_status: 'failed', event_type: 'order' }],
  auditLog: [{ id: 'entry', action: 'shipment_change' }],
  mediaAssets: [{ id: 'asset', security_status: 'quarantined', original_name: 'proof.png' }],
  carriers: [{ id: 'carrier', name: 'Postal', active: true }],
  suppliers: [{ id: 'factory', name: 'Factory' }],
  shipments: [{ id: 'parcel', shipment_number: 'S-1', order_id: 'order' }],
  invoices: [{ id: 'bill', invoice_number: 'I-1', total: 75 }],
  purchaseOrders: [{ id: 'po', po_number: 'P-1' }],
  reorders: [{ id: 'reorder', request_number: 'RE-1' }],
  messages: [{ id: 'note', body: 'Check design' }],
  exchangeRate: 9,
};
const change = (el, value) => fireEvent.change(el, { target: { value } });
const pick = (v) => v?.en || String(v || '');
const withView = (child) => (
  <MemoryRouter initialEntries={['/operations']}>
    <LanguageProvider>{child}</LanguageProvider>
  </MemoryRouter>
);
const Btn = (root, name) => within(root).getByRole('button', { name });
const props = { pick, run: vi.fn() };
beforeEach(() => {
  api.session = {
    user: actor('super_admin'),
    session: { access_token: 'test-only' },
    loading: false,
  };
  api.load.mockResolvedValue(state);
  api.staff.mockResolvedValue([
    { id: 'staff-1', role: 'super_admin', email: 'team@example.invalid' },
    { id: 'staff-2', role: 'sales', email: 'user@example.invalid' },
  ]);
  api.rpc.mockResolvedValue({ data: { id: 'result' } });
  api.metrics.mockResolvedValue({ data: { purchases: 4, recognized_revenue_usd: 343 } });
  api.write.mockResolvedValue({ data: { id: 'new' } });
  api.drop.mockResolvedValue({});
  props.run.mockImplementation((_label, action) => action());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function Destination() {
  const here = useLocation();
  return <span>{here.pathname + here.search}</span>;
}
function dashboard() {
  return render(
    withView(
      <Routes>
        <Route path="/operations" element={<Dashboard />} />
        <Route path="/account" element={<Destination />} />
      </Routes>,
    ),
  );
}
it('loads current fulfillment groups and restricts role edits to authorized operators', async () => {
  const { container } = dashboard();
  await screen.findByText('Country shipping rates');
  expect(screen.getByText('Active orders').nextElementSibling).toHaveTextContent('1');
  expect(screen.getByText('Staff access')).toBeVisible();
  expect((await screen.findByText('Completed purchases')).nextElementSibling).toHaveTextContent(
    '4',
  );
  expect(screen.getByText('Shipping quotes').nextElementSibling).toHaveTextContent('1');
  expect(screen.getByText('Catalog variants').nextElementSibling).toHaveTextContent('3');
  expect(screen.getByText('Failed notifications').nextElementSibling).toHaveTextContent('1');
  const rows = container.querySelectorAll('.staff-access-table select');
  expect(rows[0]).toBeDisabled();
  expect(rows[1]).toBeEnabled();
  const fetcher = vi.fn().mockResolvedValue(
    Response.json({
      ok: true,
      user: { id: 'staff-2', email: 'user@example.invalid', role: 'operations' },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  change(rows[1], 'operations');
  fireEvent.click(rows[1].closest('tr').querySelector('button'));
  await screen.findByText('Staff role updated securely.');
  expect(fetcher).toHaveBeenCalledWith(
    '/api/admin-users',
    expect.objectContaining({ body: JSON.stringify({ userId: 'staff-2', role: 'operations' }) }),
  );
  expect(api.refresh).toHaveBeenCalledWith({ quiet: true });
  expect(api.load).toHaveBeenCalledTimes(2);
  const query = screen.getByPlaceholderText('Search SKU or product');
  change(query, ' Shirt-M ');
  const table = query.closest('section').querySelector('tbody');
  expect(table.querySelectorAll('tr')).toHaveLength(1);
  expect(table).toHaveTextContent('S-2');
  change(query, 'unlisted');
  expect(table.querySelectorAll('tr')).toHaveLength(0);
  fireEvent.click(screen.getByText('Refresh'));
  await waitFor(() => expect(api.load).toHaveBeenCalledTimes(3));
});
it.each([
  [null, '/account?returnTo=/operations'],
  [{ user_metadata: { role: 'super_admin' } }, '/account'],
])('rejects an unauthenticated or untrusted staff identity %#', async (user, path) => {
  api.session = { user, loading: false };
  dashboard();
  expect(await screen.findByText(path)).toBeVisible();
  expect(api.load).not.toHaveBeenCalled();
  expect(api.staff).not.toHaveBeenCalled();
});
it('handles temporary dashboard failures without exposing staff in a sales session', async () => {
  api.session = { user: actor('sales') };
  api.load
    .mockRejectedValueOnce(new Error('cloud_not_configured'))
    .mockRejectedValueOnce(new Error('unreachable'))
    .mockResolvedValueOnce({ orders: null, quotes: 'invalid' });
  api.metrics.mockResolvedValue({ error: new Error('unavailable') });
  dashboard();
  expect(await screen.findByText('Connect Supabase to activate operations.')).toBeVisible();
  expect(screen.queryByText('Staff access')).toBeNull();
  expect(api.staff).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Refresh'));
  expect(await screen.findByText(/Operations data could not be loaded/)).toHaveTextContent(
    'unreachable',
  );
  fireEvent.click(screen.getByText('Refresh'));
  expect(await screen.findByText(/No pending international shipping quotes/)).toBeVisible();
  expect(await screen.findByText(/Connect the analytics migration/)).toBeVisible();
  expect(screen.getByText('Active quotes').nextElementSibling).toHaveTextContent('0');
});
it('does not invalidate the customer catalogue after a rejected exchange rate, then retries successfully', async () => {
  api.staff.mockRejectedValueOnce(new Error('user directory offline'));
  api.rpc.mockResolvedValueOnce({ error: new Error('staff verification required') });
  dashboard();
  await screen.findByText('user directory offline');
  const rate = screen.getByLabelText('USD → LYD');
  change(rate, '10.5');
  fireEvent.submit(rate.closest('form'));
  expect(await screen.findByText(/Could not save/)).toHaveTextContent(
    'staff verification required',
  );
  expect(api.refresh).not.toHaveBeenCalled();
  fireEvent.submit(rate.closest('form'));
  await screen.findByText('Exchange rate saved and notification queued.');
  expect(api.rpc).toHaveBeenLastCalledWith('staff_set_exchange_rate', { p_rate: 10.5 });
  expect(api.refresh).toHaveBeenCalledTimes(1);
});
const b = (name) => screen.getByRole('button', { name });
const fill = (pairs, root = screen) => {
  for (const [label, value] of pairs) change(root.getByLabelText(label), value);
};
const click = (name) => fireEvent.click(b(name));
const runCheck = async (name, payload) =>
  waitFor(() =>
    expect(api.rpc).toHaveBeenCalledWith('staff_' + name, expect.objectContaining(payload)),
  );
it('edits a selected warehouse and clears the previous identifier on a new warehouse', async () => {
  render(<MasterDataManager {...props} data={state} />);
  const warehouse = within(screen.getByText('Warehouse').closest('article'));
  const select = warehouse.getByRole('combobox');
  expect(warehouse.getByRole('button', { name: 'Save' })).toBeDisabled();
  change(select, 'ly');
  expect(warehouse.getByLabelText('Name')).toHaveValue('Tripoli');
  change(warehouse.getByLabelText('City'), 'Tripoli');
  fireEvent.click(warehouse.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(api.write).toHaveBeenCalledWith(
      'warehouses',
      expect.objectContaining({ id: 'ly', code: 'LY', active: true, city: 'Tripoli' }),
    ),
  );
  fireEvent.click(warehouse.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.drop).toHaveBeenCalledWith('warehouses', 'id', 'ly'));
  change(select, '');
  expect(warehouse.getByLabelText('City')).toHaveValue('');
  expect(warehouse.queryByRole('button', { name: 'Delete' })).toBeNull();
  fill(
    [
      ['Name', 'Foshan'],
      ['Code', 'CN2'],
      ['Country', 'CN'],
      ['City', 'Foshan'],
    ],
    warehouse,
  );
  fireEvent.click(warehouse.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(api.write).toHaveBeenLastCalledWith('warehouses', {
      name: 'Foshan',
      code: 'CN2',
      country_code: 'CN',
      city: 'Foshan',
      active: true,
    }),
  );
});
it('records a negative movement with an explicit warehouse, variant, reason and idempotency key', async () => {
  render(<StockMovementManager {...props} warehouses={state.warehouses} catalog={state.catalog} />);
  expect(b('Record Movement')).toBeDisabled();
  fill([
    ['Warehouse', 'cn'],
    ['SKU / Variant', 'shirt-M'],
    ['Movement', 'damage'],
    ['Quantity delta', '-2'],
    ['Audit note', 'Damaged box'],
  ]);
  click('Record Movement');
  await runCheck('record_stock_movement', {
    p_warehouse_id: 'cn',
    p_variant_id: 'shirt-M',
    p_movement_type: 'damage',
    p_quantity_delta: -2,
    p_reference_type: 'manual',
    p_note: 'Damaged box',
    p_idempotency_key: expect.stringMatching(/^[0-9a-f-]{36}$/i),
  });
});
it('preserves domestic shipping policy when adding, changing or disabling an international rate', async () => {
  render(
    <ShippingRatesManager
      {...props}
      rows={[{ country_code: 'TN', rate_usd: 15, note: 'Approved', active: true }]}
      lang="en"
    />,
  );
  const countries = screen.getByLabelText('Country');
  expect([...countries.options].map((o) => o.value)).not.toContain('LY');
  expect(b('Save Country Rate')).toBeDisabled();
  change(countries, 'TN');
  expect(screen.getByLabelText('Internal note')).toHaveValue('Approved');
  change(screen.getByLabelText('Flat retail shipping (USD)'), '17.55');
  change(screen.getByLabelText('Internal note'), 'New quote');
  click('Save Country Rate');
  await runCheck('set_country_shipping_rate', {
    p_country_code: 'TN',
    p_rate_usd: 17.55,
    p_note: 'New quote',
    p_active: true,
  });
  change(countries, 'FR');
  expect(screen.getByLabelText('Flat retail shipping (USD)')).toHaveValue(null);
  fireEvent.click(screen.getByRole('checkbox'));
  click('Save Country Rate');
  await runCheck('set_country_shipping_rate', {
    p_country_code: 'FR',
    p_rate_usd: null,
    p_active: false,
  });
});
it('validates both hero URLs over HTTPS and retains deliberate disablement in the isolated payload', async () => {
  render(
    <HeroContentManager {...props} row={{ content_value: { enabled: true }, updated_at: '1' }} />,
  );
  fill([
    ['Desktop MP4 URL', 'http://example.invalid/video.mp4'],
    ['Mobile MP4 URL', 'http://example.invalid/small.mp4'],
  ]);
  expect(screen.getByText('Use secure HTTPS video URLs only.')).toBeVisible();
  expect(b('Save Hero Media')).toBeDisabled();
  change(screen.getByLabelText('Desktop MP4 URL'), 'https://example.invalid/large.mp4');
  expect(b('Save Hero Media')).toBeDisabled();
  change(screen.getByLabelText('Mobile MP4 URL'), '');
  fireEvent.click(screen.getByRole('checkbox'));
  click('Save Hero Media');
  await runCheck('update_site_content', {
    p_content_key: 'home_hero',
    p_public_read: true,
    p_content_value: {
      enabled: false,
      desktopVideoUrl: 'https://example.invalid/large.mp4',
      mobileVideoUrl: '',
    },
  });
});
function upload(el, name, csv) {
  const file = new File([csv], name, { type: 'text/csv' });
  file.text = async () => csv;
  fireEvent.change(el, { target: { files: [file] } });
}
const inventory = 'warehouse_code,sku,on_hand\nLY,"S-1",12';
it('requires a new stock preview for each CSV and sends the exact authorized preview batch to apply', async () => {
  api.rpc
    .mockResolvedValueOnce({
      data: { ok: false, errors: [{ row: 2, sku: 'S-1', error: 'count_below_reserved' }] },
    })
    .mockResolvedValueOnce({
      data: {
        ok: true,
        batchId: 'confirmed',
        preview: [
          { sku: 'S-1', reserved: 2, warehouseCode: 'LY', beforeOnHand: 8, afterOnHand: 12 },
        ],
      },
    });
  const { container } = render(<InventoryCsvManager {...props} state={state} />);
  const input = container.querySelector('input[type=file]');
  expect(b('Validate & Preview')).toBeDisabled();
  upload(input, 'bad.csv', 'bad');
  await screen.findByText('invalid_inventory_csv_size');
  upload(input, 'try.csv', inventory);
  await screen.findByText(/1 rows parsed/);
  click('Validate & Preview');
  expect(await screen.findByText(/count_below_reserved/)).toBeVisible();
  expect(b('Apply Import')).toBeDisabled();
  upload(input, 'review.csv', inventory);
  await screen.findByText(/1 rows parsed/);
  click('Validate & Preview');
  expect(await screen.findByText('LY: 8 → 12')).toBeVisible();
  click('Apply Import');
  await runCheck('apply_inventory_batch', {
    p_batch_id: 'confirmed',
    p_source_name: 'review.csv',
    p_dry_run: false,
    p_rows: [
      { row_number: 2, warehouse_code: 'LY', sku: 'S-1', on_hand: '12', reorder_point: '0' },
    ],
  });
  fireEvent.click(screen.getByText('Recent inventory imports'));
  click('Rollback');
  await runCheck('rollback_inventory_batch', { p_batch_id: 'batch' });
});
it('never associates an earlier preview with a newly selected inventory file', async () => {
  let finish;
  api.rpc.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { container } = render(<InventoryCsvManager {...props} state={state} />);
  const input = container.querySelector('input[type=file]');
  upload(input, 'old.csv', inventory);
  await screen.findByText(/1 rows parsed/);
  click('Validate & Preview');
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  upload(input, 'new.csv', inventory + '\nCN,S-2,5');
  await screen.findByText(/2 rows parsed/);
  await act(async () => finish({ data: { ok: true, batchId: 'old-version' } }));
  expect(b('Apply Import')).toBeDisabled();
});
it('submits organization contract and locker mutations with the selected business reference', async () => {
  render(<EnterpriseOperationsPanel {...props} state={state} />);
  expect(b('Create Contract')).toBeDisabled();
  const input = (label, v) => change(screen.getByPlaceholderText(label), v);
  const org = screen.getAllByLabelText('Organization');
  change(org[0], 'club2');
  input('Quote ID (optional)', 'quote');
  input('Contract title', '  New terms ');
  change(screen.getByLabelText('Contract terms JSON'), '{"deposit":50}');
  click('Create Contract');
  await waitFor(() =>
    expect(api.write).toHaveBeenCalledWith('organization_contracts', {
      organization_id: 'club2',
      quote_id: 'quote',
      title: 'New terms',
      status: 'draft',
      terms: { deposit: 50 },
    }),
  );
  const locker = within(b('Create Team Locker').closest('form'));
  const [member, status, access] = locker.getAllByRole('combobox');
  change(member, 'club2');
  change(status, 'paused');
  change(access, 'code');
  input('Store name', 'Locker A');
  input('team-store-slug', 'CLUB-A');
  click('Create Team Locker');
  await waitFor(() =>
    expect(api.write).toHaveBeenCalledWith('team_locker_stores', {
      organization_id: 'club2',
      slug: 'club-a',
      name: 'Locker A',
      status: 'paused',
      access_mode: 'code',
      created_by: null,
    }),
  );
  const [store, visibility] = within(b('Add Product').closest('form')).getAllByRole('combobox');
  change(store, 'locker2');
  change(visibility, 'hidden');
  input('Catalog product ID', 'shirt');
  click('Add Product');
  await waitFor(() =>
    expect(api.write).toHaveBeenCalledWith('team_locker_products', {
      locker_store_id: 'locker2',
      product_id: 'shirt',
      status: 'hidden',
      variant_ids: [],
    }),
  );
  change(screen.getByLabelText('Reorder status'), 'accepted');
  await waitFor(() =>
    expect(api.write).toHaveBeenCalledWith(
      'reorder_requests',
      expect.objectContaining({ id: 'reorder', status: 'accepted' }),
    ),
  );
});
it.each([
  ['Verify', 'verified'],
  ['Reject', 'rejected'],
])('routes proof action %s only to review, never to the payment RPC', async (label, status) => {
  render(<EnterpriseOperationsPanel {...props} state={state} />);
  change(screen.getByPlaceholderText('Review note'), 'Reviewed against report');
  click(label);
  await runCheck('review_payment_proof', {
    p_proof_id: 'proof',
    p_status: status,
    p_review_note: 'Reviewed against report',
  });
  expect(api.rpc).toHaveBeenCalledTimes(1);
});
it('discards a slow inventory file read if a replacement has already been parsed', async () => {
  const { container } = render(<InventoryCsvManager {...props} state={state} />);
  const input = container.querySelector('input[type=file]');
  const first = new File([], 'first.csv');
  let finish;
  first.text = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  fireEvent.change(input, { target: { files: [first] } });
  upload(input, 'second.csv', inventory + '\nCN,S-2,5');
  await screen.findByText(/2 rows parsed/);
  await act(async () => finish(inventory));
  expect(screen.getByText(/2 rows parsed/)).toBeVisible();
  click('Validate & Preview');
  await runCheck('apply_inventory_batch', {
    p_source_name: 'second.csv',
    p_rows: expect.arrayContaining([expect.objectContaining({ sku: 'S-2' })]),
  });
});
it('keeps Apply disabled for an incomplete server preview result', async () => {
  api.rpc.mockResolvedValueOnce({
    data: {
      ok: true,
      preview: [{ sku: 'S-1', reserved: 2, warehouseCode: 'LY', beforeOnHand: 8, afterOnHand: 12 }],
    },
  });
  const { container } = render(<InventoryCsvManager {...props} state={state} />);
  upload(container.querySelector('input[type=file]'), 'review.csv', inventory);
  await screen.findByText(/1 rows parsed/);
  click('Validate & Preview');
  await screen.findByText('LY: 8 → 12');
  expect(b('Apply Import')).toBeDisabled();
});
const byHint = (label, value) => change(screen.getByPlaceholderText(label), value);
const inTable = (row) => (
  <table>
    <tbody>{row}</tbody>
  </table>
);
it('restricts an incoming order to allowed transitions and separates workflow from settlement', async () => {
  render(<OrderOperationsCard {...props} order={order} />);
  expect(b('Update Status')).toBeDisabled();
  const status = screen.getByLabelText('Next valid status');
  expect([...status.options].map((option) => option.value)).not.toContain('delivered');
  change(status, 'confirmed');
  click('Update Status');
  await runCheck('update_order_workflow', {
    p_order_id: 'order',
    p_order_status: 'confirmed',
    p_payment_status: null,
  });
  change(screen.getAllByRole('spinbutton')[0], '21.50');
  change(screen.getAllByRole('combobox')[1], 'libyan_bank_card');
  byHint('Reference', 'POS 8');
  click('Confirm Payment');
  await runCheck('record_payment', {
    p_order_id: 'order',
    p_amount: 21.5,
    p_method: 'libyan_bank_card',
    p_reference: 'POS 8',
  });
});
it('limits refunds to the remaining paid balance, including previous refunds', async () => {
  render(
    <OrderOperationsCard
      {...props}
      order={{ ...order, order_status: 'delivered', amount_due_now: 0, amount_refunded: 20 }}
    />,
  );
  expect(screen.queryByText('Confirm Payment')).toBeNull();
  expect(screen.getByLabelText('Next valid status').options).toHaveLength(1);
  const amount = screen.getByRole('spinbutton');
  change(amount, '10.01');
  expect(b('Confirm Refund')).toBeDisabled();
  change(amount, '10');
  byHint('Refund reference', 'Credit 81');
  click('Confirm Refund');
  await runCheck('record_refund', {
    p_order_id: 'order',
    p_amount: 10,
    p_reference: 'Credit 81',
    p_return_request_id: null,
  });
});
it('allows only the exact quote installment via a selected method and reference', async () => {
  render(<QuoteCard {...props} quote={quote} />);
  const due = screen.getByDisplayValue('25');
  change(due, '24');
  expect(b('Confirm Payment')).toBeDisabled();
  change(due, '25');
  change(screen.getAllByRole('combobox')[1], 'cash');
  byHint('Reference', 'C-15');
  click('Confirm Payment');
  await runCheck('record_quote_payment', {
    p_quote_id: 'quote',
    p_method: 'cash',
    p_amount: 25,
    p_reference: 'C-15',
  });
});
it('includes shipping, tax and discount when sending a reviewed quote', async () => {
  render(<QuoteCard {...props} quote={{ ...quote, status: 'under_review', amount_due_now: 0 }} />);
  change(screen.getByRole('combobox'), 'quote_sent');
  byHint('Subtotal', '15.11');
  byHint('Shipping', '2.10');
  byHint('Tax', '1.03');
  byHint('Discount', '4.10');
  click('Save Quote');
  await runCheck('update_quote', { p_quote_id: 'quote', p_status: 'quote_sent', p_total: 14.14 });
});
it('offers restocking on receipt of an approved return and records the resolution', async () => {
  render(
    <ReturnOperationsCard
      {...props}
      request={{ ...request, status: 'approved', requested_items: [{ quantity: 1, sku: 'S-1' }] }}
      orders={[order]}
    />,
  );
  expect(screen.getByText('1 × S-1')).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  fill([
    ['Next return status', 'received'],
    ['Resolution', 'replacement'],
  ]);
  fireEvent.click(screen.getByRole('checkbox'));
  byHint('Staff note sent to customer', 'Exchange approved');
  click('Save Return');
  await runCheck('update_return_request', {
    p_return_id: 'request',
    p_status: 'received',
    p_resolution: 'replacement',
    p_restock: true,
    p_staff_note: 'Exchange approved',
  });
});
it('links the refund to its own return and refuses to exceed remaining paid funds', async () => {
  const pending = { ...request, status: 'refund_pending' };
  const { rerender } = render(<ReturnOperationsCard {...props} request={pending} orders={[]} />);
  expect(screen.queryByText('Confirm Refund')).toBeNull();
  rerender(<ReturnOperationsCard {...props} request={pending} orders={[order]} />);
  const amount = screen.getByRole('spinbutton');
  change(amount, '31');
  expect(b('Confirm Refund')).toBeDisabled();
  change(amount, '12');
  byHint('Refund reference', 'Transfer #45');
  click('Confirm Refund');
  await runCheck('record_refund', {
    p_return_request_id: 'request',
    p_order_id: 'order',
    p_method: 'return_refund',
    p_amount: 12,
    p_reference: 'Transfer #45',
  });
});
it('deduplicates secure proof URLs and locks the form on customer approval', async () => {
  const { rerender } = render(<DesignProofCard {...props} design={design} />);
  expect(b('Publish Proof')).toBeDisabled();
  byHint(
    /One secure proof/,
    'https://example.invalid/a.pdf\nhttp://example.invalid/b.pdf\nhttps://example.invalid/a.pdf',
  );
  byHint('Proof note for the customer', 'Second version');
  click('Publish Proof');
  await runCheck('publish_design_proof', {
    p_design_id: 'design',
    p_proof_data: expect.objectContaining({ urls: ['https://example.invalid/a.pdf'] }),
    p_note: 'Second version',
  });
  rerender(<DesignProofCard {...props} design={{ ...design, status: 'approved' }} />);
  expect(b('Approved & locked')).toBeDisabled();
  expect(b('Upload & Scan')).toBeDisabled();
  expect(screen.getByPlaceholderText(/One secure proof/)).toBeDisabled();
});
it('reports the final price in the selected currency and sends the exact special-request terms', async () => {
  render(<SpecialRequestOperationsCard {...props} request={request} />);
  fill([
    ['Status', 'quoted'],
    ['Currency', 'LYD'],
    ['Product cost', '80'],
    ['Shipping', '10'],
    ['Tax', '5'],
    ['Discount', '7'],
    ['Arrival days', '12'],
    ['Quote expires', '2031-05-12T15:30'],
    ['Secure payment URL', 'https://example.invalid/offer'],
    ['Operations note', 'For pickup'],
  ]);
  expect(screen.getByText(/88.00 LYD/)).toBeVisible();
  click('Save request');
  await runCheck('update_special_request', {
    p_request_id: 'request',
    p_status: 'quoted',
    p_currency: 'LYD',
    p_product_cost: 80,
    p_shipping_cost: 10,
    p_tax_total: 5,
    p_discount_total: 7,
    p_estimated_arrival_days: 12,
    p_staff_notes: 'For pickup',
    p_payment_url: 'https://example.invalid/offer',
    p_quote_expires_at: new Date('2031-05-12T15:30').toISOString(),
  });
});
it('distinguishes free international delivery from a missing shipping quote', async () => {
  render(
    inTable(
      <ShippingQuoteRow
        {...props}
        order={{ ...order, shipping_summary: { countryCode: 'TN' }, items_snapshot: [variant] }}
      />,
    ),
  );
  expect(screen.getByText('TN')).toBeVisible();
  expect(b('Add & Notify')).toBeDisabled();
  fill([['Shipping price in USD', '0']]);
  byHint('Optional note', 'Included in promotion');
  click('Add & Notify');
  await runCheck('set_shipping_quote', {
    p_order_id: 'order',
    p_shipping_total: 0,
    p_note: 'Included in promotion',
  });
});
it('saves bilingual product metadata separately from variant inventory', async () => {
  render(<ProductContentCard {...props} row={variant} />);
  fireEvent.click(screen.getByText('Edit'));
  fill([
    ['English name', '  Home kit '],
    ['Arabic name (optional)', 'قميص'],
    ['Brand', 'Club'],
    ['Product type', 'kit'],
    ['Category', 'clothing'],
    ['Subcategory', 'jerseys'],
    ['English description', 'Home jersey'],
    ['Arabic description', 'قميص الفريق'],
    ['Local product image path', '/images/products/shirt.webp'],
  ]);
  for (const label of ['Featured', 'New Arrival', 'Best Seller', 'Coming Soon', 'Quote Only'])
    fireEvent.click(screen.getByLabelText(label));
  click('Save Product');
  await runCheck('update_catalog_product', {
    p_product_id: 'shirt',
    p_name_en: 'Home kit',
    p_name_ar: 'قميص',
    p_description_ar: 'قميص الفريق',
    p_image_url: '/images/products/shirt.webp',
    p_featured: true,
    p_quote_only: true,
    p_new_arrival: true,
    p_coming_soon: true,
    p_best_seller: true,
  });
});
it('saves retail, wholesale and zero inventory against the variant ID', async () => {
  render(inTable(<CatalogRow {...props} row={variant} />));
  const [retail, wholesale, qty] = screen.getAllByRole('spinbutton');
  change(retail, '60');
  change(wholesale, '46.20');
  change(qty, '0');
  fireEvent.click(screen.getByLabelText('Active'));
  fireEvent.click(screen.getByLabelText('Ready to ship'));
  click('Save');
  await runCheck('update_catalog_variant', {
    p_variant_id: 'shirt-S',
    p_unit_price: 60,
    p_wholesale_price: 46.2,
    p_inventory_quantity: 0,
    p_active: false,
    p_ready_to_ship: true,
  });
});

const controls = (extra = {}) =>
  render(<OperationsControlCenter {...props} state={{ ...state, ...extra }} />);
const formFor = (label) => within(screen.getByText(label).closest('form'));
const saveCheck = (table, row) =>
  waitFor(() => expect(api.write).toHaveBeenCalledWith(table, expect.objectContaining(row)));
it('offers one retry per failed notification and resolves only outstanding alerts', async () => {
  controls({
    notifications: [...state.notifications, { id: 'done', delivery_status: 'sent' }],
    securityEvents: [...state.securityEvents, { id: 'done', resolved_at: '2025-01-01' }],
  });
  click('Retry safely');
  click('Mark resolved');
  await runCheck('retry_commerce_notification', { p_notification_id: 13 });
  await runCheck('resolve_security_event', { p_event_id: 'audit1', p_resolved: true });
  expect(api.rpc).toHaveBeenCalledTimes(2);
});
it('enforces quarantine before changing visibility and queues failed scans', async () => {
  controls({
    mediaAssets: [
      { id: 'one', original_name: 'first.png', scan_status: 'failed' },
      { id: 'two', original_name: 'second.png', scan_status: 'clean' },
    ],
  });
  const first = within(screen.getByText('first.png').closest('article'));
  expect(first.getByRole('combobox')).toBeDisabled();
  fireEvent.click(first.getByText('Retry scan'));
  await runCheck('update_media_asset', { p_asset_id: 'one', p_retry_scan: true });
  const second = within(screen.getByText('second.png').closest('article'));
  fill(
    [
      ['English alt text', 'Jersey'],
      ['Arabic alt text', 'قميص'],
    ],
    second,
  );
  change(second.getByRole('spinbutton'), '4');
  change(second.getByRole('combobox'), 'public');
  fireEvent.click(second.getByText('Save'));
  await runCheck('update_media_asset', {
    p_asset_id: 'two',
    p_alt_text_en: 'Jersey',
    p_alt_text_ar: 'قميص',
    p_sort_order: 4,
    p_visibility: 'public',
    p_retry_scan: false,
  });
});
it('switches the CMS editor to the saved key without mixing the prior page draft', async () => {
  controls({ siteContent: [{ content_key: 'policies', content_value: { returns: 'old' } }] });
  const section = within(screen.getByText('Content publishing control').closest('section'));
  change(section.getByRole('textbox'), '{"test":"unsaved"}');
  change(section.getByRole('combobox'), 'policies');
  expect(JSON.parse(section.getByRole('textbox').value)).toEqual({ returns: 'old' });
  change(section.getByRole('textbox'), '{"returns":"review"}');
  fireEvent.click(section.getByText('Validate & save'));
  await runCheck('update_site_content', {
    p_content_key: 'policies',
    p_content_value: { returns: 'review' },
    p_public_read: true,
  });
});
it('creates normalized drafts without inventing stock and archives only a selected catalog product', async () => {
  controls();
  const draft = formFor('Create draft');
  for (const [label, value] of Object.entries({
    'product-id': 'Home Kit',
    'product-slug': 'Home Kit',
    'Product name EN': 'Home',
    'اسم المنتج': 'قميص',
    Brand: 'Club',
    Category: 'clothing',
    Subcategory: 'shirts',
    'Product type': 'shirt',
    SKU: 'h-s',
    Color: 'navy',
    Size: 'S',
    'Description EN': 'Kit',
    الوصف: 'القميص',
  }))
    change(draft.getByPlaceholderText(label), value);
  fireEvent.click(draft.getByText('Create draft'));
  await runCheck('create_catalog_product_draft', {
    p_product_id: 'home-kit',
    p_slug: 'home-kit',
    p_sku: 'H-S',
    p_size: 'S',
    p_color: 'navy',
    p_name_ar: 'قميص',
    p_description_en: 'Kit',
  });
  expect(api.rpc.mock.calls[0][1]).not.toHaveProperty('p_inventory_quantity');
  const newVariant = formFor('Add variant');
  change(newVariant.getByRole('combobox'), 'shirt');
  for (const [label, value] of [
    ['SKU', 'h-xl'],
    ['Size', 'XL'],
    ['Color', 'white'],
  ])
    change(newVariant.getByPlaceholderText(label), value);
  fireEvent.click(newVariant.getByText('Add variant'));
  await runCheck('add_catalog_variant_draft', {
    p_product_id: 'shirt',
    p_sku: 'H-XL',
    p_size: 'XL',
    p_color: 'white',
  });
  fireEvent.click(screen.getByText('Archive catalog products'));
  fireEvent.click(
    Btn(screen.getByText('jumper', { selector: 'strong' }).closest('article'), 'Archive'),
  );
  await runCheck('archive_catalog_product', { p_product_id: 'jumper' });
});
it('persists an explicit collection status, numeric coupon limit and tax region', async () => {
  controls();
  byHint('collection-slug', 'Team');
  byHint('Name EN', 'Team');
  byHint('الاسم', 'الفريق');
  change(formFor('Save collection').getByRole('combobox'), 'active');
  fireEvent.click(screen.getByText('Save collection'));
  await saveCheck('catalog_collections', {
    status: 'active',
    slug: 'team',
    name_en: 'Team',
    name_ar: 'الفريق',
  });
  const coupon = formFor('Save coupon');
  byHint('CODE', 'save');
  change(coupon.getByRole('combobox'), 'fixed');
  const [discount, min] = coupon.getAllByRole('spinbutton');
  change(discount, '8');
  change(min, '30');
  fireEvent.click(coupon.getByText('Save coupon'));
  await saveCheck('coupons', {
    code: 'SAVE',
    discount_type: 'fixed',
    discount_value: 8,
    minimum_subtotal: 30,
  });
  const tax = formFor('Save tax rule');
  byHint('US', 'ly');
  byHint('Region (optional)', 'Tripoli');
  change(tax.getByRole('spinbutton'), '0.05');
  fireEvent.click(tax.getByText('Save tax rule'));
  await saveCheck('tax_rules', { country_code: 'LY', region: 'Tripoli', rate: 0.05 });
});
it('creates and updates separate shipments with distinct references', async () => {
  controls();
  const create = formFor('Create shipment');
  const [sale, carrier, status] = create.getAllByRole('combobox');
  change(sale, 'order');
  change(carrier, 'carrier');
  change(status, 'label_created');
  byHint('Tracking number', 'TR-9');
  fireEvent.click(create.getByText('Create shipment'));
  await runCheck('upsert_shipment', {
    p_order_id: 'order',
    p_carrier_id: 'carrier',
    p_tracking_number: 'TR-9',
    p_status: 'label_created',
  });
  const row = within(screen.getByText('Update').closest('article'));
  const [oldCarrier, oldStatus] = row.getAllByRole('combobox');
  change(oldCarrier, 'carrier');
  change(oldStatus, 'in_transit');
  change(row.getByRole('textbox'), 'TR-7');
  fireEvent.click(row.getByText('Update'));
  await runCheck('upsert_shipment', {
    p_shipment_id: 'parcel',
    p_status: 'in_transit',
    p_tracking_number: 'TR-7',
  });
});
it('keeps order and quote invoice links mutually exclusive and converts financial fields', async () => {
  controls();
  const invoice = formFor('Save invoice');
  byHint('INV-2026-0001', 'INV-Q');
  byHint('customer@example.com', 'qa@example.invalid');
  const [sale, offer, status] = invoice.getAllByRole('combobox');
  change(sale, 'order');
  change(offer, 'quote');
  expect(sale).toHaveValue('');
  change(status, 'issued');
  fill(
    [
      ['subtotal', '80.50'],
      ['shipping total', '5'],
      ['tax total', '2'],
      ['discount total', '7'],
    ],
    invoice,
  );
  fireEvent.click(invoice.getByText('Save invoice'));
  await saveCheck('invoices', {
    order_id: null,
    quote_id: 'quote',
    invoice_number: 'INV-Q',
    status: 'issued',
    subtotal: 80.5,
    shipping_total: 5,
    tax_total: 2,
    discount_total: 7,
  });
  change(sale, 'order');
  expect(offer).toHaveValue('');
  const po = formFor('Save PO');
  byHint('PO-2026-0001', 'PO-S');
  const [supplier, poStatus] = po.getAllByRole('combobox');
  change(supplier, 'factory');
  change(poStatus, 'sent');
  fill([['subtotal', '25']], po);
  fireEvent.click(po.getByText('Save PO'));
  await saveCheck('purchase_orders', {
    supplier_id: 'factory',
    po_number: 'PO-S',
    status: 'sent',
    subtotal: 25,
  });
  fireEvent.click(screen.getByText('Recent invoices & purchase orders'));
  fireEvent.click(Btn(screen.getByText(/I-1 ·/).closest('article'), 'Delete'));
  await waitFor(() => expect(api.drop).toHaveBeenCalledWith('invoices', 'id', 'bill'));
});
