import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import OperationsPage from '../../src/pages/OperationsPage';
import { invalidateOperationsCache } from '../../src/services/operations';
import MediaLibrary from '../../src/components/operations/control/MediaLibrary';
import { DesignProofCard } from '../../src/components/operations/DesignProofCard';
import ProductMasterFields from '../../src/components/operations/control/ProductMasterFields';
import {
  normalizeProductMaster,
  normalizeVariantInventory,
  missingMasterFields,
} from '../../src/domain/productMaster';

const stub = vi.hoisted(() => ({
  auth: {},
  from: vi.fn(),
  rpc: vi.fn(),
  notify: vi.fn(),
  request: vi.fn(),
  query: vi.fn(),
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => stub.auth }));
vi.mock('../../src/services/supabase', () => ({
  getSupabase: async () => ({ from: stub.from, rpc: stub.rpc }),
}));
vi.mock('../../src/services/formspree', () => ({ sendFormspree: stub.notify }));
const staff = (id = 'staff-a', role = 'operations') => ({
  user: { id, app_metadata: { role } },
  loading: false,
});
const pick = (value) => (typeof value === 'string' ? value : value.en);
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const change = (el, value) => fireEvent.change(el, { target: { value } });
const choose = (el, files) => fireEvent.change(el, { target: { files } });

function Account() {
  const { pathname, search } = useLocation();
  return <p>{pathname + search}</p>;
}
const route = (section) => (
  <MemoryRouter initialEntries={['/operations/' + section]}>
    <LanguageProvider>
      <Routes>
        <Route path="/operations/*" element={<OperationsPage />} />
        <Route path="/account" element={<Account />} />
      </Routes>
    </LanguageProvider>
  </MemoryRouter>
);

