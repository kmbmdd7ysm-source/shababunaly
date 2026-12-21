import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../src/context/LanguageContext';
import OperationsPage from '../../src/pages/OperationsPage';
import Dashboard from '../../src/pages/OperationsDashboardPage';
import OrdersSection from '../../src/components/operations/sections/OrdersSection';
import Performance from '../../src/components/operations/BusinessIntelligencePanel';
import { invalidateOperationsCache } from '../../src/services/operations';
import CatalogDraftManager from '../../src/components/operations/control/CatalogDraftManager';
import MerchandisingManager from '../../src/components/operations/control/MerchandisingManager';
import ProcurementAndBilling from '../../src/components/operations/control/ProcurementAndBilling';
import FulfillmentManager from '../../src/components/operations/control/FulfillmentManager';
import NotificationAndSecurity from '../../src/components/operations/control/NotificationAndSecurity';
import ContentCms from '../../src/components/operations/control/ContentCms';
import { FinancialInputs } from '../../src/components/operations/control/shared';
import {
  EnterpriseOperationsPanel,
  InventoryCsvManager,
} from '../../src/components/operations/OperationsEnterpriseModules';
import {
  StaffAccessManager,
  SpecialRequestOperationsCard,
  ReturnOperationsCard,
  OrderOperationsCard,
  QuoteCard,
  DesignProofCard,
  ShippingQuoteRow,
  CatalogRow,
  ProductContentCard,
} from '../../src/components/operations/OperationsCommerceModules';
import {
  MasterDataManager,
  ShippingRatesManager,
  StockMovementManager,
} from '../../src/components/operations/OperationsMasterData';

const ports = vi.hoisted(() => ({
  auth: {},
  client: vi.fn(),
  rpc: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  remove: vi.fn(),
  fetch: vi.fn(),
  refresh: vi.fn(),
  notify: vi.fn(),
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => ports.auth }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ refresh: ports.refresh }),
}));
vi.mock('../../src/services/supabase', () => ({ getSupabase: ports.client }));
vi.mock('../../src/services/formspree', () => ({ sendFormspree: ports.notify }));

