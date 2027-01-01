import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/config';
import { LanguageProvider } from '../../src/context/LanguageContext';
import OrderDetailPage from '../../src/pages/OrderDetailPage';
import { savePrivateSession } from '../../src/services/privateSession';
import * as orders from '../../src/services/orders';

const auth = vi.hoisted(() => ({ loading: false, user: null }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => auth }));

const email = 'buyer@example.invalid';
const bank = {
  bank: 'Verified bank',
  beneficiary: 'Test shop',
  account: 'Test account',
  identifier: 'Test identifier',
  reference: 'Use the transfer reference',
  currency: 'LYD',
  instructions: 'Pay in LYD',
  deadline: '2099-01-01T00:00:00Z',
};
const verifiedAt = '2026-01-01T08:20:00Z';
let number;
let sequence = 0;
let timer;
let cleared;
beforeEach(() => {
  number = 'SHB-20261020-' + String(++sequence).padStart(7, '0');
  timer = vi.spyOn(globalThis, 'setInterval');
  cleared = vi.spyOn(globalThis, 'clearInterval');
});
afterEach(() => {
  auth.loading = false;
  auth.user = null;
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function page(path = number) {
  return (
    <MemoryRouter initialEntries={['/orders/' + path]}>
      <LanguageProvider>
        <Routes>
          <Route path="/orders/:orderNumber?" element={<OrderDetailPage />} />
        </Routes>
      </LanguageProvider>
    </MemoryRouter>
  );
}

function transport() {
  const responses = {
    guest: () => Response.json({ order: responses.order, accessToken: 'verified-guest-link' }),
    account: () =>
      Response.json({
        orders: [
          {
            ...responses.order,
            user_id: 'buyer',
            customer_email: email,
            order_items: responses.order.items,
          },
        ],
      }),
    lookup: () =>
      Response.json({
        ok: true,
        verifiedAt,
        status: 'CONFIRMED',
        paymentStatus: responses.order.payment_status,
        fulfillmentStatus: 'UNFULFILLED',
      }),
    receipt: () => Response.json({ ok: true }),
    order: {
      order_number: number,
      order_status: 'confirmed',
      payment_method: 'bank_transfer',
      payment_plan: 'half',
      payment_status: 'unpaid',
      fulfillment_status: 'unfulfilled',
      verifiedAt,
      created_at: verifiedAt,
      currency: 'USD',
      display_currency: 'LYD',
      subtotal: 100,
      total: 100,
      display_total: 900,
      display_subtotal: 900,
      amount_paid: 0,
      display_amount_paid: 0,
      amount_due_now: 50,
      display_amount_due_now: 450,
      outstanding_balance: 100,
      display_outstanding_balance: 900,
      bankPending: true,
      bankStatus: 'AWAITING_BANK_INSTRUCTIONS',
      bankReference: 'R-551',
      bankDeadline: bank.deadline,
      items: [
        { sku: 'BLUE', product_name: 'Blue shirt', quantity: 1, unit_price: 100, line_total: 100 },
      ],
    },
  };
  const unanswered = [];
  const request = vi.fn(async (path, options) => {
    if (path === '/api/guest-order-access') return responses.guest(JSON.parse(options.body));
    if (path === '/api/center-vision-order-lookup')
      return responses.lookup(JSON.parse(options.body));
    if (path.startsWith('/api/customer-orders?')) return responses.account(path);
    if (path === '/api/bank-receipt') return responses.receipt(JSON.parse(options.body));
    if (path === '/api/shipping-quote') return responses.quote(JSON.parse(options.body));
    if (path === '/api/retry-order-payment') return responses.retry(JSON.parse(options.body));
    if (path.startsWith('/api/public-config?')) return new Response(null, { status: 503 });
    unanswered.push(path);
    throw new Error('unregistered request');
  });
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('XMLHttpRequest', undefined);
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 1, height: 1, close: vi.fn() })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: () => ({ data: new Uint8ClampedArray([33, 22, 11, 255]) }),
  });
  return { responses, request, unanswered };
}