beforeEach(() => {
  vi.stubEnv('VITE_SHABABUNA_OPERATIONS_ORIGIN', '');
  vi.stubGlobal('fetch', stub.request);
  stub.auth = staff();
  stub.request.mockRejectedValue(new Error('unexpected network request'));
  stub.rpc.mockResolvedValue({ data: { ok: true } });
  stub.query.mockResolvedValue({ data: [] });
  stub.from.mockImplementation((table) => ({
    select: (columns) => {
      const filter = { columns };
      return {
        order(field, options) {
          Object.assign(filter, { field, ...options });
          return this;
        },
        limit(limit) {
          return stub.query(table, { ...filter, limit });
        },
      };
    },
  }));
  invalidateOperationsCache();
});
afterEach(() => {
  invalidateOperationsCache();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Staff module routes', () => {
  it.each([
    ['orders', 'Orders', ['orders', 'special_requests']],
    ['payments', 'Payments', ['refund_events', 'payment_proofs', 'invoices']],
    [
      'b2b',
      'B2B & Teams',
      ['quote_requests', 'custom_designs', 'organization_contracts', 'organizations'],
    ],
    ['shipping', 'Shipping', ['shipping_country_rates', 'carriers', 'shipments', 'shipment_items']],
    [
      'catalog',
      'Catalog',
      ['product_catalog', 'catalog_brands', 'catalog_categories', 'catalog_collections'],
    ],
    [
      'inventory',
      'Inventory',
      ['warehouses', 'warehouse_inventory', 'stock_movement_ledger', 'inventory_import_batches'],
    ],
    ['media', 'Media', ['media_assets']],
    ['security', 'Security', ['security_events', 'operations_audit_log', 'commerce_notifications']],
    ['users', 'Users & Access', ['organizations', 'team_locker_stores', 'team_locker_products']],
    ['settings', 'Settings', ['site_content', 'coupons', 'tax_rules']],
  ])('opens only the %s module and queries its bounded dataset', async (section, title, tables) => {
    stub.query.mockImplementation(async (table) => ({ data: [{ id: 'row-' + table }] }));
    render(route(section));
    expect(
      await screen.findByRole('heading', { level: 1, name: title }, { timeout: 5000 }),
    ).toBeVisible();
    expect(await screen.findByText('row-' + tables[0])).toBeVisible();
    expect(stub.query.mock.calls.map(([table]) => table)).toEqual(tables);
    expect(
      stub.query.mock.calls.every(([, options]) => options.limit > 0 && options.limit <= 2000),
    ).toBe(true);
    expect(screen.getAllByRole('listitem')).toHaveLength(tables.length);
    expect(screen.getByTitle('Signed-in staff role')).toHaveTextContent('Operations');
    const nav = screen.getByRole('navigation', { name: 'Operations modules' });
    expect(nav.querySelector('a[aria-current=page]')).toHaveAttribute(
      'href',
      '/operations/' + section,
    );
    expect(document.head.querySelector('link[rel=canonical]').href).toMatch(
      new RegExp('/operations/' + section + '$'),
    );
    expect(document.head.querySelector('meta[name=robots]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
    expect(stub.request).not.toHaveBeenCalled();
  });

  it('keeps the workspace hidden while loading and redirects signed-out visitors before requesting records', async () => {
    stub.auth = { user: null, loading: true };
    const view = render(route('orders'));
    expect(view.container).toBeEmptyDOMElement();
    stub.auth = { user: null, loading: false };
    view.rerender(route('orders'));
    expect(await screen.findByText('/account?returnTo=/operations/dashboard')).toBeVisible();
    expect(stub.query).not.toHaveBeenCalled();
  });

  it('rejects a staff flag in editable customer metadata', async () => {
    stub.auth = {
      user: { id: 'customer', user_metadata: { role: 'super_admin' } },
      loading: false,
    };
    render(route('security'));
    expect(await screen.findByText('/account')).toBeVisible();
    expect(stub.query).not.toHaveBeenCalled();
  });

  it('links to the configured HTTPS staff workspace in Arabic without fetching local records', () => {
    vi.stubEnv('VITE_SHABABUNA_OPERATIONS_ORIGIN', ' https://staff.example.invalid/ ');
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    render(route('payments'));
    const link = screen.getByRole('link', { name: 'فتح مساحة الموظفين' });
    expect(link).toHaveAttribute('href', 'https://staff.example.invalid/ar/app/shababuna');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(stub.query).not.toHaveBeenCalled();
  });

  it('discards a pending request after navigation and hides server details on failure', async () => {
    const pending = Promise.withResolvers();
    stub.query.mockImplementation(async (table) =>
      table === 'orders' ? pending.promise : { data: [{ id: 'next-' + table }] },
    );
    render(route('orders'));
    expect(await screen.findByText('Loading module…')).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'Shipping' }));
    expect(await screen.findByText('next-shipments')).toBeVisible();
    await act(async () => {
      pending.resolve({ data: [{ order_number: 'old-order' }] });
    });
    expect(screen.queryByText('old-order')).not.toBeInTheDocument();
    stub.query.mockResolvedValue({ error: { message: 'private service detail' } });
    fireEvent.click(screen.getByRole('link', { name: 'Media' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This operations module could not be loaded.',
    );
    expect(document.body).not.toHaveTextContent(/private service detail|next-shipments/);
  });

  it('handles an untrusted workspace URL and denied database read with localized copy', async () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    vi.stubEnv('VITE_SHABABUNA_OPERATIONS_ORIGIN', 'http://staff.example.invalid/');
    stub.query.mockRejectedValue(new Error('private service detail'));
    render(route('media'));
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذر تحميل هذا القسم التشغيلي.');
    expect(document.body).not.toHaveTextContent('private service detail');
    expect(screen.queryByText('فتح مساحة الموظفين')).not.toBeInTheDocument();
  });

  it('uses stable row names and translated states, hiding rows beyond the first page', async () => {
    const rows = [
      { id: 'a', order_number: 'O-1', order_status: 'received' },
      { id: 'b', quote_number: 'Q-2', status: 'approved' },
      { id: 'c', sku: 'SKU-3', payment_status: 'under_review' },
      { name: 'File name', scan_status: 'in_quarantine' },
      { variant_id: 'd', code: 'TEAM', active: true },
      { id: 'Inactive-item', active: false },
      null,
      ...Array.from({ length: 100 }, (_, i) => ({ id: 'item-' + i })),
    ];
    stub.query.mockResolvedValue({ data: rows });
    render(route('media'));
    expect(await screen.findByText('107 records')).toBeVisible();
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(100);
    for (const [i, label] of [
      'O-1 · Received',
      'Q-2 · Approved',
      'SKU-3 · Under review',
      'File name · In Quarantine',
      'TEAM · Active',
      'Inactive-item · Inactive',
      '—',
    ].entries()) {
      expect(items[i]).toHaveTextContent(label);
    }
    expect(screen.queryByText('item-93')).not.toBeInTheDocument();
  });
});