const pick = (value) => (typeof value === 'string' ? value : value.en);
const completed = vi.fn();
const failed = vi.fn();
async function run(key, action) {
  try {
    completed(key, await action());
  } catch (error) {
    failed(key, error);
  }
}
const props = { pick, run };
const button = (name, scope = screen) => scope.getByRole('button', { name });
function press(name, scope = screen) {
  const control = button(name, scope);
  expect(control).toBeVisible();
  expect(control).toBeEnabled();
  fireEvent.click(control);
}
const change = (input, value) => fireEvent.change(input, { target: { value } });
const fill = (name, value, scope = screen) => change(scope.getByPlaceholderText(name), value);
const open = (summary) => fireEvent.click(screen.getByText(summary));
const staff = (id = 'staff-a') => ({
  user: { id, app_metadata: { role: 'super_admin' } },
  loading: false,
  session: { access_token: 'session-' + id },
});
const page = (component) => (
  <MemoryRouter initialEntries={['/operations/dashboard']}>
    <LanguageProvider>
      <Routes>
        <Route path="/operations/*" element={component} />
      </Routes>
    </LanguageProvider>
  </MemoryRouter>
);
function databaseTable(name) {
  return {
    select: () => ({
      order() {
        return this;
      },
      in() {
        return this;
      },
      not() {
        return this;
      },
      eq() {
        return this;
      },
      limit: () => ports.read(name),
      maybeSingle: () => ports.read(name),
      then(resolve, reject) {
        return Promise.resolve(ports.read(name)).then(resolve, reject);
      },
    }),
    upsert: (row) => ({ select: () => ({ single: () => ports.write(name, row) }) }),
    delete: () => ({ eq: (field, id) => ports.remove(name, field, id) }),
  };
}
function serve(tables) {
  ports.read.mockImplementation(async (name) => ({ data: tables[name] ?? [] }));
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VITE_SHABABUNA_OPERATIONS_ORIGIN', '');
  vi.stubGlobal('fetch', ports.fetch);
  ports.auth = staff();
  ports.client.mockResolvedValue({ from: databaseTable, rpc: ports.rpc });
  ports.read.mockResolvedValue({ data: [] });
  ports.fetch.mockRejectedValue(new Error('unexpected_request'));
  ports.write.mockResolvedValue({ data: { id: 'saved' } });
  ports.remove.mockResolvedValue({ error: null });
  ports.rpc.mockResolvedValue({ data: { ok: true } });
  ports.notify.mockResolvedValue({});
  invalidateOperationsCache();
});
afterEach(() => {
  invalidateOperationsCache();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Staff dashboard and session changes', () => {
  it('loads the dashboard route, selects the hero row and excludes unresolved events of unknown severity from the alert count', async () => {
    ports.auth = { user: staff().user, loading: false };
    const url = 'https://assets.example.invalid/home.mp4';
    serve({
      site_content: [
        { content_key: 'policies', content_value: {} },
        { content_key: 'home_hero', content_value: { desktopVideoUrl: url, enabled: false } },
      ],
      orders: [
        { id: 'pending', order_number: 'Order pending' },
        { id: 'done', order_status: 'delivered' },
      ],
      security_events: [
        { id: 'incomplete' },
        { id: 'review', severity: 'critical' },
        { id: 'fixed', severity: 'error', resolved_at: '2026-04-01' },
      ],
      operations_audit_log: [{ id: 'audit', entity_type: 'stocktake' }],
      custom_designs: [{ id: 'design', name: 'Field kit' }],
    });
    render(page(<OperationsPage />));
    expect(await screen.findByText('Commerce Operations')).toBeVisible();
    expect(await screen.findByLabelText('Desktop MP4 URL')).toHaveValue(url);
    expect(screen.getByLabelText('Enable hero video')).not.toBeChecked();
    expect(screen.getByText('Active orders').parentElement).toHaveTextContent('1');
    expect(screen.getByText('Security alerts').parentElement).toHaveTextContent('1');
    expect(screen.getByText('No users found.')).toBeVisible();
    open('Recent audit records');
    expect(screen.getByText(/stocktake/)).toBeVisible();
    expect(ports.fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
  });
  it('waits for authentication and masks an opaque dashboard error and directory rejection', async () => {
    ports.auth = { user: null, loading: true };
    const view = render(page(<Dashboard />));
    expect(view.container).toBeEmptyDOMElement();
    expect(ports.client).not.toHaveBeenCalled();
    ports.auth = staff();
    ports.fetch.mockRejectedValueOnce({ reason: 'private transport failure' });
    ports.read.mockResolvedValueOnce({ error: { message: 'private database failure' } });
    view.rerender(page(<Dashboard />));
    expect(await screen.findByText('Operations data could not be loaded.')).toBeVisible();
    expect(await screen.findByText('users_unavailable')).toBeVisible();
    expect(document.body).not.toHaveTextContent(/private (transport|database)/);
  });
  it.each(['success', 'failure'])(
    'ignores a late directory %s after the session changes',
    async (outcome) => {
      const pending = Promise.withResolvers();
      ports.fetch
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(
          Response.json({ users: [{ id: 'current', email: 'current@example.invalid' }] }),
        );
      const view = render(page(<Dashboard />));
      expect(await screen.findByText('Loading users…')).toBeVisible();
      ports.auth = staff('staff-b');
      view.rerender(page(<Dashboard />));
      await screen.findAllByText('current@example.invalid');
      await act(async () => {
        if (outcome === 'failure') pending.reject(new Error('stale directory'));
        else pending.resolve(Response.json([{ id: 'old', displayName: 'stale directory' }]));
      });
      expect(document.body).toHaveTextContent('current@example.invalid');
      expect(document.body).not.toHaveTextContent('stale directory');
      expect(ports.fetch).toHaveBeenLastCalledWith(
        '/api/admin-users',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({ Authorization: 'Bearer session-staff-b' }),
        }),
      );
    },
  );
  it('recovers the exchange rate button after a transport rejection without a reason', async () => {
    ports.auth = { user: staff().user };
    ports.rpc.mockRejectedValueOnce(null);
    render(page(<Dashboard />));
    await screen.findByText('Country shipping rates');
    change(screen.getByLabelText('USD → LYD'), '7.25');
    press('Save Rate');
    expect(await screen.findByText('Could not save:')).toBeVisible();
    expect(button('Save Rate')).toBeEnabled();
    expect(ports.rpc).toHaveBeenCalledWith('staff_set_exchange_rate', { p_rate: 7.25 });
    expect(ports.refresh).not.toHaveBeenCalled();
    expect(ports.notify).not.toHaveBeenCalled();
  });
  it('drops an in-flight module failure when the authenticated user disappears', async () => {
    const pending = Promise.withResolvers();
    ports.read.mockReturnValueOnce(pending.promise);
    const view = render(page(<OrdersSection />));
    await waitFor(() => expect(ports.read).toHaveBeenCalledWith('orders'));
    const count = ports.read.mock.calls.length;
    ports.auth = { user: null };
    view.rerender(page(<OrdersSection />));
    await act(async () => pending.reject(new Error('detached')));
    expect(screen.getByRole('status')).toHaveTextContent('Loading module');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(ports.read).toHaveBeenCalledTimes(count);
  });
  it('handles an incomplete directory and prevents saving without a session', async () => {
    const view = render(<StaffAccessManager {...props} state={{ rows: null }} />);
    expect(screen.getByText('No users found.')).toBeVisible();
    view.rerender(<StaffAccessManager {...props} state={{ rows: [{ id: 'agent' }] }} />);
    expect(screen.getByRole('combobox')).toHaveValue('customer');
    change(screen.getByRole('combobox'), 'sales');
    press('Save Role');
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith('staff-role-agent', new Error('staff_session_required')),
    );
    expect(ports.fetch).not.toHaveBeenCalled();
  });
  it('handles a role endpoint acknowledgement without a returned user object', async () => {
    ports.fetch.mockResolvedValueOnce(Response.json({ ok: true }));
    const onUpdated = vi.fn();
    render(
      <StaffAccessManager
        {...props}
        accessToken="local-staff"
        currentUserId="editor"
        state={{ rows: [{ id: 'agent', role: 'sales' }] }}
        onUpdated={onUpdated}
      />,
    );
    change(screen.getByRole('combobox'), 'operations');
    press('Save Role');
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith({}));
    expect(JSON.parse(ports.fetch.mock.calls[0][1].body)).toEqual({
      userId: 'agent',
      role: 'operations',
    });
  });
});

