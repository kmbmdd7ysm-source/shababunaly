import { webcrypto } from 'node:crypto';
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';
import { vi, beforeEach, afterEach, expect, it } from 'vitest';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import CustomizePage from '../../src/pages/CustomizePage';
import DesignSharePage from '../../src/pages/DesignSharePage';
import SpecialRequestPage from '../../src/pages/SpecialRequestPage';
import SpecialRequests from '../../src/components/account/SpecialRequestsSection';
import { STORAGE_KEYS } from '../../src/config';
const boundary = vi.hoisted(() => ({
  auth: {},
  caps: {},
  web: vi.fn(),
  rpc: vi.fn(),
  rows: vi.fn(),
  cards: [],
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => boundary.auth }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ capabilities: boundary.caps, getProduct: () => null }),
}));
vi.mock('../../src/services/supabase', () => ({
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: boundary.auth.session } }) },
    from: (table) => ({
      select: () => ({ order: (col, options) => boundary.rows(table, col, options) }),
    }),
    rpc: boundary.rpc,
  }),
}));
vi.mock('../../src/utils/payments', async (original) => ({
  ...(await original()),
  isPaymentMethodConfigured: (method) => boundary.cards.includes(method),
}));
const shareA = 'first-'.padEnd(36, 'a');
const shareB = 'next-'.padEnd(36, 'b');
const user = {
  id: 'buyer',
  email: 'buyer@example.invalid',
  user_metadata: { fullName: 'Test Buyer' },
};
const record = {
  id: 'proof-1',
  name: 'Club shirt',
  permissions: 'approve',
  productType: 'game-jersey',
  version: 2,
  status: 'awaiting_approval',
  designData: { teamName: 'CLUB' },
  comments: [{ id: '1', view: 'front', author: 'QA', text: 'Keep navy', x: 60, y: 70 }],
};
const answer = (data, status = 200) => new Response(JSON.stringify(data), { status });
const shared = (details = {}) => answer({ ok: true, design: { ...record, ...details } });
const stored = () =>
  answer({ ok: true, quote: { id: 'request', quote_number: 'Q-1' }, persisted: true });
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  boundary.auth = { user: null, session: null };
  boundary.caps = { inbox: true, artwork: false };
  boundary.cards = [];
  boundary.web.mockImplementation(() => Promise.resolve(answer({ ok: false }, 404)));
  vi.stubGlobal('fetch', boundary.web);
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('matchMedia', (q) => ({
    media: q,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});
function open(path = '/customize') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LanguageProvider>
        <Routes>
          <Route path="/customize" element={<CustomizePage />} />
          <Route path="/special-request" element={<SpecialRequestPage />} />
          <Route path="/requests" element={<SpecialRequests />} />
          <Route
            path="/design/:token"
            element={
              <>
                <DesignSharePage />
                <Link to={'/design/' + shareB}>Next review</Link>
              </>
            }
          />
        </Routes>
      </LanguageProvider>
    </MemoryRouter>,
  );
}
const button = (name, root = screen) => root.getByRole('button', { name });
const click = (name, root = screen) => fireEvent.click(button(name, root));
const change = (node, value) => fireEvent.change(node, { target: { value } });
const set = (name, value, root = screen) => change(root.getByLabelText(name), value);
const body = (i = 0) => JSON.parse(boundary.web.mock.calls[i][1].body);
const send = () => click('Send complete request');
function contact() {
  set(/Full name/, 'Sample Buyer');
  set(/Email/, 'buyer@example.invalid');
  set(/Phone \/ WhatsApp/, '+218910000000');
  set(/Team \/ Organization/, 'Basket Club');
}
it('binds the displayed proof to its review link even when the previous request resolves last', async () => {
  let finish;
  boundary.web
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(shared({ id: 'second', name: 'Travel bag', permissions: 'view' }));
  open('/design/' + shareA);
  fireEvent.click(screen.getByText('Next review'));
  expect(await screen.findByText('Travel bag')).toBeVisible();
  await act(async () => finish(shared()));
  expect(screen.getByText('Travel bag')).toBeVisible();
  expect(screen.queryByText('Club shirt')).toBeNull();
  expect(screen.queryByText('Approve Final Proof')).toBeNull();
});
it('clears comments and approval notes when moving between secure review links', async () => {
  boundary.web
    .mockResolvedValueOnce(shared())
    .mockResolvedValueOnce(shared({ id: 'second', name: 'Travel bag' }));
  open('/design/' + shareA);
  await screen.findByText('Club shirt');
  set('Comment', 'Old design notes');
  set('Approval note or required changes', 'Use blue');
  fireEvent.click(screen.getByText('Next review'));
  await screen.findByText('Travel bag');
  expect(screen.getByLabelText('Comment')).toHaveValue('');
  expect(screen.getByLabelText('Approval note or required changes')).toHaveValue('');
});
it('retains one request key across retries but uses a new one when a customer changes the quote', async () => {
  boundary.web
    .mockResolvedValueOnce(answer({ error: 'busy' }, 503))
    .mockResolvedValueOnce(stored())
    .mockResolvedValueOnce(stored());
  open();
  contact();
  send();
  await screen.findByText(/could not submit/);
  send();
  await screen.findByText(/Request Q-1 received/);
  expect(body(0).idempotencyKey).toEqual(body(1).idempotencyKey);
  set('Team name', 'visitor');
  send();
  await waitFor(() => expect(boundary.web).toHaveBeenCalledTimes(3));
  expect(body(2).idempotencyKey).not.toBe(body(1).idempotencyKey);
  expect(body(2).payload.design.teamName).toEqual('VISITOR');
});
it('keeps profile and contact details scoped to each special request customer', () => {
  boundary.auth = { user };
  const { rerender } = render(
    <MemoryRouter>
      <LanguageProvider>
        <SpecialRequestPage />
      </LanguageProvider>
    </MemoryRouter>,
  );
  expect(screen.getByLabelText(/Customer name/)).toHaveValue('Test Buyer');
  set('Phone', '099999');
  boundary.auth = {
    user: {
      id: 'second',
      email: 'other@example.invalid',
      user_metadata: { fullName: 'Second Customer' },
    },
  };
  rerender(
    <MemoryRouter>
      <LanguageProvider>
        <SpecialRequestPage />
      </LanguageProvider>
    </MemoryRouter>,
  );
  expect(screen.getByLabelText(/Customer name/)).toHaveValue('Second Customer');
  expect(screen.getByLabelText('Phone')).toHaveValue('');
});