function operation() {
  const succeeded = vi.fn();
  const failed = vi.fn();
  const run = vi.fn(async (key, action, message) => {
    try {
      const data = await action();
      succeeded(key, data, message);
    } catch (error) {
      failed(key, error.message);
    }
  });
  return { run, succeeded, failed };
}

describe('Staff uploads and review', () => {
  const file = (name = 'proof.pdf', type = 'application/pdf') =>
    new File(['sample'], name, { type });
  const props = { accessToken: 'fixture-session', pick };

  it('posts only the chosen files, entity and role to private quarantine', async () => {
    const op = operation();
    stub.request.mockResolvedValue(
      Response.json({ ok: true, assets: [{ id: 'new', scan_status: 'quarantined' }] }),
    );
    const { container } = render(<MediaLibrary {...props} state={null} run={op.run} />);
    change(screen.getByPlaceholderText('entity_type'), 'design');
    change(screen.getByPlaceholderText('entity_id'), 'shirt');
    change(screen.getByRole('combobox'), 'tech_pack');
    const picker = container.querySelector('input[type=file]');
    expect(picker).toHaveAttribute('multiple');
    choose(picker, [file(), file('roster.csv', 'text/csv')]);
    fireEvent.submit(picker.form);
    await waitFor(() =>
      expect(op.succeeded).toHaveBeenCalledExactlyOnceWith(
        'media-upload',
        [{ id: 'new', scan_status: 'quarantined' }],
        'Media uploaded to quarantine.',
      ),
    );
    const [url, options] = stub.request.mock.calls[0];
    expect(url).toBe('/api/admin-media-upload');
    expect(options).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      headers: { Authorization: 'Bearer fixture-session' },
    });
    expect(JSON.parse(options.body)).toEqual({
      entityType: 'design',
      entityId: 'shirt',
      assetRole: 'tech_pack',
      files: [
        { name: 'proof.pdf', mime: 'application/pdf', role: 'tech_pack', base64: 'c2FtcGxl' },
        { name: 'roster.csv', mime: 'text/csv', role: 'tech_pack', base64: 'c2FtcGxl' },
      ],
    });
    expect(stub.rpc).not.toHaveBeenCalled();
    expect(stub.notify).not.toHaveBeenCalled();
  });

  it('blocks missing sessions, fileless submission and malformed or denied responses', async () => {
    const op = operation();
    const view = render(<MediaLibrary pick={pick} run={op.run} state={{ mediaAssets: null }} />);
    const picker = view.container.querySelector('input[type=file]');
    fireEvent.submit(picker.form);
    await waitFor(() =>
      expect(op.failed).toHaveBeenCalledWith('media-upload', 'staff_session_required'),
    );
    view.rerender(<MediaLibrary {...props} run={op.run} state={{}} />);
    fireEvent.submit(picker.form);
    await waitFor(() => expect(op.failed).toHaveBeenCalledWith('media-upload', 'file_required'));
    expect(stub.request).not.toHaveBeenCalled();
    choose(picker, [file()]);
    stub.request
      .mockResolvedValueOnce(new Response('maintenance', { status: 200 }))
      .mockResolvedValueOnce(Response.json({ ok: false, error: 'upload_denied' }, { status: 403 }));
    fireEvent.submit(picker.form);
    await waitFor(() =>
      expect(op.failed).toHaveBeenCalledWith('media-upload', 'media_upload_failed'),
    );
    fireEvent.submit(picker.form);
    await waitFor(() => expect(op.failed).toHaveBeenCalledWith('media-upload', 'upload_denied'));
    expect(op.succeeded).not.toHaveBeenCalled();
    view.rerender(<MediaLibrary {...props} run={op.run} state={{}} saving="media-upload" />);
    expect(screen.getByRole('button', { name: 'Upload securely' })).toBeDisabled();
  });

  it('disables publishing for every unclean asset and saves clean visibility and alt text independently', async () => {
    const op = operation();
    const mediaAssets = ['quarantined', 'scanning', 'pending', 'failed', 'clean'].map((status) => ({
      id: status,
      original_name: status + '.webp',
      visibility: 'private',
      scan_status: status,
    }));
    const view = render(<MediaLibrary {...props} run={op.run} state={{ mediaAssets }} />);
    const rows = screen.getAllByRole('article');
    expect(rows).toHaveLength(5);
    for (const row of rows.slice(0, 4)) expect(within(row).getByRole('combobox')).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Retry scan' })).toHaveLength(1);
    const clean = within(rows.at(-1));
    change(clean.getByRole('combobox'), 'public');
    change(clean.getByLabelText('English alt text'), 'Jersey');
    change(clean.getByLabelText('Arabic alt text'), 'قميص');
    change(clean.getByRole('spinbutton'), '7');
    fireEvent.click(clean.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(stub.rpc).toHaveBeenCalledWith('staff_update_media_asset', {
        p_asset_id: 'clean',
        p_alt_text_en: 'Jersey',
        p_alt_text_ar: 'قميص',
        p_sort_order: 7,
        p_visibility: 'public',
        p_retry_scan: false,
      }),
    );
    expect(within(rows[0]).getByLabelText('English alt text')).toHaveValue('');
    click('Retry scan');
    await waitFor(() =>
      expect(stub.rpc).toHaveBeenLastCalledWith(
        'staff_update_media_asset',
        expect.objectContaining({
          p_asset_id: 'failed',
          p_retry_scan: true,
          p_visibility: null,
        }),
      ),
    );
    view.rerender(
      <MediaLibrary {...props} run={op.run} state={{ mediaAssets }} saving="media-clean" />,
    );
    expect(clean.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Retry scan' })).toBeDisabled();
    expect(stub.request).not.toHaveBeenCalled();
  });

  it('limits displayed assets and refuses a non-integral sort order or missing asset identity', async () => {
    const op = operation();
    const mediaAssets = [
      { scan_status: 'clean' },
      ...Array.from({ length: 51 }, (_, i) => ({
        id: String(i),
        original_name: 'illustration-' + i,
      })),
    ];
    render(<MediaLibrary {...props} run={op.run} state={{ mediaAssets }} />);
    const rows = screen.getAllByRole('article');
    expect(rows).toHaveLength(50);
    expect(screen.queryByText('illustration-49')).not.toBeInTheDocument();
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(op.failed).toHaveBeenCalledWith('media-', 'invalid_media_asset'));
    const second = within(rows[1]);
    change(second.getByRole('spinbutton'), '1.25');
    fireEvent.click(second.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(op.failed).toHaveBeenCalledWith('media-0', 'invalid_media_sort_order'),
    );
    expect(stub.rpc).not.toHaveBeenCalled();
    change(second.getByRole('spinbutton'), '');
    expect(second.getByRole('spinbutton')).toHaveValue(0);
  });

  it('uploads draft proof files privately and locks editing after approval', async () => {
    const op = operation();
    const design = {
      id: 'team',
      name: 'Academy jersey',
      status: 'draft',
      proof_data: { urls: ['https://preview.example.invalid/proof'] },
    };
    stub.request.mockResolvedValue(Response.json({ ok: true, assets: [{ id: 'private-proof' }] }));
    const view = render(<DesignProofCard {...props} design={design} run={op.run} />);
    const upload = screen.getByRole('button', { name: 'Upload & Scan' });
    expect(upload).toBeDisabled();
    const picker = screen.getByLabelText(/Upload proof files/);
    choose(picker, [file()]);
    expect(upload).toBeEnabled();
    fireEvent.click(upload);
    await waitFor(() =>
      expect(op.succeeded).toHaveBeenCalledWith(
        'proof-team-upload',
        [{ id: 'private-proof' }],
        expect.stringContaining('private quarantine'),
      ),
    );
    expect(JSON.parse(stub.request.mock.calls[0][1].body)).toMatchObject({
      entityType: 'design',
      entityId: 'team',
      assetRole: 'proof',
    });
    expect(stub.notify).not.toHaveBeenCalled();
    expect(stub.rpc).not.toHaveBeenCalled();
    choose(picker, []);
    expect(upload).toBeDisabled();
    view.rerender(
      <DesignProofCard {...props} design={{ ...design, status: 'approved' }} run={op.run} />,
    );
    expect(picker).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Approved & locked' })).toBeDisabled();
    expect(screen.getByDisplayValue('https://preview.example.invalid/proof')).toBeDisabled();
  });
});

