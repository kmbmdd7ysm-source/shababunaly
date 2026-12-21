import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../src/context/LanguageContext';
import OrganizationWorkspace from '../../src/components/account/OrganizationWorkspace';
import ReturnsSection from '../../src/components/account/ReturnsSection';
import { getMyOrders } from '../../src/services/orders';

const fixture = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'member', user_metadata: { account_type: 'organization' } } }),
}));
vi.mock('../../src/services/supabase', () => ({
  getSupabase: async () => ({
    rpc: fixture.rpc,
    from(table) {
      const query = {
        select: () => query,
        eq: () => query,
        or: () => query,
        in: () => query,
        order: () => query,
        limit: async () => ({ data: fixture.rows[table] ?? [] }),
      };
      return query;
    },
  }),
}));

const request = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', request);
  fixture.rows = {
    organization_members: [{ organization_id: 'club' }],
    quote_requests: [{ id: 'project:7', quote_number: 'Q-7', status: 'approved' }],
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

function show(page) {
  render(
    <MemoryRouter>
      <LanguageProvider>{page}</LanguageProvider>
    </MemoryRouter>,
  );
}
const button = (name) => screen.getByRole('button', { name });
const change = (element, value) => fireEvent.change(element, { target: { value } });

it.each([
  ['Messages', 'Send Message', 'customer_create_project_message'],
  ['Reorders', 'Submit Reorder', 'customer_create_reorder_request'],
])(
  'prevents a duplicate %s submission, preserves a failed draft and retries once',
  async (tab, label, rpc) => {
    const first = Promise.withResolvers();
    fixture.rpc.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ data: {} });
    show(<OrganizationWorkspace />);
    await screen.findByRole('button', { name: 'Refresh' });
    fireEvent.click(button(new RegExp(tab)));
    const draft = screen.getByRole('textbox');
    const note = 'Please keep the original numbers';
    change(draft, note);
    const submit = button(label);
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(fixture.rpc).toHaveBeenCalledOnce());
    expect(submit).toBeDisabled();
    // Native form submission also needs its own guard when no submitter is supplied.
    expect(draft.form).toBeValid();
    await act(async () => draft.form.requestSubmit());
    expect(fixture.rpc).toHaveBeenCalledOnce();
    await act(async () => first.resolve({ error: new Error('Please retry') }));
    expect(screen.getByRole('status')).toHaveTextContent('Please retry');
    expect(draft).toHaveValue(note);
    expect(submit).toBeEnabled();

    const sending = tab === 'Messages';
    if (sending) {
      fixture.rows.project_messages = [{ id: 'message', sender_id: 'member', body: note }];
    } else {
      fixture.rows.reorder_requests = [
        { id: 'reorder', request_number: 'RO-7', status: 'requested' },
      ];
    }
    fireEvent.click(submit);
    expect(await screen.findByRole('article')).toHaveTextContent(sending ? note : 'RO-7');
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.queryByText('Please retry')).toBeNull();
    const payload = sending
      ? expect.objectContaining({ p_organization_id: 'club', p_body: note })
      : {
          p_payload: expect.objectContaining({
            organization_id: 'club',
            source_quote_id: 'project:7',
            customer_note: note,
          }),
        };
    expect(fixture.rpc.mock.calls).toEqual([
      [rpc, payload],
      [rpc, payload],
    ]);
    expect(request).not.toHaveBeenCalled();
  },
);

const order = {
  user_id: 'member',
  order_number: 'SHB-20261201-0000007',
  order_status: 'delivered',
  payment_status: 'paid',
  items_snapshot: [{ variant_id: 'kit:blue', product_name: 'Team jersey', quantity: 2 }],
};