describe('Analytics availability', () => {
  it.each([null, { recognized_revenue_usd: 'unavailable', purchases: '3' }])(
    'uses safe numbers for missing or malformed metrics (%j)',
    async (data) => {
      ports.read.mockResolvedValueOnce({ data });
      render(<Performance pick={pick} />);
      const revenue = await screen.findByText('Recognized revenue');
      expect(revenue.closest('article')).toHaveTextContent('$0.00');
      expect(screen.getByText('Completed purchases').closest('article')).toHaveTextContent(
        data ? '3' : '0',
      );
      expect(document.body).not.toHaveTextContent('NaN');
    },
  );
  it.each(['offline', 'denied'])('reports unavailable metrics while %s', async (reason) => {
    if (reason === 'offline') ports.client.mockResolvedValueOnce(null);
    else ports.read.mockResolvedValueOnce({ error: { message: 'private detail' } });
    render(<Performance pick={pick} />);
    expect(await screen.findByText(/Connect the analytics migration/)).toBeVisible();
    expect(document.body).not.toHaveTextContent('private detail');
    expect(screen.queryByText('Recognized revenue')).toBeNull();
  });
  it('leaves the replacement view untouched after a pending analytics failure', async () => {
    const pending = Promise.withResolvers();
    ports.read.mockReturnValueOnce(pending.promise);
    const view = render(<Performance pick={pick} />);
    await waitFor(() => expect(ports.read).toHaveBeenCalledWith('business_intelligence_summary'));
    view.rerender(<p>Orders</p>);
    await act(async () => pending.reject(new Error('disconnected')));
    expect(view.container).toHaveTextContent(/^Orders$/);
  });
});