async function openGuest() {
  fireEvent.change(await screen.findByLabelText('Order email'), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: 'Open Order' }));
}
async function poll(ms = 180000) {
  const current = () =>
    timer.mock.calls.findLast(
      ([, delay], index) =>
        delay === ms && !cleared.mock.calls.some(([id]) => id === timer.mock.results[index].value),
    );
  await waitFor(() => expect(current()).toBeDefined());
  await act(async () => current()[0]());
}
function field(label) {
  return screen.getByText(label, { selector: 'dt' }).nextElementSibling;
}
function sendReceipt(name = 'private.jpg') {
  const photo = screen.getByLabelText(/Receipt photo/);
  fireEvent.change(photo, {
    target: { files: [new File(['private metadata'], name, { type: 'image/jpeg' })] },
  });
  fireEvent.submit(photo.form);
}
function releaseBank(response) {
  Object.assign(response.order, { bankPending: false, bankStatus: 'AWAITING_TRANSFER', bank });
}

test('verified guest proceeds from pending to private evidence, rejection, deposit, replacement, final approval and refund', async () => {
  const { responses, request, unanswered } = transport();
  const received = [];
  responses.receipt = (submission) => {
    received.push(submission);
    Object.assign(responses.order, {
      bankStatus: 'UNDER_REVIEW',
      transfer_receipts: [
        ...(responses.order.transfer_receipts || []),
        { status: 'pending', minor: submission.minor },
      ],
    });
    return Response.json({ ok: true });
  };
  render(page());
  await openGuest();
  await screen.findByText(/Bank transfer instructions will be provided separately/);
  expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
    'content',
    'noindex, nofollow',
  );
  expect(field('Outstanding balance')).toHaveTextContent('900.00 LYD');
  expect(field('Paid')).toHaveTextContent('0.00 LYD');
  expect(screen.getByText('R-551')).toBeVisible();
  expect(screen.queryByText(bank.account)).toBeNull();
  expect(timer.mock.calls.some(([, delay]) => delay === 30000)).toBe(false);
  releaseBank(responses);
  await poll();
  await screen.findByText(bank.identifier);
  expect(document.body.textContent).not.toContain(bank.beneficiary);
  for (const value of [bank.beneficiary, bank.account])
    expect(JSON.stringify([sessionStorage, localStorage])).not.toContain(value);
  expect(screen.getByRole('spinbutton')).toHaveValue(450);
  expect(screen.queryByRole('button', { name: /Retry Payment/ })).toBeNull();
  sendReceipt();
  await screen.findByText(/Under review/);
  expect(received[0]).toMatchObject({
    number,
    minor: 45000,
    accessToken: 'verified-guest-link',
    accountId: null,
    currency: 'LYD',
  });
  expect(JSON.stringify(received)).not.toContain('private');
  expect(field('Outstanding balance')).toHaveTextContent('900.00 LYD');
  expect(field('Paid')).toHaveTextContent('0.00 LYD');
  expect(screen.getByRole('spinbutton')).toHaveAttribute('max', '450.00');
  const rejected = {
    status: 'rejected',
    note: 'Photo blurred',
    minor: 45000,
    reviewedAt: verifiedAt,
  };
  Object.assign(responses.order, { bankStatus: 'PAYMENT_REJECTED', transfer_receipts: [rejected] });
  await poll();
  await screen.findByText(/Rejected .*Photo blurred/);
  expect(screen.getByRole('spinbutton')).toHaveAttribute('max', '900.00');
  sendReceipt('new.jpg');
  await screen.findByText(/Under review/);
  const approved = { status: 'approved', minor: 45000, reviewedAt: verifiedAt };
  Object.assign(responses.order, {
    payment_status: 'partially_paid',
    bankStatus: 'DEPOSIT_RECEIVED',
    amount_paid: 50,
    display_amount_paid: 450,
    amount_due_now: 0,
    display_amount_due_now: 0,
    outstanding_balance: 50,
    display_outstanding_balance: 450,
    transfer_receipts: [rejected, approved],
  });
  await poll();
  await screen.findByText('Partially Paid');
  expect(field('Paid')).toHaveTextContent('450.00 LYD');
  expect(field('Outstanding balance')).toHaveTextContent('450.00 LYD');
  expect(screen.getByRole('spinbutton')).toHaveValue(450);
  sendReceipt('balance.jpg');
  await screen.findByText(/Under review/);
  expect(screen.queryByRole('spinbutton')).toBeNull();
  Object.assign(responses.order, {
    payment_status: 'paid',
    bankStatus: 'FULLY_PAID',
    amount_paid: 100,
    display_amount_paid: 900,
    outstanding_balance: 0,
    display_outstanding_balance: 0,
    transfer_receipts: [rejected, approved, approved],
  });
  await poll();
  await waitFor(() => expect(field('Payment status')).toHaveTextContent('Paid'));
  expect(field('Paid')).toHaveTextContent('900.00 LYD');
  expect(field('Outstanding balance')).toHaveTextContent('0.00 LYD');
  expect(screen.getAllByText(/Approved/)).toHaveLength(2);
  expect(screen.queryByText(bank.account)).toBeNull();
  for (const [status, label] of [
    ['partially_refunded', 'Partially Refunded'],
    ['refunded', 'Refunded'],
  ]) {
    Object.assign(responses.order, { payment_status: status, bankStatus: status.toUpperCase() });
    await poll();
    await screen.findByText(label);
    expect(screen.queryByRole('spinbutton')).toBeNull();
  }
  expect(received.map((r) => [r.number, r.minor])).toEqual(Array(3).fill([number, 45000]));
  for (const [url, options] of request.mock.calls) {
    expect(options.credentials).toBe('same-origin');
    expect(url).not.toMatch(/private|verified-guest-link/);
  }
  expect(unanswered).toEqual([]);
});