it('submits one complete design including colours, identity, roster sizes, country and contact', async () => {
  boundary.web.mockResolvedValueOnce(stored());
  open();
  contact();
  click('Body navy');
  click('Trim gold');
  set('Team name', 'united');
  set('Player name', 'smith');
  set('Number', 'x913');
  set('Estimated quantity', '12');
  set('Size breakdown (optional)', '4 S, 8 M');
  set('Anything else?', 'Label each shirt');
  click('Country');
  set('Search countries', 'TN');
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  send();
  await screen.findByText(/Request Q-1 received/);
  expect(boundary.web).toHaveBeenCalledTimes(1);
  expect(boundary.web.mock.calls[0][0]).toBe('/api/public-quote-request');
  const { payload, artwork } = body();
  expect(artwork).toEqual([]);
  expect(payload).toMatchObject({
    customerName: 'Sample Buyer',
    customerEmail: 'buyer@example.invalid',
    organization: 'Basket Club',
    quantity: 12,
    country: 'TN',
    language: 'en',
    design: {
      productType: 'game-jersey',
      bodyColor: '#101d3d',
      trimColor: '#f4c542',
      teamName: 'UNITED',
      playerName: 'SMITH',
      playerNumber: '91',
      sizeBreakdown: '4 S, 8 M',
      notes: 'Label each shirt',
    },
  });
  expect(payload.requirements).toContain('Size breakdown: 4 S, 8 M');
});
it('uses the selected product minimum and removes sizes from non-wearable quote requests', async () => {
  boundary.web.mockResolvedValueOnce(
    answer({ quote: { id: 'email', quote_number: 'F-9' }, persisted: false }, 202),
  );
  open();
  contact();
  set('Size breakdown (optional)', 'M 10');
  click(/Hoop Padding/);
  set('Estimated quantity', '1');
  click(/Custom Basketball/);
  expect(screen.getByLabelText('Estimated quantity')).toHaveValue(6);
  expect(screen.queryByLabelText('Size breakdown (optional)')).toBeNull();
  expect(screen.getByRole('link', { name: /Open advanced editor/ })).toHaveAttribute(
    'href',
    '/customize/advanced?type=basketball',
  );
  send();
  expect(await screen.findByText(/F-9 was delivered by email/)).toBeVisible();
  expect(body().payload.design).toMatchObject({
    productType: 'basketball',
    quantity: 6,
    sizeBreakdown: '',
  });
  expect(body().payload.requirements).not.toContain('Size breakdown');
});
const attach = (input, file) => fireEvent.change(input, { target: { files: file ? [file] : [] } });
const image = (name = 'club.png') =>
  new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