describe('Operational forms and review queues', () => {
  it('sends the selected category, normalized identifiers and SKU when creating a draft', async () => {
    render(<CatalogDraftManager {...props} state={null} />);
    const editor = within(button('Create draft').closest('form'));
    for (const [placeholder, value] of [
      ['product-id', 'Cup Bag'],
      ['product-slug', 'Cup Bag'],
      ['Product name EN', 'Cup Bag'],
      ['اسم المنتج', 'حقيبة'],
      ['Category', 'equipment'],
      ['SKU', 'bag-06'],
    ])
      fill(placeholder, value, editor);
    press('Create draft', editor);
    await waitFor(() =>
      expect(ports.rpc).toHaveBeenCalledWith(
        'staff_create_catalog_product_draft',
        expect.objectContaining({
          p_category: 'equipment',
          p_product_id: 'cup-bag',
          p_slug: 'cup-bag',
          p_sku: 'BAG-06',
        }),
      ),
    );
    expect(screen.getByRole('combobox').options).toHaveLength(1);
  });
  it('renders both tax scopes and collection labels, saves national tax and rejects deletion without an identifier', async () => {
    const view = render(<MerchandisingManager {...props} state={null} />);
    expect(screen.queryByRole('article')).toBeNull();
    view.rerender(
      <MerchandisingManager
        {...props}
        state={{
          collections: [
            { id: 'c1', name_en: 'Summer', name: 'Alternate' },
            { id: 'c2', name: 'Winter' },
            { id: 'c3' },
          ],
          coupons: [{ id: 'voucher', code: 'FROST' }, { created_at: '2026-02-03' }],
          taxRules: [
            { id: 'tn', country_code: 'TN' },
            { id: 'us', country_code: 'US', region: 'WA' },
          ],
        }}
      />,
    );
    open('Existing merchandising rules');
    expect(
      screen.getAllByRole('article').map((row) => row.querySelector('strong').textContent),
    ).toEqual(['Summer', 'Winter', '', 'FROST', '', 'TN', 'US · WA']);
    press('Delete', within(screen.getByText('2026-02-03').closest('article')));
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith(
        'delete-coupons-',
        new Error('invalid_operational_entity'),
      ),
    );
    expect(ports.remove).not.toHaveBeenCalled();
    fill('US', 'tn');
    change(within(button('Save tax rule').closest('form')).getByRole('spinbutton'), '0.15');
    press('Save tax rule');
    await waitFor(() =>
      expect(ports.write).toHaveBeenCalledWith('tax_rules', {
        active: true,
        country_code: 'TN',
        rate: 0.15,
        region: null,
      }),
    );
  });
  it('validates required procurement fields and stores a dated invoice against exactly one parent', async () => {
    const view = render(<ProcurementAndBilling {...props} state={null} />);
    expect(button('Save PO').closest('form')).toBeInvalid();
    view.rerender(
      <ProcurementAndBilling
        {...props}
        state={{
          suppliers: [{ name: null }],
          orders: [{ id: 'o1', order_number: 'ORD-134' }, { order_number: null }],
          quotes: [{ id: 'q1' }, { quote_number: null }],
          invoices: [{ id: 'i1', invoice_number: 'INV-1', status: 'draft', currency: 'USD' }],
        }}
      />,
    );
    fill('PO-2026-0001', 'PO-42');
    expect(button('Save PO').closest('form')).toBeInvalid();
    press('Save PO');
    expect(ports.write).not.toHaveBeenCalled();
    const invoice = within(button('Save invoice').closest('form'));
    fill('INV-2026-0001', 'INV-42', invoice);
    const [order, quote] = invoice.getAllByRole('combobox');
    expect(within(quote).getByRole('option', { name: 'q1' })).toHaveValue('q1');
    change(quote, 'q1');
    change(order, 'o1');
    expect(quote).toHaveValue('');
    change(invoice.getByLabelText('subtotal'), '27.50');
    change(
      button('Save invoice').closest('form').querySelector('input[type="date"]'),
      '2027-01-15',
    );
    press('Save invoice');
    await waitFor(() =>
      expect(ports.write).toHaveBeenCalledWith(
        'invoices',
        expect.objectContaining({
          invoice_number: 'INV-42',
          order_id: 'o1',
          quote_id: null,
          due_at: '2027-01-15T00:00:00.000Z',
          subtotal: 27.5,
        }),
      ),
    );
    open('Recent invoices & purchase orders');
    expect(screen.getByText('INV-1 · draft · 0.00 USD')).toBeVisible();
  });
  it('preserves the other financial fields when entering a missing subtotal', () => {
    const write = vi.fn();
    render(<FinancialInputs row={{ tax_total: 1.5 }} setRow={write} />);
    expect(screen.getByLabelText('subtotal')).toHaveValue(null);
    change(screen.getByLabelText('subtotal'), '9');
    expect(write).toHaveBeenCalledWith({ tax_total: 1.5, subtotal: '9' });
  });
  it.each(['null', '[]', '"text"'])(
    'blocks non-object CMS content %s before publication',
    async (value) => {
      render(<ContentCms {...props} state={null} />);
      expect(JSON.parse(screen.getByRole('textbox').value)).toEqual({
        enabled: false,
        sections: [],
      });
      change(screen.getByRole('textbox'), value);
      press('Validate & save');
      await waitFor(() =>
        expect(failed).toHaveBeenCalledWith(
          'content-home_sections',
          new Error('content_must_be_object'),
        ),
      );
      expect(ports.rpc).not.toHaveBeenCalled();
      expect(ports.notify).not.toHaveBeenCalled();
    },
  );
  it('rejects malformed contract terms and allows a corrected contract without quote or terms', async () => {
    render(
      <EnterpriseOperationsPanel
        {...props}
        state={{
          organizations: [{ id: 'org', name: 'Fixtures Club' }, { name: null }],
          lockers: [{ id: 'l1', name: 'Blue' }, { name: null }],
          contracts: [{ id: 'c', contract_number: 'CT-21' }],
          reorders: [{ id: 'r', request_type: 'Shirt', status: 'submitted' }],
          paymentProofs: [{ currency: 'USD', payment_method: 'transfer', status: 'submitted' }],
        }}
      />,
    );
    fill('Contract title', '  Supply agreement  ');
    const terms = screen.getByLabelText('Contract terms JSON');
    change(terms, '{"revision":');
    press('Create Contract');
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith(
        'enterprise-contract',
        new Error('invalid_contract_terms_json'),
      ),
    );
    expect(ports.write).not.toHaveBeenCalled();
    change(terms, '');
    press('Create Contract');
    await waitFor(() =>
      expect(ports.write).toHaveBeenCalledWith('organization_contracts', {
        organization_id: 'org',
        title: 'Supply agreement',
        terms: {},
        quote_id: null,
        status: 'draft',
      }),
    );
    open('Contracts, reorders and team lockers');
    expect(screen.getByText('CT-21')).toBeVisible();
    expect(screen.getByLabelText('Reorder status')).toHaveValue('submitted');
    expect(screen.getByText('0.00 USD · transfer')).toBeVisible();
    ports.rpc.mockResolvedValueOnce({ error: new Error('missing_proof') });
    fill('Review note', 'No proof identifier');
    press('Reject');
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith('payment-proof--rejected', new Error('missing_proof')),
    );
    expect(ports.rpc).toHaveBeenCalledWith('staff_review_payment_proof', {
      p_proof_id: '',
      p_status: 'rejected',
      p_review_note: 'No proof identifier',
    });
    expect(ports.notify).not.toHaveBeenCalled();
  });
  it('keeps enterprise creation unavailable without source organizations or lockers', () => {
    render(<EnterpriseOperationsPanel {...props} state={null} />);
    expect(button('Create Contract')).toBeDisabled();
    expect(button('Create Team Locker')).toBeDisabled();
    expect(button('Add Product')).toBeDisabled();
    expect(screen.getByText('No payment proofs awaiting review.')).toBeVisible();
  });
  it('distinguishes order and quote shipments, with optional carrier and no fabricated parent on incomplete rows', async () => {
    const view = render(<FulfillmentManager {...props} state={null} />);
    expect(button('Create shipment').closest('form')).toBeInvalid();
    view.rerender(
      <FulfillmentManager
        {...props}
        state={{
          orders: [{ id: 'order', order_number: 'O-1' }, { order_number: null }],
          carriers: [{ active: true }, { id: 'retired', name: 'Retired', active: false }],
          shipments: [
            { id: 'sh1', quote_id: 'quote', shipment_number: 'S-2', status: 'pending' },
            { tracking_number: 'UNLINKED' },
          ],
        }}
      />,
    );
    const form = within(button('Create shipment').closest('form'));
    expect(form.queryByText('Retired')).toBeNull();
    change(form.getAllByRole('combobox')[0], 'order');
    press('Create shipment');
    await waitFor(() =>
      expect(ports.rpc).toHaveBeenCalledWith(
        'staff_upsert_shipment',
        expect.objectContaining({ p_order_id: 'order', p_quote_id: null, p_carrier_id: null }),
      ),
    );
    const existing = within(screen.getByText('S-2').closest('article'));
    change(existing.getByRole('textbox'), 'BOX-14');
    press('Update', existing);
    await waitFor(() =>
      expect(ports.rpc).toHaveBeenCalledWith(
        'staff_upsert_shipment',
        expect.objectContaining({
          p_shipment_id: 'sh1',
          p_order_id: null,
          p_quote_id: 'quote',
          p_carrier_id: null,
          p_tracking_number: 'BOX-14',
        }),
      ),
    );
    press('Update', within(screen.getByText(/UNLINKED/).closest('article')));
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith('shipment-', new Error('shipment_requires_one_parent')),
    );
    expect(ports.rpc).toHaveBeenCalledTimes(2);
  });
  it('blocks retries and alert changes for incomplete events while excluding delivered and resolved records', async () => {
    const view = render(<NotificationAndSecurity {...props} state={null} />);
    expect(screen.getByText(/No failed notifications/)).toBeVisible();
    view.rerender(
      <NotificationAndSecurity
        {...props}
        state={{
          notifications: [{ delivery_status: 'failed' }, { id: 23, delivery_status: 'delivered' }],
          securityEvents: [
            { message: 'Check manually' },
            { id: 'done', resolved_at: '2026-01-01' },
          ],
        }}
      />,
    );
    expect(screen.getAllByRole('article')).toHaveLength(2);
    press('Retry safely');
    press('Mark resolved');
    await waitFor(() => expect(failed).toHaveBeenCalledTimes(2));
    expect(failed).toHaveBeenCalledWith('notification-', new Error('invalid_notification'));
    expect(failed).toHaveBeenCalledWith('security-', new Error('invalid_security_event'));
    expect(ports.rpc).not.toHaveBeenCalled();
  });
});