test('a hidden page does not poll, a guest lookup outage suspends payment and expired verification prompts for email', async () => {
  const { responses, request } = transport();
  releaseBank(responses);
  await savePrivateSession('shababuna-order-access:' + number, 'link');
  responses.guest = ({ accessToken }) =>
    Response.json({ order: accessToken === 'link' ? responses.order : null });
  render(page());
  await screen.findByText(bank.account);
  const calls = request.mock.calls.length;
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await poll();
  expect(request).toHaveBeenCalledTimes(calls);
  visibility.mockReturnValue('visible');
  responses.guest = () => new Response(null, { status: 503 });
  await poll();
  await screen.findByText(/Live tracking is unavailable/);
  expect(screen.queryByText(bank.account)).toBeNull();
  responses.guest = () => Response.json({ order: null });
  await poll();
  expect(await screen.findByLabelText('Order email')).toBeVisible();
  expect(screen.queryByText('Blue shirt')).toBeNull();
});

test('an expired saved guest link can be replaced with email verification and a session-only receipt refresh', async () => {
  const { responses } = transport();
  releaseBank(responses);
  await savePrivateSession('shababuna-order-access:' + number, 'expired');
  const requests = [];
  responses.guest = (body) => {
    requests.push(body);
    return Response.json({
      order: body.email === email ? responses.order : null,
      sessionOnly: true,
    });
  };
  responses.receipt = () => {
    responses.order.transfer_receipts = [{ status: 'pending', minor: 45000 }];
    return Response.json({ ok: true });
  };
  render(page());
  await openGuest();
  await screen.findByText(bank.account);
  sendReceipt();
  await screen.findByText(/Under review/);
  expect(requests.map(({ accessToken, email }) => [accessToken, email])).toEqual([
    ['expired', ''],
    ['', email],
    ['', email],
  ]);
});

test('an in-flight guest poll cannot replace a newer post-submission read', async () => {
  const { responses } = transport();
  releaseBank(responses);
  render(page());
  await openGuest();
  await screen.findByText(bank.account);
  let resolveOld;
  const slower = new Promise((resolve) => {
    resolveOld = resolve;
  });
  const old = Response.json({ order: responses.order, accessToken: 'verified-guest-link' });
  const normal = responses.guest;
  responses.guest = () => slower;
  await poll();
  responses.guest = normal;
  responses.receipt = () => {
    responses.order.transfer_receipts = [{ status: 'pending', minor: 90000 }];
    return Response.json({ ok: true });
  };
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '900' } });
  sendReceipt();
  await screen.findByText(/Under review/);
  await act(async () => resolveOld(old));
  expect(screen.queryByRole('spinbutton')).toBeNull();
  expect(screen.getByText(/Under review/)).toBeVisible();
});