describe('Commercial data verification', () => {
  it('keeps missing fields visibly pending and only passes edited values back to staff', () => {
    const onChange = vi.fn();
    const view = render(<ProductMasterFields onChange={onChange} />);
    expect(screen.getByText(/11 commercial field/)).toBeVisible();
    expect(screen.getByRole('spinbutton', { name: 'Cost' })).toHaveValue(null);
    change(screen.getByLabelText('Supplier SKU'), 'SKU-1');
    expect(onChange).toHaveBeenLastCalledWith({ supplierSKU: 'SKU-1' });
    change(screen.getByLabelText('Cost'), '9.99');
    expect(onChange).toHaveBeenLastCalledWith({ cost: 9.99 });
    const product = { supplierSKU: 'SKU-1', cost: 9.99 };
    view.rerender(<ProductMasterFields product={product} onChange={onChange} />);
    expect(screen.getByLabelText('Supplier SKU')).toHaveValue('SKU-1');
    expect(screen.getByLabelText('Cost')).toHaveValue(9.99);
    expect(screen.getByText(/9 commercial field/)).toBeVisible();
    change(screen.getByLabelText('Cost'), '');
    expect(onChange).toHaveBeenLastCalledWith({ ...product, cost: null });
    change(screen.getByLabelText('Supplier SKU'), '');
    expect(onChange).toHaveBeenLastCalledWith({ ...product, supplierSKU: null });
  });

  it('normalizes supplied commercial data and migration aliases without manufacturing missing values', () => {
    const dimensions = { length: 15, width: 8, height: 2 };
    const input = {
      supplierSku: ' 12 ',
      cost: '9.99',
      barcode: '0012',
      inventoryLocation: 'B2',
      leadTimeDays: '3',
      weightKg: 0.15,
      dimensions,
      hsCode: '001001',
      manufacturingCountry: 'LY',
      variantOrigin: 'imported',
    };
    const master = normalizeProductMaster(input);
    expect(master).toEqual({
      supplierSKU: '12',
      cost: 9.99,
      barcode: '0012',
      warehouse: 'B2',
      inventoryLocation: 'B2',
      leadTime: '3',
      weight: 0.15,
      dimensions,
      HSCode: '001001',
      countryOfOrigin: 'LY',
      variantOrigin: 'imported',
    });
    expect(missingMasterFields(master)).toEqual([]);
    expect(
      normalizeProductMaster({
        ...master,
        weight: 0.2,
        warehouse: 'East',
        leadTime: 'tomorrow',
        HSCode: '111',
        countryOfOrigin: 'TN',
      }),
    ).toMatchObject({
      weight: 0.2,
      warehouse: 'East',
      leadTime: 'tomorrow',
      HSCode: '111',
      countryOfOrigin: 'TN',
    });
    const pending = normalizeProductMaster({
      supplierSKU: '  ',
      cost: 'pending',
      dimensions: 'undocumented',
    });
    expect(missingMasterFields(pending)).toContain('cost');
    expect(missingMasterFields({ barcode: null, warehouse: 'unknown', cost: 0 })).toEqual([
      'barcode',
      'warehouse',
    ]);
  });

  it('retains verified inventory values and honors explicit not-ready variants', () => {
    const product = {
      inventoryTracking: true,
      inventoryVerified: true,
      stock: 9,
      readyToShip: true,
      inventoryLocation: 'East',
      warehouse: 'Primary',
      lastVerifiedAt: '2026-01-01',
    };
    expect(normalizeVariantInventory(product)).toMatchObject({
      quantity: 9,
      readyToShip: true,
      warehouse: 'Primary',
      inventoryLocation: 'East',
      lastVerifiedAt: '2026-01-01',
    });
    expect(
      normalizeVariantInventory(product, {
        stock: '3',
        inventoryLocation: 'B2',
        warehouse: 'West',
        lastVerifiedAt: '2026-02-01',
      }),
    ).toMatchObject({
      quantity: 3,
      lastVerifiedAt: '2026-01-01',
      warehouse: 'West',
      inventoryLocation: 'B2',
      readyToShip: true,
    });
    expect(normalizeVariantInventory(product, { stock: 0 }).quantity).toBe(0);
    expect(normalizeVariantInventory(product, { readyToShip: false }).readyToShip).toBe(false);
    expect(normalizeVariantInventory({ ...product, inventoryVerified: false }).quantity).toBeNull();
    expect(normalizeVariantInventory({ ...product, inventoryTracking: false }).readyToShip).toBe(
      false,
    );
    expect(normalizeVariantInventory({ ...product, stock: 'unknown' })).toMatchObject({
      quantity: null,
    });
    expect(normalizeVariantInventory(null, null)).toMatchObject({
      quantity: null,
      readyToShip: false,
      lastVerifiedAt: null,
    });
  });
});
it('protects cached staff records after logout and remount under a different role', async () => {
  stub.auth = staff('first', 'super_admin');
  stub.query.mockResolvedValue({ data: [{ id: 'visible-to-first-staff-only' }] });
  const first = render(route('media'));
  await screen.findByText('visible-to-first-staff-only');
  stub.auth = { loading: false, user: null };
  first.rerender(route('media'));
  await screen.findByText('/account?returnTo=/operations/dashboard');
  first.unmount();
  stub.auth = staff('second', 'sales');
  stub.query.mockResolvedValue({ error: new Error('second staff denied access') });
  render(route('media'));
  await screen.findByRole('heading', { name: 'Media', level: 1 });
  expect(screen.queryByText('visible-to-first-staff-only')).not.toBeInTheDocument();
  expect(await screen.findByRole('alert')).toBeVisible();
});
it('keeps a missing cost pending when the operator clears the input', () => {
  const onChange = vi.fn();
  const view = render(<ProductMasterFields product={{ cost: 15 }} onChange={onChange} />);
  change(screen.getByRole('spinbutton', { name: 'Cost' }), '');
  expect(onChange).toHaveBeenCalledWith({ cost: null });
  view.rerender(<ProductMasterFields product={onChange.mock.calls[0][0]} onChange={onChange} />);
  expect(screen.getByRole('spinbutton', { name: 'Cost' })).toHaveValue(null);
});