const rejectMissingIdentifier = () => {
  ports.rpc.mockResolvedValue({ error: new Error('missing_identifier') });
};
async function expectRejectedWrite(procedure, fields) {
  await waitFor(() =>
    expect(failed).toHaveBeenCalledWith(expect.any(String), new Error('missing_identifier')),
  );
  expect(ports.rpc).toHaveBeenLastCalledWith(procedure, expect.objectContaining(fields));
  expect(completed).not.toHaveBeenCalled();
  expect(ports.notify).not.toHaveBeenCalled();
}

describe('Incomplete catalog and stock records', () => {
  it('uses warehouse codes and category slugs as fallback labels, preserving the selected record on correction', async () => {
    const view = render(<MasterDataManager {...props} />);
    expect(screen.getAllByText('Create new')).toHaveLength(5);
    view.rerender(
      <MasterDataManager
        {...props}
        data={{
          warehouses: [{ id: 'w1', code: 'MAIN' }],
          categories: [{ id: 'shirts', slug: 'team-shirts' }],
          suppliers: [{ name: null }],
        }}
      />,
    );
    expect(screen.getByRole('option', { name: 'team-shirts' })).toHaveValue('shirts');
    const section = within(screen.getByText('Warehouse').closest('article'));
    change(section.getByRole('combobox'), 'w1');
    expect(section.getByLabelText('Code')).toHaveValue('MAIN');
    expect(button('Save', section)).toBeDisabled();
    change(section.getByLabelText('Name'), 'Central');
    press('Save', section);
    await waitFor(() =>
      expect(ports.write).toHaveBeenCalledWith(
        'warehouses',
        expect.objectContaining({ id: 'w1', name: 'Central', code: 'MAIN' }),
      ),
    );
  });
  it('keeps stock movement unavailable until both identifiers can be selected', () => {
    const view = render(<StockMovementManager {...props} />);
    change(screen.getByLabelText('Quantity delta'), '4');
    expect(button('Record Movement')).toBeDisabled();
    view.rerender(
      <StockMovementManager {...props} warehouses={[{ name: null }]} catalog={[{ sku: null }]} />,
    );
    for (const name of ['Warehouse', 'SKU / Variant']) {
      const options = screen.getByLabelText(name).options;
      expect(options).toHaveLength(2);
      expect(options[1].value).toBe('');
    }
    expect(button('Record Movement')).toBeDisabled();
    expect(ports.rpc).not.toHaveBeenCalled();
  });
  it('omits inactive rates and keeps an unidentified rate separate from the selected country', () => {
    const view = render(<ShippingRatesManager {...props} lang="en" />);
    expect(button('Save Country Rate')).toBeDisabled();
    view.rerender(
      <ShippingRatesManager
        {...props}
        lang="en"
        rows={[
          { rate_usd: 20, active: true },
          { country_code: 'US', rate_usd: 8, active: false },
        ]}
      />,
    );
    expect(screen.getByText('$20.00')).toBeVisible();
    expect(screen.queryByText('$8.00')).toBeNull();
    expect(screen.getByRole('spinbutton')).toHaveValue(8);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });
  it('leaves unknown inventory and price empty and reports an unidentified variant save as failed', async () => {
    rejectMissingIdentifier();
    render(
      <table>
        <tbody>
          <CatalogRow {...props} row={{ variant_data: [] }} />
        </tbody>
      </table>,
    );
    for (const input of screen.getAllByRole('spinbutton')) expect(input).toHaveValue(null);
    for (const input of screen.getAllByRole('checkbox')) expect(input).not.toBeChecked();
    change(screen.getAllByRole('spinbutton')[0], '4.75');
    press('Save');
    await expectRejectedWrite('staff_update_catalog_variant', {
      p_variant_id: '',
      p_unit_price: 4.75,
      p_wholesale_price: null,
      p_inventory_quantity: null,
      p_active: false,
    });
  });
  it('requires a name before saving product content and propagates the missing record error', async () => {
    rejectMissingIdentifier();
    render(<ProductContentCard {...props} row={{ variant_data: null }} />);
    open('Edit');
    expect(screen.getByLabelText('English name')).toHaveValue('');
    expect(button('Save Product')).toBeDisabled();
    change(screen.getByLabelText('English name'), 'Training kit');
    press('Save Product');
    await expectRejectedWrite('staff_update_catalog_product', {
      p_product_id: '',
      p_name_en: 'Training kit',
    });
  });
  it('shows incomplete preview diagnostics, prohibits apply and handles a rejected rollback', async () => {
    const { container } = render(
      <InventoryCsvManager
        {...props}
        state={{ inventoryImports: [{ id: 'unclassified' }, { status: 'applied' }] }}
      />,
    );
    const csv = 'warehouse_code,sku,on_hand\nMAIN,T01,12';
    const file = new File([csv], 'count.csv', { type: 'text/csv' });
    file.text = async () => csv;
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    await screen.findByText('1 rows parsed. Preview before applying.');
    ports.rpc.mockResolvedValueOnce({
      data: {
        ok: false,
        errors: [null, { row: 2, sku: 'T01', error: 'mismatch' }],
        preview: [null, { sku: 'T01', warehouseCode: 'MAIN', beforeOnHand: 6, afterOnHand: 12 }],
      },
    });
    press('Validate & Preview');
    expect(await screen.findByText('T01 · mismatch')).toBeVisible();
    expect(screen.getByText('MAIN: 6 → 12')).toBeVisible();
    expect(button('Apply Import')).toBeDisabled();
    expect(button('Export Inventory CSV')).toBeDisabled();
    expect(ports.rpc).toHaveBeenCalledWith(
      'staff_apply_inventory_batch',
      expect.objectContaining({
        p_dry_run: true,
        p_rows: [expect.objectContaining({ warehouse_code: 'MAIN', sku: 'T01', on_hand: '12' })],
      }),
    );
    open('Recent inventory imports');
    expect(screen.getByText('unclassified')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Rollback' })).toHaveLength(1);
    ports.rpc.mockResolvedValueOnce({ error: new Error('batch_missing') });
    press('Rollback');
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith('rollback-', new Error('batch_missing')),
    );
    expect(ports.rpc).toHaveBeenLastCalledWith('staff_rollback_inventory_batch', {
      p_batch_id: '',
    });
  });
});