test('account access changes clear the prior bank record, suspend uploads on lookup error and never expose a guest link', async () => {
  const { responses, request } = transport();
  auth.loading = true;
  auth.user = { id: 'buyer', email };
  releaseBank(responses);
  const { rerender } = render(page());
  expect(screen.getByText('Loading order…')).toBeVisible();
  expect(request).not.toHaveBeenCalled();
  auth.loading = false;
  rerender(page());
  await screen.findByText(bank.account);
  expect(request.mock.calls[0][0]).toBe('/api/customer-orders?page=1&number=' + number);
  responses.lookup = () => new Response(null, { status: 503 });
  await poll(30000);
  await screen.findByText(/Live tracking is unavailable/);
  expect(screen.queryByRole('spinbutton')).toBeNull();
  auth.user = { id: 'other', email: 'other@example.invalid' };
  rerender(page());
  await screen.findByText(/do not have permission/);
  expect(screen.queryByText(bank.account)).toBeNull();
  auth.user = { id: 'buyer', email };
  rerender(page());
  await screen.findByText(/Live tracking is unavailable/);
  responses.account = () => Response.json({ orders: [] });
  await poll(30000);
  await screen.findByText(/do not have permission/);
  expect(request.mock.calls.every(([path]) => path !== '/api/guest-order-access')).toBe(true);
});

test.each(['en', 'ar'])(
  'verified %s transfer order shows the exact SKU photo and preserves saved line details',
  async (lang) => {
    localStorage.setItem(STORAGE_KEYS.language, lang);
    auth.user = { id: 'buyer', email };
    const { responses } = transport();
    const size = lang === 'ar' ? 'المقاس' : 'Size';
    const shirt = {
      product_id: 'compression-short-sleeve-101',
      sku: 'SH-CMP-SS-101-WHT-3XL',
      product_name: 'Reserved shirt',
      quantity: 1,
    };
    responses.order.items = [
      shirt,
      {
        product_id: 'psd-cotton',
        sku: 'SH-PSD-COT-06-XXL',
        product_name: 'Cotton briefs',
        variant_snapshot: { size: 'XXL', color: 'Purple', style: 'Solid Cotton' },
        quantity: 1,
      },
      {
        ...shirt,
        product_name: 'Historical shirt',
        variant_snapshot: { size: '3XL', color: 'black' },
      },
    ];
    render(page());
    const reserved = (await screen.findByText('Reserved shirt')).closest('li');
    expect(reserved.querySelector('img')).toHaveAttribute(
      'src',
      '/images/products/compression/101-white-1.webp',
    );
    expect(within(reserved).getByText(shirt.sku)).toHaveAttribute('dir', 'ltr');
    expect(within(reserved).getByText(`${size} 3XL · white`)).toBeVisible();

    const cotton = screen.getByText('Cotton briefs').closest('li');
    expect(cotton.querySelector('img')).toHaveAttribute('src', '/images/products/psd/cot-06.webp');
    expect(within(cotton).getByText('SH-PSD-COT-06-XXL')).toHaveAttribute('dir', 'ltr');
    expect(within(cotton).getByText(`${size} XXL · Purple · Solid Cotton`)).toBeVisible();

    const historical = screen.getByText('Historical shirt').closest('li');
    expect(within(historical).getByText(`${size} 3XL · black`)).toBeVisible();
    expect(historical.querySelector('img')).toBeNull();
    expect(within(historical).queryByText(shirt.sku)).toBeNull();
  },
);