it('rejects an invalid logo and clearly distinguishes local previews from uploaded artwork', async () => {
  boundary.web.mockResolvedValueOnce(stored());
  const { container } = open();
  contact();
  const input = container.querySelector('input[type=file]');
  attach(input, image('club.txt'));
  expect(screen.getByText(/Use a real PNG/)).toBeVisible();
  attach(input, image());
  attach(input, null);
  expect(screen.getByText('No logo uploaded')).toBeVisible();
  attach(input, image('local.png'));
  send();
  await screen.findByText(/logo was previewed locally/);
  expect(body().artwork).toEqual([]);
  expect(body().payload.design).toMatchObject({ logoFileName: 'local.png', logoAssetId: null });
});
it('pairs a quarantined logo with its own request and uses a fresh key for a replacement', async () => {
  boundary.caps = { inbox: false, artwork: false };
  boundary.auth = { user, session: { access_token: 'fixture-only' } };
  boundary.web
    .mockResolvedValueOnce(answer({ asset: { id: 'file1', scan_status: 'quarantined' } }))
    .mockResolvedValueOnce(stored())
    .mockResolvedValueOnce(answer({ asset: { id: 'file2' } }))
    .mockResolvedValueOnce(stored());
  const { container } = open();
  contact();
  const input = container.querySelector('input[type=file]');
  attach(input, image());
  send();
  await screen.findByText(/Q-1 received/);
  expect(boundary.web.mock.calls[0][0]).toBe('/api/custom-design-asset');
  expect(body().idempotencyKey).toBe(body(1).idempotencyKey);
  expect(body(1).payload.design).toMatchObject({
    logoAssetId: 'file1',
    logoScanStatus: 'quarantined',
  });
  attach(input, image('second.png'));
  send();
  await waitFor(() => expect(boundary.web).toHaveBeenCalledTimes(4));
  expect(body(2).idempotencyKey).toBe(body(3).idempotencyKey);
  expect(body(2).idempotencyKey).not.toBe(body(0).idempotencyKey);
  expect(body(3).payload.logoAssetId).toBe('file2');
});
it('keeps invalid design links private without requesting a short token', async () => {
  open('/design/short');
  expect(await screen.findByText('This design link is unavailable')).toBeVisible();
  expect(boundary.web).not.toHaveBeenCalled();
  expect(document.querySelector('meta[name=robots]')).toHaveAttribute(
    'content',
    expect.stringContaining('noindex'),
  );
});
it('renders a read-only Arabic design without exposing comment or decision controls', async () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  boundary.web.mockResolvedValueOnce(shared({ permissions: 'view' }));
  open('/design/' + shareA);
  expect(await screen.findByText('Keep navy')).toBeVisible();
  expect(screen.getByText(/أمامي ·/)).toBeVisible();
  expect(screen.getByRole('textbox')).toBeDisabled();
  expect(screen.queryByText('اعتماد البروفة النهائية')).toBeNull();
});
it('saves a pinned comment for the viewed side after a failed attempt, without enabling approval', async () => {
  boundary.web
    .mockResolvedValueOnce(shared({ permissions: 'comment' }))
    .mockResolvedValueOnce(answer({ ok: false }, 503))
    .mockResolvedValueOnce(
      answer({ ok: true, comment: { id: '2', text: 'Move logo', view: 'back' } }),
    );
  open('/design/' + shareA);
  await screen.findByText('Keep navy');
  expect(screen.queryByText('Approve Final Proof')).toBeNull();
  const canvas = screen.getByRole('application');
  canvas.getBoundingClientRect = () => ({ left: 10, top: 10, width: 200, height: 100 });
  fireEvent.click(canvas, { clientX: 40, clientY: 30 });
  expect(screen.getByLabelText('X %')).toHaveValue(15);
  expect(screen.getByLabelText('Y %')).toHaveValue(20);
  set('Name', 'Reviewer');
  set('Email', 'qa@example.invalid');
  set('View', 'back');
  set('X %', '80');
  set('Y %', '62');
  set('Comment', 'Move logo');
  await waitFor(() => expect(button('Submit Comment')).toBeEnabled());
  click('Submit Comment');
  await screen.findByText(/comment could not be added/);
  expect(screen.getByLabelText('Comment')).toHaveValue('Move logo');
  await waitFor(() => expect(button('Submit Comment')).toBeEnabled());
  click('Submit Comment');
  await screen.findByText('Comment added securely.');
  expect(body(2)).toMatchObject({
    token: shareA,
    action: 'comment',
    name: 'Reviewer',
    email: 'qa@example.invalid',
    view: 'back',
    x: 80,
    y: 62,
    text: 'Move logo',
  });
  expect(screen.getByLabelText('Comment')).toHaveValue('');
  expect(screen.getByText('Move logo')).toBeVisible();
});
it.each([
  ['Approve Final Proof', 'approve', 'approved', /Design approved/],
  ['Request Changes', 'request_changes', 'needs_changes', /Change request sent/],
])(
  'sends %s only with permission and confirms the returned status',
  async (label, action, status, success) => {
    boundary.web
      .mockResolvedValueOnce(shared())
      .mockResolvedValueOnce(answer({ ok: true, result: { status } }));
    open('/design/' + shareA);
    await screen.findByText('Club shirt');
    expect(button('Request Changes')).toBeDisabled();
    set('Approval note or required changes', '  Review notes  ');
    await waitFor(() => expect(button(label)).toBeEnabled());
    click(label);
    expect(await screen.findByText(success)).toBeVisible();
    expect(body(1)).toMatchObject({ action, token: shareA, note: 'Review notes' });
    expect(screen.getByText(new RegExp('Status: ' + status))).toBeVisible();
  },
);
it('does not confirm an approval that failed on the server', async () => {
  boundary.web
    .mockResolvedValueOnce(shared())
    .mockResolvedValueOnce(answer({ ok: false, error: 'expired' }, 403));
  open('/design/' + shareA);
  await screen.findByText('Club shirt');
  await waitFor(() => expect(button('Approve Final Proof')).toBeEnabled());
  click('Approve Final Proof');
  expect(await screen.findByText(/decision could not be saved/)).toBeVisible();
  expect(screen.queryByText(/Design approved/)).toBeNull();
  expect(screen.getByText(/Status: awaiting_approval/)).toBeVisible();
});
it('requires consent and a valid product reference before submitting a guest request', async () => {
  boundary.web.mockResolvedValueOnce(
    answer({ ok: true, request: { requestNumber: 'E-3', persisted: false } }, 202),
  );
  open('/special-request');
  expect(screen.getByRole('link', { name: 'Sign in to track requests' })).toBeVisible();
  set('Customer name', 'Guest Buyer');
  set('Email', 'guest@example.invalid');
  set('Product name', 'Shoe');
  const submit = button('Submit Special Request');
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(submit);
  await screen.findByText(/Add a valid product URL/);
  set('Product link', 'ftp://example.invalid/item');
  fireEvent.submit(submit.closest('form'));
  expect(boundary.web).not.toHaveBeenCalled();
  set('Product link', 'https://example.invalid/item');
  fireEvent.click(submit);
  await screen.findByText('E-3');
  expect(screen.getByText(/reached our team by email/)).toBeVisible();
  expect(screen.queryByText('Track in account')).toBeNull();
  expect(body()).toMatchObject({
    description: 'Product: Shoe\nURL: https://example.invalid/item',
    targetBudget: null,
    files: [],
    consent: true,
  });
});
it('keeps customer details on a retry and clears only the fulfilled request after successful submission', async () => {
  boundary.auth = { user, session: { access_token: 'test-only' } };
  boundary.web
    .mockResolvedValueOnce(answer({ error: 'captcha_failed' }, 400))
    .mockResolvedValueOnce(answer({ ok: true, request: { request_number: 'SR-12' } }));
  open('/special-request');
  set('Phone', '0911111111');
  set('Product link', 'https://example.invalid/jersey');
  set('Product name', 'Shirt');
  set('Desired quantity', '4');
  set('Size and sizing system', 'EU L');
  set('Short note (optional)', 'Navy');
  click('Country');
  set('Search countries', 'TN');
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  fireEvent.click(screen.getByRole('checkbox'));
  click('Submit Special Request');
  await screen.findByText(/Complete the security check/);
  click('Submit Special Request');
  await screen.findByText('SR-12');
  expect(boundary.web.mock.calls[1][1].headers.Authorization).toBe('Bearer test-only');
  expect(body().idempotencyKey).toBe(body(1).idempotencyKey);
  expect(body(1)).toMatchObject({
    description: 'Special request · Navy',
    country: 'TN',
    desiredQuantity: 4,
    preferredBrand: 'Shirt',
    size: 'EU L',
    email: user.email,
  });
  expect(screen.getByLabelText('Customer name')).toHaveValue('Test Buyer');
  expect(screen.getByLabelText('Product link')).toHaveValue('');
  expect(screen.getByRole('link', { name: 'Track in account' })).toHaveAttribute(
    'href',
    '/account?section=special-requests',
  );
  expect(screen.getByRole('checkbox')).not.toBeChecked();
});
const special = {
  id: 'req',
  request_number: 'SR-44',
  customer_email: 'buyer@example.invalid',
  description: 'Special jersey',
  desired_quantity: 2,
  quote_total: 85,
  estimated_arrival_days: 12,
  staff_notes: 'Confirm navy',
  status: 'quoted',
};
it.each([
  ['Accept quote', 'accepted'],
  ['Reject', 'rejected'],
])('submits only the selected special request when clicking %s', async (label, decision) => {
  boundary.rows
    .mockResolvedValueOnce({
      data: [
        special,
        { ...special, id: 'expired', request_number: 'SR-40', quote_expires_at: '2000-01-01' },
      ],
    })
    .mockResolvedValueOnce({ data: [{ ...special, status: 'closed' }] });
  boundary.rpc.mockResolvedValueOnce({ data: { ok: true } });
  open('/requests');
  await screen.findByText('SR-44');
  const card = within(screen.getByText('SR-44').closest('article'));
  expect(card.getByText('$85.00')).toBeVisible();
  expect(card.getByText('12 days')).toBeVisible();
  expect(card.getByText('Confirm navy')).toBeVisible();
  set('Optional response note', 'Confirmed by customer', card);
  click(label);
  await screen.findByText('Closed');
  expect(boundary.rpc).toHaveBeenCalledWith('customer_respond_special_request', {
    p_request_id: 'req',
    p_decision: decision,
    p_note: 'Confirmed by customer',
  });
  expect(screen.queryByText('Accept quote')).toBeNull();
});
it('displays verified payment options without also showing a fallback link and keeps the request on failed payment', async () => {
  boundary.cards = ['online_card', 'libyan_bank_card'];
  boundary.rows.mockResolvedValueOnce({
    data: [
      { ...special, status: 'awaiting_payment', payment_url: 'https://example.invalid/session' },
    ],
  });
  boundary.web
    .mockResolvedValueOnce(answer({ error: 'session_expired' }, 403))
    .mockResolvedValueOnce(answer({ error: 'unavailable' }, 503));
  open('/requests');
  await screen.findByText('SR-44');
  expect(screen.queryByText('Open secure payment')).toBeNull();
  click('Pay securely by card');
  await screen.findByText(/session_expired/);
  click('Libyan bank card');
  await screen.findByText(/unavailable/);
  expect(body(0)).toMatchObject({
    requestNumber: 'SR-44',
    customerEmail: special.customer_email,
    paymentMethod: 'online_card',
  });
  expect(body(1).paymentMethod).toBe('libyan_bank_card');
});
it('exposes a payment link only for the matching awaiting-payment request', async () => {
  boundary.rows.mockResolvedValueOnce({
    data: [
      { ...special, status: 'awaiting_payment', payment_url: 'https://example.invalid/session' },
      {
        ...special,
        id: 'other',
        request_number: 'SR-45',
        status: 'closed',
        payment_url: 'https://example.invalid/closed',
      },
    ],
  });
  open('/requests');
  expect(await screen.findByRole('link', { name: 'Open secure payment' })).toHaveAttribute(
    'href',
    'https://example.invalid/session',
  );
});