describe('Order, quote and return controls', () => {
  it('does not invent a customer, order or destination when a shipping row lacks identifiers', async () => {
    rejectMissingIdentifier();
    render(
      <table>
        <tbody>
          <ShippingQuoteRow {...props} order={{ items_snapshot: [{}] }} />
        </tbody>
      </table>,
    );
    expect(screen.getAllByRole('cell')[0].textContent).toBe('');
    expect(screen.getAllByRole('cell')[1]).toHaveTextContent('—');
    expect(button('Add & Notify')).toBeDisabled();
    change(screen.getByLabelText('Shipping price in USD'), '0');
    press('Add & Notify');
    await expectRejectedWrite('staff_set_shipping_quote', { p_order_id: '', p_shipping_total: 0 });
  });
  it('defaults a special request to review, opens its reference separately and handles blank optional amounts', async () => {
    rejectMissingIdentifier();
    const url = 'https://products.example.invalid/kit';
    render(
      <SpecialRequestOperationsCard
        {...props}
        request={{ product_url: url, quoted_product_cost: 12, shipping_cost: 2 }}
      />,
    );
    const link = screen.getByRole('link', { name: 'Open product reference' });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByLabelText('Status')).toHaveValue('under_review');
    change(screen.getByLabelText('Tax'), '');
    change(screen.getByLabelText('Discount'), '');
    expect(screen.getByText('Calculated total: 14.00 USD')).toBeVisible();
    press('Save request');
    await expectRejectedWrite('staff_update_special_request', {
      p_request_id: '',
      p_status: 'under_review',
      p_tax_total: 0,
      p_discount_total: 0,
      p_shipping_cost: 2,
      p_product_cost: 12,
    });
  });
  it('propagates order identity failures without notifying a customer about status, payment or refund', async () => {
    rejectMissingIdentifier();
    render(
      <OrderOperationsCard
        {...props}
        order={{ order_status: 'received', amount_paid: 12, amount_refunded: 5, amount_due_now: 8 }}
      />,
    );
    expect(screen.getByText('Later: $0.00')).toBeVisible();
    change(screen.getByLabelText('Next valid status'), 'confirmed');
    press('Update Status');
    await expectRejectedWrite('staff_update_order_workflow', {
      p_order_id: '',
      p_order_status: 'confirmed',
    });
    failed.mockClear();
    press('Confirm Payment');
    await expectRejectedWrite('staff_record_payment', { p_order_id: '', p_amount: 8 });
    failed.mockClear();
    open('Issue a verified refund');
    const refund = screen.getByPlaceholderText('$7.00');
    change(refund, '8');
    expect(button('Confirm Refund')).toBeDisabled();
    change(refund, '7');
    press('Confirm Refund');
    await expectRejectedWrite('staff_record_refund', { p_order_id: '', p_amount: 7 });
    expect(ports.rpc).toHaveBeenCalledTimes(3);
  });
  it('shows no verified quote total while amounts are absent, and enforces exact payment even with incomplete metadata', async () => {
    rejectMissingIdentifier();
    render(<QuoteCard {...props} quote={{ amount_due_now: 9 }} />);
    expect(screen.getByLabelText('Verified quote total')).toHaveTextContent('—');
    expect(screen.getByText('Later: $0.00')).toBeVisible();
    press('Save Quote');
    await expectRejectedWrite('staff_update_quote', {
      p_quote_id: '',
      p_status: '',
      p_subtotal: null,
      p_total: null,
    });
    failed.mockClear();
    const payment = screen.getByDisplayValue('9');
    change(payment, '8');
    expect(button('Confirm Payment')).toBeDisabled();
    change(payment, '9');
    press('Confirm Payment');
    await expectRejectedWrite('staff_record_quote_payment', { p_quote_id: '', p_amount: 9 });
  });
  it('shows incomplete return lines without inventing a quantity or enabling refunds for unlinked orders', async () => {
    rejectMissingIdentifier();
    render(
      <ReturnOperationsCard
        {...props}
        request={{ requested_items: [{ quantity: null }, { sku: 'B-1', quantity: 2 }] }}
      />,
    );
    expect(screen.getAllByRole('listitem').map((item) => item.textContent.trim())).toEqual([
      '×',
      '2 × B-1',
    ]);
    expect(screen.queryByRole('button', { name: 'Confirm Refund' })).toBeNull();
    expect(screen.getByLabelText('Resolution')).toHaveValue('refund');
    press('Save Return');
    await expectRejectedWrite('staff_update_return_request', {
      p_return_id: '',
      p_status: '',
      p_refund_amount: null,
      p_staff_note: '',
      p_restock: false,
    });
  });
  it('rejects zero refunds locally and enforces the remaining balance for a linked order', async () => {
    render(
      <ReturnOperationsCard
        {...props}
        request={{ id: 'r1', order_id: 'o1', status: 'refund_pending' }}
        orders={[{ id: 'o1', amount_paid: 10, amount_refunded: 3 }]}
      />,
    );
    const amount = screen.getByRole('spinbutton');
    expect(amount).toHaveAttribute('max', '7');
    change(amount, '0');
    press('Confirm Refund');
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith('return-refund-r1', new Error('invalid_refund_amount')),
    );
    expect(ports.rpc).not.toHaveBeenCalled();
    change(amount, '7.01');
    expect(button('Confirm Refund')).toBeDisabled();
    change(amount, '7');
    press('Confirm Refund');
    await waitFor(() =>
      expect(ports.rpc).toHaveBeenCalledWith(
        'staff_record_refund',
        expect.objectContaining({
          p_amount: 7,
          p_order_id: 'o1',
          p_reference: '',
          p_return_request_id: 'r1',
        }),
      ),
    );
  });
  it('denies proof uploads without a session and suppresses publication notifications after a rejected update', async () => {
    rejectMissingIdentifier();
    render(<DesignProofCard {...props} design={{ product_type: 'Polo' }} />);
    const file = new File(['fixture'], 'proof.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText(/Upload proof files/), { target: { files: [file] } });
    press('Upload & Scan');
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith('proof--upload', new Error('staff_session_required')),
    );
    expect(ports.fetch).not.toHaveBeenCalled();
    expect(button('Publish Proof')).toBeDisabled();
    fill('One secure proof image/PDF URL per line', 'https://proof.example.invalid/kit.pdf');
    press('Publish Proof');
    await expectRejectedWrite('staff_publish_design_proof', {
      p_design_id: '',
      p_proof_data: expect.objectContaining({ urls: ['https://proof.example.invalid/kit.pdf'] }),
    });
  });
});