test.each(['en', 'ar'])(
  'verified %s order displays legacy item variations, supported settlement methods and rejects unavailable payment',
  async (lang) => {
    localStorage.setItem(STORAGE_KEYS.language, lang);
    const ar = lang === 'ar';
    auth.user = { id: 'buyer', email };
    const { responses } = transport();
    const variants = [
      ' ',
      'Classic',
      '{unparsed',
      '[1]',
      7,
      { size: 'S', colorway: 'Blue', style: 'Home' },
      JSON.stringify({ Size: 'M', colourway: 'Default', option: 'Away' }),
      { color: 'Green', style: 'Green' },
      { colour: 'Red' },
      {},
      null,
    ];
    responses.order.items = variants.map((variant, i) => ({
      ...(i === 0 ? { id: 'first' } : {}),
      variant,
      product_name: 'Top ' + (i + 1),
      quantity: 1,
    }));
    Object.assign(responses.order, { payment_method: 'cash', delivery_profile: 'ready' });
    render(page());
    const method = ar ? 'طريقة الدفع' : 'Payment method';
    const items = await screen.findByText('Top 1');
    const lines = within(items.closest('ul')).getAllByRole('listitem');
    expect(lines).toHaveLength(variants.length);
    const labels = lines.map((line) => line.querySelector('small')?.textContent);
    expect(labels).toEqual([
      undefined,
      'Classic',
      '{unparsed',
      undefined,
      undefined,
      (ar ? 'المقاس' : 'Size') + ' S · Blue · Home',
      (ar ? 'المقاس' : 'Size') + ' M · Away',
      'Green',
      'Red',
      undefined,
      undefined,
    ]);
    expect(field(method)).toHaveTextContent(ar ? 'الدفع عند الاستلام' : 'Cash on Delivery');
    if (!ar) expect(field('Pay on delivery')).toHaveTextContent('450.00 LYD');
    for (const [type, en, arabic] of [
      ['cash_deposit', 'Advance cash payment', 'دفعة نقدية مسبقة'],
      ['gift', 'Gift card', 'بطاقة هدية'],
      ['libyan_bank_card', 'Libyan bank card', 'بطاقة مصرفية ليبية'],
      ['online', 'Online payment', 'الدفع الإلكتروني'],
    ]) {
      responses.order.payment_method = type;
      await poll(30000);
      expect(field(method)).toHaveTextContent(ar ? arabic : en);
      expect(screen.queryByRole('spinbutton')).toBeNull();
      expect(screen.queryByRole('button', { name: /Retry Payment|أعد محاولة الدفع/ })).toBeNull();
    }
  },
);

test.each([false, true])(
  'international quote reload resolves to the verified order, without premature domestic transfer (account %s)',
  async (account) => {
    const { responses } = transport();
    if (account) auth.user = { id: 'buyer', email };
    else await savePrivateSession('shababuna-order-access:' + number, 'order-link');
    Object.assign(responses.order, { shipping_quote_required: true, payment_method: 'pending' });
    let offer;
    responses.quote = (request) => {
      offer = request;
      Object.assign(responses.order, { shipping_quote_required: false, payment_method: 'online' });
      return Response.json({
        number,
        currency: 'USD',
        history: [],
        payable: true,
        bankAvailable: false,
      });
    };
    render(page());
    await screen.findByText('Online payment');
    expect(offer).toMatchObject({
      action: 'read',
      number,
      accountId: account ? 'buyer' : null,
      accessToken: account ? '' : 'verified-guest-link',
    });
    expect(screen.queryByText(bank.account)).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
  },
);

test('retrying an unavailable guest detail does not create an order or initiate bank transfer', async () => {
  const { responses } = transport();
  await savePrivateSession('shababuna-order-access:' + number, 'order-link');
  const normal = responses.guest;
  responses.guest = () => new Response(null, { status: 503 });
  render(page());
  await screen.findByText(/Order details are temporarily unavailable/);
  responses.guest = normal;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText(/Bank transfer instructions will be provided separately/);
  expect(screen.queryByRole('spinbutton')).toBeNull();
});

test('a newer verification response takes precedence over a slow original at the same route', async () => {
  const { responses } = transport();
  auth.user = { id: 'buyer', email };
  let settle;
  const earlier = new Promise((resolve) => {
    settle = resolve;
  });
  const accepted = responses.account;
  responses.account = vi.fn(accepted).mockReturnValueOnce(earlier);
  // The development app mounts effects twice in StrictMode.
  render(<StrictMode>{page()}</StrictMode>);
  await screen.findByText('R-551');
  expect(responses.account).toHaveBeenCalledTimes(2);
  await act(async () => settle(Response.json({ orders: [] })));
  expect(screen.getByText('R-551')).toBeVisible();
});