it('retries a smaller return quantity for a previously refunded line from a legacy order snapshot', async () => {
  const prior = {
    id: 'past',
    order_number: order.order_number,
    status: 'refunded',
    return_number: 'RET-1',
    requested_items: [{ variantId: 'kit:blue', quantity: 1 }],
    refund_amount: 15,
  };
  const created = {
    ...prior,
    id: 'next',
    status: 'requested',
    return_number: 'RET-2',
    refund_amount: null,
  };
  fixture.rows.return_requests = [prior];
  request
    .mockResolvedValueOnce(
      Response.json({
        legacy: true,
        orders: [{ ...order, delivered_at: new Date(Date.now() - 86400000).toISOString() }],
      }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true }));
  fixture.rpc
    .mockResolvedValueOnce({ error: new Error('return_quantity_exceeds_remaining') })
    .mockResolvedValueOnce({ data: created });
  const history = await getMyOrders('member');
  show(<ReturnsSection orders={history.orders} />);
  expect(await screen.findByText('$15.00 USD')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: /Team jersey/ }));
  const quantity = screen.getByLabelText('Quantity');
  const reason = screen.getByLabelText('Reason');
  change(reason, 'Wrong fit');
  change(quantity, '2');
  fireEvent.click(button('Submit Return Request'));
  expect(await screen.findByText(/return_quantity_exceeds_remaining/)).toBeVisible();
  expect(reason).toHaveValue('Wrong fit');
  expect(quantity).toHaveValue(2);
  fireEvent.click(button('Refresh'));
  const restored = await screen.findByLabelText('Quantity');
  expect(screen.getByLabelText('Delivered order')).toHaveValue(order.order_number);
  expect(screen.getByRole('checkbox', { name: /Team jersey/ })).toBeChecked();
  expect(screen.getByLabelText('Reason')).toHaveValue('Wrong fit');
  expect(restored).toHaveValue(2);
  change(restored, '1');
  fixture.rows.return_requests = [created, prior];
  fireEvent.click(button('Submit Return Request'));
  expect(await screen.findByText('RET-2')).toBeVisible();
  expect(screen.getByText('RET-1')).toBeVisible();
  expect(screen.queryByLabelText('Delivered order')).toBeNull();
  expect(fixture.rpc).toHaveBeenCalledTimes(2);
  expect(fixture.rpc).toHaveBeenLastCalledWith('create_return_request', {
    p_order_number: order.order_number,
    p_items: [{ variantId: 'kit:blue', sku: 'kit:blue', name: 'Team jersey', quantity: 1 }],
    p_reason: 'Wrong fit',
    p_details: '',
  });
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/api/customer-orders?page=1',
    '/api/formspree',
  ]);
});

it.each(['selection', 'refresh'])(
  'clears the previous delivery draft when %s changes orders with the same variant',
  async (transition) => {
    const deliveredAt = new Date(Date.now() - 86_400_000).toISOString();
    const first = 'SHB-20261201-0000011';
    const second = 'SHB-20261201-0000012';
    const deliveries = [first, second].map((orderNumber) => ({
      source: 'cloud',
      orderNumber,
      orderStatus: 'delivered',
      deliveredAt,
      items: [{ variantId: 'kit:blue', name: 'Team jersey', quantity: 2 }],
    }));
    show(<ReturnsSection orders={deliveries} />);
    const select = await screen.findByLabelText('Delivered order');
    expect(select).toHaveValue(first);
    const jersey = () => screen.getByRole('checkbox', { name: /Team jersey/ });
    fireEvent.click(jersey());
    change(screen.getByLabelText('Reason'), 'Damage on first delivery');
    change(screen.getByLabelText('Details'), 'Broken seam');
    change(screen.getByLabelText('Quantity'), '2');
    if (transition === 'selection') {
      change(select, second);
    } else {
      fixture.rows.return_requests = [
        {
          id: 'started-elsewhere',
          order_number: first,
          return_number: 'RET-7',
          status: 'requested',
        },
      ];
      fireEvent.click(button('Refresh'));
      await screen.findByText('RET-7');
    }
    expect(screen.getByLabelText('Delivered order')).toHaveValue(second);
    expect(jersey()).not.toBeChecked();
    expect(screen.getByLabelText('Quantity')).toBeDisabled();
    expect(screen.getByLabelText('Quantity')).toHaveValue(1);
    expect(screen.getByLabelText('Reason')).toHaveValue('');
    expect(screen.getByLabelText('Details')).toHaveValue('');
    change(screen.getByLabelText('Reason'), 'Wrong fit');
    fireEvent.click(button('Submit Return Request'));
    expect(screen.getByRole('status')).toHaveTextContent('Choose at least one item');
    expect(fixture.rpc).not.toHaveBeenCalled();
  },
);