describe('Records missing primary keys', () => {
  it('reports a refused role update without notifying the directory when the user record has no identifier', async () => {
    ports.fetch.mockResolvedValueOnce(
      Response.json({ ok: false, error: 'user_id_required' }, { status: 400 }),
    );
    const onUpdated = vi.fn();
    render(
      <StaffAccessManager
        {...props}
        currentUserId="self"
        accessToken="fixture"
        state={{ rows: [{ email: 'incomplete@example.invalid', role: 'sales' }] }}
        onUpdated={onUpdated}
      />,
    );
    change(screen.getByRole('combobox'), 'operations');
    press('Save Role');
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith('staff-role-', new Error('user_id_required')),
    );
    expect(JSON.parse(ports.fetch.mock.calls[0][1].body)).toEqual({
      userId: '',
      role: 'operations',
    });
    expect(onUpdated).not.toHaveBeenCalled();
  });
  it('does not report a completed refund when the server rejects an unidentifiable return and order', async () => {
    rejectMissingIdentifier();
    render(
      <ReturnOperationsCard
        {...props}
        request={{ status: 'refund_pending', order_id: null, refund_amount: 3 }}
        orders={[{ id: null, amount_paid: 3 }]}
      />,
    );
    press('Confirm Refund');
    await expectRejectedWrite('staff_record_refund', {
      p_order_id: '',
      p_amount: 3,
      p_return_request_id: null,
      p_method: 'return_refund',
    });
  });
});