test('an incomplete order link cannot open payment', async () => {
  const { request } = transport();
  render(page(''));
  await screen.findByText(/do not have permission/);
  expect(request).not.toHaveBeenCalled();
});

test('a malformed order lookup result shows recovery without inviting payment', async () => {
  auth.user = { id: 'buyer' };
  vi.spyOn(orders, 'getOrderDetails').mockResolvedValue({ order: null });
  render(page());
  expect(await screen.findByRole('alert')).toHaveTextContent(/temporarily unavailable/);
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  expect(screen.queryByRole('spinbutton')).toBeNull();
});

test('online retry stays separate from bank transfer and offers provider-specific and uncertain results before navigating', async () => {
  const { responses } = transport();
  await savePrivateSession('shababuna-order-access:' + number, 'order-link');
  Object.assign(responses.order, {
    payment_method: 'online',
    payment_status: 'pending',
    order_status: 'received',
    amount_due_now: 0,
  });
  const results = ['payment_provider_not_connected', 'offline', 'ok'];
  const retries = [];
  responses.retry = (body) => {
    retries.push(body);
    const next = results.shift();
    return next === 'ok'
      ? Response.json({ url: '#isolated-test-checkout' })
      : Response.json({ error: next }, { status: 503 });
  };
  render(page());
  const button = await screen.findByRole('button', { name: /Pay Now/ });
  expect(screen.queryByText(bank.account)).toBeNull();
  fireEvent.click(button);
  expect(button).toBeDisabled();
  await screen.findByText(/Online payment is temporarily unavailable/);
  fireEvent.click(button);
  await screen.findByText(/Payment could not be started/);
  fireEvent.click(button);
  await screen.findByText(/Secure checkout is opening/);
  await waitFor(() => expect(location.hash).toBe('#isolated-test-checkout'));
  history.replaceState({}, '', location.pathname);
  expect(retries).toEqual(
    Array(3).fill({ orderNumber: number, accessToken: 'verified-guest-link' }),
  );
});

test('older detail records use canonical amounts, absent or malformed fields never enable an unintended payment', async () => {
  const legacy = {
    orderNumber: number,
    paymentMethod: 'cash',
    amountPaid: 30,
    outstandingBalance: 90,
    amountDueNow: 20,
    subtotal: 100,
    shippingTotal: 20,
    total: 120,
    currency: 'USD',
    items: [{ name: 'Legacy', quantity: 2, unitPrice: 50, lineTotal: 100 }, {}],
  };
  auth.user = { id: 'buyer' };
  const details = vi
    .spyOn(orders, 'getOrderDetails')
    .mockResolvedValue({ state: 'success', order: legacy });
  render(page());
  await screen.findByText('Legacy');
  for (const [label, expected] of [
    ['Due now', '20.00 USD'],
    ['Paid', '30.00 USD'],
    ['Outstanding balance', '90.00 USD'],
    ['Subtotal', '100.00'],
    ['Shipping', '20.00'],
    ['Total', '120.00'],
  ])
    expect(field(label)).toHaveTextContent(expected);
  expect(screen.getByText(/2 × 50.00/)).toBeVisible();
  for (const partial of [
    {},
    { orderNumber: number, paymentMethod: 'online' },
    { orderNumber: number, paymentMethod: 'online', paymentStatus: 'pending' },
    {
      orderNumber: number,
      paymentMethod: 'online',
      paymentStatus: 'pending',
      orderStatus: 'received',
    },
  ]) {
    details.mockResolvedValue({ state: 'success', order: partial });
    await poll(30000);
    expect(screen.queryByText('Legacy')).toBeNull();
    expect(screen.queryByRole('button', { name: /Pay Now/ })).toBeNull();
    expect(field('Outstanding balance')).toHaveTextContent('0.00');
  }
});