it('rechecks permissions on mounted staff and role changes, even when a prior read finishes later', async () => {
  const old = Promise.withResolvers();
  stub.query
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ data: [{ id: 'new-staff-record' }] })
    .mockResolvedValueOnce({ error: new Error('role no longer allowed') });
  const current = render(route('media'));
  await waitFor(() => expect(stub.query).toHaveBeenCalledTimes(1));
  stub.auth = staff('staff-b');
  current.rerender(route('media'));
  expect(await screen.findByText('new-staff-record')).toBeVisible();
  await act(async () => {
    old.resolve({ data: [{ id: 'stale-first-staff' }] });
  });
  expect(screen.queryByText('stale-first-staff')).not.toBeInTheDocument();
  expect(screen.getByText('new-staff-record')).toBeVisible();
  stub.auth = staff('staff-b', 'sales');
  current.rerender(route('media'));
  expect(screen.queryByText('new-staff-record')).not.toBeInTheDocument();
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(stub.query).toHaveBeenCalledTimes(3);
});

it('reuses the current authorized session when revisiting but not after a new login with the same ID', async () => {
  stub.query
    .mockResolvedValueOnce({ data: [{ id: 'only-first-session' }] })
    .mockResolvedValueOnce({ data: [{ id: 'after-signin' }] });
  const first = render(route('media'));
  await screen.findByText('only-first-session');
  first.unmount();
  const warm = render(route('media'));
  await screen.findByText('only-first-session');
  expect(stub.query).toHaveBeenCalledTimes(1);
  warm.unmount();
  stub.auth = staff();
  render(route('media'));
  expect(await screen.findByText('after-signin')).toBeVisible();
  expect(screen.queryByText('only-first-session')).not.toBeInTheDocument();
  expect(stub.query).toHaveBeenCalledTimes(2);
});

it('distinguishes unverified costs from explicit zero in a commercial import', () => {
  for (const cost of [null, undefined, '', '  ', false, [], {}, 'non-numeric']) {
    expect(normalizeProductMaster({ cost }).cost).toBe('pending_verification');
  }
  expect(normalizeProductMaster({ cost: 0 }).cost).toBe(0);
  expect(normalizeProductMaster({ cost: '0' }).cost).toBe(0);
});