describe('In-flight dashboard actions', () => {
  it('keeps each payment locked across overlapping orders, then permits a failed order to retry', async () => {
    ports.auth = { user: staff().user };
    serve({
      orders: [
        { id: 'first', order_number: 'O-1', amount_due_now: 7, order_status: 'received' },
        { id: 'second', order_number: 'O-2', amount_due_now: 12, order_status: 'received' },
      ],
    });
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    ports.rpc.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(page(<Dashboard />));
    const label = { selector: '.order-operations-card span' };
    await screen.findByText('O-1', label);
    const confirm = (number) =>
      button('Confirm Payment', within(screen.getByText(number, label).closest('article')));
    const actions = () =>
      ports.rpc.mock.calls.map(([method, row]) => [method, row.p_order_id, row.p_amount]);

    fireEvent.click(confirm('O-1'));
    fireEvent.click(confirm('O-2'));
    fireEvent.click(confirm('O-1'));
    await waitFor(() =>
      expect(actions()).toEqual([
        ['staff_record_payment', 'first', 7],
        ['staff_record_payment', 'second', 12],
      ]),
    );
    await act(async () => second.resolve({ error: new Error('second failed') }));
    expect(confirm('O-1')).toBeDisabled();
    expect(confirm('O-2')).toBeEnabled();
    await act(async () => first.resolve({ error: new Error('first failed') }));
    expect(screen.getByText('Could not save: first failed')).toBeVisible();
    expect(ports.notify).not.toHaveBeenCalled();
    expect(ports.refresh).not.toHaveBeenCalled();

    fireEvent.click(confirm('O-1'));
    await screen.findByText('Payment recorded securely.');
    expect(actions()).toHaveLength(3);
    expect(actions().at(-1)).toEqual(['staff_record_payment', 'first', 7]);
    expect(ports.refresh).toHaveBeenCalledTimes(1);
    expect(ports.notify).toHaveBeenCalledTimes(1);
  });

  it('keeps a validated CSV review available after the post-action refresh', async () => {
    ports.auth = { user: staff().user };
    const laterRead = Promise.withResolvers();
    const { container } = render(page(<Dashboard />));
    await screen.findByText('Country shipping rates');
    const scope = within(container.querySelector('.inventory-csv-manager'));
    const csv = 'warehouse_code,sku,on_hand\nMAIN,T01,12';
    const file = new File([csv], 'count.csv', { type: 'text/csv' });
    file.text = async () => csv;
    fireEvent.change(container.querySelector('.inventory-csv-manager input[type="file"]'), {
      target: { files: [file] },
    });
    await scope.findByText('1 rows parsed. Preview before applying.');
    ports.rpc.mockResolvedValueOnce({
      data: {
        ok: true,
        batchId: 'review',
        preview: [{ sku: 'T01', warehouseCode: 'MAIN', beforeOnHand: 6, afterOnHand: 12 }],
      },
    });
    ports.read.mockReturnValueOnce(laterRead.promise);
    press('Validate & Preview', scope);
    await screen.findByText('Inventory preview generated.');
    expect(ports.rpc).toHaveBeenCalledWith(
      'staff_apply_inventory_batch',
      expect.objectContaining({ p_dry_run: true }),
    );
    await act(async () => laterRead.resolve({ data: [] }));
    expect(await screen.findByText('Inventory preview generated.')).toBeVisible();
    expect(
      button('Apply Import', within(container.querySelector('.inventory-csv-manager'))),
    ).toBeEnabled();
  });
  it('blocks a duplicate payment attempt while the first recording is pending', async () => {
    ports.auth = { user: staff().user };
    serve({
      orders: [{ id: 'o-10', order_number: 'O-10', amount_due_now: 7, order_status: 'received' }],
    });
    const pending = Promise.withResolvers();
    ports.rpc.mockReturnValue(pending.promise);
    render(page(<Dashboard />));
    await screen.findByText('Record confirmed payment');
    const scope = within(screen.getByText('Record confirmed payment').closest('article'));
    press('Confirm Payment', scope);
    await waitFor(() =>
      expect(ports.rpc).toHaveBeenCalledWith(
        'staff_record_payment',
        expect.objectContaining({ p_order_id: 'o-10', p_amount: 7 }),
      ),
    );
    const prevented = button('Confirm Payment', scope).disabled;
    if (!prevented) press('Confirm Payment', scope);
    await act(async () => pending.resolve({ error: new Error('fixture rejection') }));
    expect(ports.rpc).toHaveBeenCalledTimes(1);
  });
});
