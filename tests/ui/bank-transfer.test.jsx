import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/config';
import { LanguageProvider } from '../../src/context/LanguageContext';
import BankTransfer from '../../src/components/account/BankTransfer';
import ReceiptUpload from '../../src/components/account/ReceiptUpload';
import BagOptions from '../../src/components/shop/BagOptions';

const state = vi.hoisted(() => ({}));
vi.mock('../../src/context/CartContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useCart: () => state.cart,
}));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => state.catalog }));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ format: (price) => price + ' LYD' }),
}));
vi.mock('../../src/hooks/useWishlist', () => ({ useWishlist: () => state.wishlist }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

const order = {
  orderNumber: 'SHB-20261220-0000123',
  paymentMethod: 'bank_transfer',
  orderStatus: 'confirmed',
  displayCurrency: 'LYD',
  displayTotal: 100,
  displayAmountPaid: 20,
  displayAmountDueNow: 30,
  bank: {
    currency: 'LYD',
    bank: 'Sample bank',
    account: 'Sample account',
    beneficiary: 'Shop',
    deadline: '2099-01-01T00:00:00Z',
    reference: 'Use order number',
    instructions: 'Transfer in LYD',
  },
  transfer_receipts: [
    { minor: 500, status: 'pending' },
    { minor: 2000, status: 'approved' },
    { minor: 1000, status: 'rejected', note: 'Photo unreadable' },
  ],
};
function bankForm(changes = {}, accountId = null) {
  const refresh = vi.fn(async () => {});
  const request = vi.fn();
  // Exercise fetch fallback where upload progress events are unavailable.
  vi.stubGlobal('XMLHttpRequest', undefined);
  vi.stubGlobal('fetch', request);
  const image = { width: 1, height: 1, close: vi.fn() };
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => image),
  );
  const context = {
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: () => ({ data: new Uint8ClampedArray([20, 30, 40, 255]) }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  const view = render(
    <BankTransfer
      order={{ ...order, ...changes }}
      accountId={accountId}
      accessToken="order-token"
      refresh={refresh}
    />,
    { wrapper: LanguageProvider },
  );
  return { request, refresh, image, context, ...view };
}

test.each(['en', 'ar'])(
  'a released transfer shows the exact payable amount and only copies requested fields (%s)',
  async (lang) => {
    localStorage.setItem(STORAGE_KEYS.language, lang);
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const account = 'LY00 ' + '0'.repeat(21);
    const bank = {
      ...order.bank,
      beneficiary: lang === 'en' ? undefined : 'Private Holder',
      account,
      identifier: 'Hidden ID',
    };
    const { request } = bankForm({ bank });
    expect(document.body.textContent).not.toMatch(/Beneficiary|المستفيد|Private Holder|Hidden ID/);
    expect(screen.getByText('25.00')).toBeVisible();
    expect(screen.getByText('LYD')).toBeVisible();
    expect(screen.getByText(account)).toHaveAttribute('dir', 'ltr');
    expect(writeText).not.toHaveBeenCalled();
    const copyIban = screen.getByRole('button', { name: lang === 'en' ? 'Copy IBAN' : 'نسخ IBAN' });
    fireEvent.click(copyIban);
    await screen.findByText(lang === 'en' ? 'Copied' : 'تم النسخ');
    expect(writeText).toHaveBeenCalledExactlyOnceWith(account.replace(' ', ''));
    fireEvent.blur(copyIban);
    expect(copyIban).toHaveTextContent(lang === 'en' ? 'Copy' : 'نسخ');
    fireEvent.click(
      screen.getByRole('button', {
        name: lang === 'en' ? 'Copy Transfer reference' : 'نسخ مرجع الحوالة',
      }),
    );
    await screen.findByText(lang === 'en' ? 'Copy manually' : 'انسخ يدوياً');
    expect(writeText).toHaveBeenLastCalledWith(order.orderNumber);
    fireEvent.click(
      screen.getByRole('button', {
        name: lang === 'en' ? 'Copy Transfer amount' : 'نسخ مبلغ الحوالة',
      }),
    );
    await screen.findByText(lang === 'en' ? 'Copied' : 'تم النسخ');
    expect(writeText).toHaveBeenLastCalledWith('25.00');
    expect(request).not.toHaveBeenCalled();
    expect(JSON.stringify([sessionStorage, localStorage])).not.toMatch(
      /Private Holder|Hidden ID|LY00/,
    );
  },
);

// jsdom does not update native file validity on change. Dispatch submit explicitly.
function selectReceipt(type = 'image/png') {
  const file = new File(['private metadata'], 'private.png', { type });
  fireEvent.change(screen.getByLabelText(/Receipt photo|صورة الإيصال/), {
    target: { files: [file] },
  });
}

test.each([
  { orderStatus: 'cancelled' },
  { orderStatus: 'completed' },
  { paymentMethod: 'cash' },
  { orderNumber: '' },
  { shippingQuoteRequired: true },
  { bank: { ...order.bank, instructions: '   ' } },
  { bank: { ...order.bank, beneficiary: [] } },
  { displayCurrency: 'EUR', bank: { ...order.bank, currency: 'EUR' } },
  { bank: null },
  { bank: { ...order.bank, account: '' } },
  { bank: { ...order.bank, currency: 'USD' } },
  { bank: { ...order.bank, deadline: 'invalid' } },
])('withholds payment details and submission for invalid or closed order %#', (changes) => {
  const { container } = bankForm(changes);
  expect(container).toBeEmptyDOMElement();
});

test.each([
  [
    'en',
    'Your order has been received. Bank transfer instructions will be provided separately.',
    'Reservation expires',
  ],
  ['ar', 'تم استلام طلبك. سيتم تزويدك ببيانات التحويل المصرفي.', 'انتهاء الحجز'],
])(
  'pending instructions protect the destination and payment controls in %s',
  (language, text, expiration) => {
    localStorage.setItem(STORAGE_KEYS.language, language);
    const { rerender, refresh } = bankForm({
      bankPending: true,
      bankReference: 'R-123',
      bankDeadline: order.bank.deadline,
      transfer_receipts: undefined,
    });
    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(screen.getByText('R-123')).toBeVisible();
    expect(screen.getByText(new RegExp(expiration))).toBeVisible();
    expect(screen.queryByText(order.bank.account)).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    rerender(
      <BankTransfer
        order={{ ...order, bank: null, bankStatus: 'AWAITING_BANK_INSTRUCTIONS' }}
        accountId={null}
        accessToken="token"
        refresh={refresh}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(screen.getByText(order.orderNumber)).toBeVisible();
    expect(screen.queryByText(new RegExp(expiration))).toBeNull();
    const reviewedAt = '2026-12-20T01:02:03Z';
    rerender(
      <BankTransfer
        order={{
          ...order,
          bank: { ...order.bank, identifier: 'ID-123' },
          bankStatus: 'PAYMENT_REJECTED',
          bankReference: 'R-123',
          displayOutstandingBalance: 40,
          transfer_receipts: [{ status: 'rejected', minor: 500, reviewedAt, note: 'Unreadable' }],
        }}
        accountId={null}
        accessToken="token"
        refresh={refresh}
      />,
    );
    expect(screen.getByText('ID-123')).toBeVisible();
    expect(screen.getByText('R-123')).toBeVisible();
    expect(screen.getByText(order.bank.account)).toBeVisible();
    expect(screen.getByText(/Unreadable/).querySelector('time')).toHaveAttribute(
      'datetime',
      reviewedAt,
    );
    expect(screen.getByRole('spinbutton')).toHaveAttribute('max', '40.00');
  },
);

test.each([
  { bankStatus: 'FULLY_PAID' },
  { paymentStatus: 'paid' },
  { bankStatus: 'REFUNDED' },
  { bankStatus: 'PARTIALLY_REFUNDED' },
  { bankStatus: 'CANCELLED' },
  { bankPending: true, paymentStatus: 'cancelled' },
  { centerVisionSynced: false },
])(
  'closed payment, refund and stale snapshots preserve history without new payment %#',
  (changes) => {
    bankForm(changes);
    expect(screen.getByText(/Photo unreadable/)).toBeVisible();
    expect(screen.queryByText(order.bank.account)).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.queryByText(/Bank transfer instructions will be provided/)).toBeNull();
  },
);

test('a cancelled reservation can show the authoritative expiry with no bank configured', () => {
  bankForm({
    orderStatus: 'cancelled',
    bankStatus: 'PAYMENT_EXPIRED',
    bank: null,
    displayOutstandingBalance: 0,
  });
  expect(screen.getByText(/transfer deadline has passed/)).toBeVisible();
  expect(screen.queryByRole('spinbutton')).toBeNull();
});

test.each(['FULLY_PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'])(
  'a closed %s order retains reviewed transfer history without exposing a destination',
  (bankStatus) => {
    const reviewedAt = '2026-12-20T01:02:03Z';
    bankForm({
      orderStatus: 'completed',
      bankStatus,
      bank: null,
      transfer_receipts: [{ status: 'approved', minor: 45000, reviewedAt, note: 'Reviewed' }],
    });
    expect(screen.getByText('450.00 LYD')).toBeVisible();
    expect(screen.getByText(/Approved .* Reviewed/).querySelector('time')).toHaveAttribute(
      'datetime',
      reviewedAt,
    );
    expect(screen.queryByText(order.bank.account)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  },
);

test.each([false, true])(
  'an open page stops offering payment at the deadline, even for a long reservation (%s)',
  (awaiting) => {
    vi.useFakeTimers();
    const delay = 2147483647 + 1234;
    const deadline = new Date(Date.now() + delay).toISOString();
    bankForm({ bank: { ...order.bank, deadline }, bankPending: awaiting, bankDeadline: deadline });
    act(() => vi.advanceTimersByTime(delay - 1));
    if (awaiting) expect(screen.getByText(/Reservation expires/)).toBeVisible();
    else expect(screen.getByRole('spinbutton')).toBeEnabled();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText(/transfer deadline has passed/)).toBeVisible();
    expect(screen.queryByText(order.bank.account)).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
  },
);

test.each([true, false])(
  'blocked session storage only permits a receipt with a verified guest link (%s)',
  async (linked) => {
    const { refresh, request, rerender } = bankForm();
    rerender(
      <BankTransfer
        order={order}
        refresh={refresh}
        accessToken={linked ? 'linked' : ''}
        accountId={null}
      />,
    );
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    request.mockResolvedValue(Response.json({ ok: true }));
    refresh.mockRejectedValue(new Error('offline'));
    selectReceipt();
    fireEvent.submit(screen.getByRole('button').form);
    if (linked) {
      await screen.findByText(/Receipt received for review. Refresh/);
      expect(refresh).toHaveBeenCalledOnce();
      const body = JSON.parse(request.mock.calls[0][1].body);
      expect(body.accessToken).toBe('linked');
      expect(body).not.toHaveProperty('guestContext');
    } else {
      await screen.findByText(/Upload not confirmed/);
      expect(request).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    }
  },
);

test('only the latest local photo is previewed and submitted, clearing a choice removes it', async () => {
  const { request, context, image } = bankForm();
  let finish;
  const first = { width: 20, height: 10, close: vi.fn() };
  createImageBitmap.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  selectReceipt('image/jpeg');
  selectReceipt('image/webp');
  const summary = await screen.findByText('Preview receipt');
  await waitFor(() => expect(summary.closest('details')).not.toHaveAttribute('hidden'));
  fireEvent.click(summary);
  expect(screen.getByRole('img', { name: 'Preview receipt' })).toHaveAttribute('width', '1');
  await act(async () => finish(first));
  expect(first.close).toHaveBeenCalledOnce();
  expect(context.drawImage).toHaveBeenCalledOnce();
  expect(context.drawImage).toHaveBeenCalledWith(image, 0, 0, 1, 1);
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  fireEvent.change(screen.getByLabelText(/Receipt photo/), { target: { files: [] } });
  expect(summary.closest('details')).toHaveAttribute('hidden');
  fireEvent.submit(screen.getByRole('spinbutton').form);
  expect(request).not.toHaveBeenCalled();
});

test('cancelling while a phone image is decoding prevents network transfer and permits retry', async () => {
  const { request, image } = bankForm();
  let finish;
  createImageBitmap.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  selectReceipt();
  fireEvent.submit(screen.getByRole('spinbutton').form);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () => finish(image));
  expect(screen.getByText(/Upload stopped/)).toBeVisible();
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValue(Response.json({ ok: true }));
  fireEvent.submit(screen.getByRole('spinbutton').form);
  await screen.findByText(/balance changes only after approval/);
  expect(request).toHaveBeenCalledOnce();
});

test('switching orders as the bitmap is released cannot attach the old preview to a new order', async () => {
  const { request, image, refresh, rerender } = bankForm();
  image.close.mockImplementationOnce(() =>
    rerender(
      <BankTransfer
        order={{ ...order, orderNumber: 'SHB-20261220-0000124' }}
        accountId={null}
        accessToken="other-order-token"
        refresh={refresh}
      />,
    ),
  );
  await act(async () => selectReceipt());
  expect(screen.getByText('SHB-20261220-0000124')).toBeVisible();
  expect(screen.getByText('Preview receipt').closest('details')).toHaveAttribute('hidden');
  expect(screen.getByRole('button')).toBeDisabled();
  expect(request).not.toHaveBeenCalled();
});

test('gift funding shares the private upload lifecycle without a mutable amount', async () => {
  const { rerender } = bankForm();
  const onUpload = vi.fn(async () => {});
  const onBusyChange = vi.fn();
  const props = {
    onUpload,
    onBusyChange,
    buttonClassName: 'gc-submit',
    successMessage: 'Submitted for review',
  };
  rerender(<ReceiptUpload {...props} disabled />);
  expect(screen.queryByRole('spinbutton')).toBeNull();
  expect(screen.getByRole('button')).toBeDisabled();
  fireEvent.submit(screen.getByRole('button').form);
  expect(onUpload).not.toHaveBeenCalled();
  rerender(<ReceiptUpload {...props} />);
  selectReceipt();
  fireEvent.submit(screen.getByRole('button').form);
  await screen.findByText('Submitted for review');
  expect(onUpload).toHaveBeenCalledWith(
    btoa(String.fromCharCode(0, 1, 0, 1, 20, 30, 40)),
    expect.objectContaining({ report: expect.any(Function) }),
    0,
  );
  expect(onBusyChange.mock.calls).toEqual([[true], [false]]);
});

test('after the deposit deadline, unpaid deposits require assistance', () => {
  bankForm({ bank: { ...order.bank, deadline: '2000-01-01T00:00:00Z' } });
  expect(screen.getByText(/transfer deadline has passed/)).toBeVisible();
  expect(screen.queryByText(order.bank.account)).toBeNull();
  expect(screen.queryByRole('spinbutton')).toBeNull();
});

test('after deposit was paid the buyer can transfer just the remaining balance', () => {
  bankForm({ displayAmountDueNow: 0, bank: { ...order.bank, deadline: '2000-01-01T00:00:00Z' } });
  expect(screen.queryByText('Pay by')).toBeNull();
  expect(screen.getByRole('spinbutton')).toHaveValue(75);
});

test('fully covered balance retains review history without inviting another payment', () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  bankForm({ displayAmountPaid: 95 });
  expect(screen.getByRole('heading', { name: 'حوالة مصرفية' })).toBeVisible();
  expect(screen.getByText(/قيد المراجعة/)).toBeVisible();
  expect(screen.getByText(/معتمد/)).toBeVisible();
  expect(screen.getByText(/مرفوض/)).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText(order.bank.account)).toBeNull();
});

test('transfer limits count pending receipts once and exclude rejected receipts', () => {
  const { request } = bankForm();
  expect(screen.getByText(order.orderNumber)).toBeVisible();
  expect(screen.getByText(/Tripoli/)).toBeVisible();
  expect(screen.getByText(/Rejected .*Photo unreadable/)).toBeVisible();
  const amount = screen.getByRole('spinbutton');
  expect(amount).toHaveValue(25);
  expect(amount).toHaveAttribute('max', '75.00');
  expect(screen.getByRole('button')).toBeDisabled();
  fireEvent.submit(amount.form);
  selectReceipt();
  for (const value of ['0', '-1', '1.001', '75.01', '1e1', '']) {
    fireEvent.change(amount, { target: { value } });
    // Bypass browser constraints to exercise the application's own validation.
    fireEvent.submit(amount.form);
    expect(screen.getByRole('status')).toHaveTextContent('Check the amount transferred.');
  }
  expect(request).not.toHaveBeenCalled();
});

test('guest submits only RGB pixels and integer minor units once, then refreshes for review', async () => {
  const { request, image, context, refresh } = bankForm();
  request.mockResolvedValue(Response.json({ ok: true }));
  const amount = screen.getByRole('spinbutton');
  fireEvent.change(amount, { target: { value: '73.19' } });
  selectReceipt();
  fireEvent.submit(amount.form);
  fireEvent.submit(amount.form);
  await screen.findByText(/balance changes only after approval/);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, options] = request.mock.calls[0];
  expect(url).toBe('/api/bank-receipt');
  expect(options).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
  });
  const guestContext = sessionStorage.getItem('shababuna-checkout-context');
  expect(guestContext).toBeTruthy();
  expect(JSON.parse(options.body)).toEqual({
    number: order.orderNumber,
    minor: 7319,
    currency: 'LYD',
    guestContext,
    accessToken: 'order-token',
    accountId: null,
    pixels: btoa(String.fromCharCode(0, 1, 0, 1, 20, 30, 40)),
  });
  expect(context.fillRect).toHaveBeenCalledWith(0, 0, 1, 1);
  expect(image.close).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.getByRole('button')).toBeDisabled();
});

test('wide photos are downscaled before sending and encoded without alpha or original metadata', async () => {
  const { request, image, context } = bankForm();
  image.width = 3600;
  image.height = 4;
  context.getImageData = () => ({ data: new Uint8ClampedArray(1800 * 2 * 4) });
  request.mockResolvedValue(Response.json({ ok: true }));
  selectReceipt('image/webp');
  fireEvent.submit(screen.getByRole('button').form);
  await screen.findByText(/balance changes only after approval/);
  expect(context.drawImage).toHaveBeenCalledWith(image, 0, 0, 1800, 2);
  const bytes = atob(JSON.parse(request.mock.calls[0][1].body).pixels);
  expect(bytes.slice(0, 4)).toBe(String.fromCharCode(7, 8, 0, 2));
  expect(bytes).toHaveLength(4 + 1800 * 2 * 3);
  expect(image.close).toHaveBeenCalledOnce();
});

test('rejects unsupported files and oversized decoded images locally, releasing the bitmap', async () => {
  const { request, image, refresh } = bankForm();
  selectReceipt('application/pdf');
  fireEvent.submit(screen.getByRole('button').form);
  await screen.findByText(/Upload not confirmed/);
  expect(createImageBitmap).not.toHaveBeenCalled();
  image.width = 10000;
  image.height = 10000;
  selectReceipt();
  fireEvent.submit(screen.getByRole('button').form);
  await screen.findByText(/Upload not confirmed/);
  expect(image.close).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

function waitForAbort(url, { signal }) {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  });
}

test('account upload can be cancelled and retried, with distinct conflict and failure messages', async () => {
  const { request, refresh } = bankForm({}, 'buyer');
  request
    .mockImplementationOnce(waitForAbort)
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ok: false }));
  selectReceipt();
  fireEvent.submit(screen.getByRole('button').form);
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  const body = JSON.parse(request.mock.calls[0][1].body);
  expect(body.accountId).toBe('buyer');
  expect(body).not.toHaveProperty('guestContext');
  expect(screen.getByRole('spinbutton')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await screen.findByText(/Upload stopped/);
  fireEvent.submit(screen.getByRole('button').form);
  await screen.findByText(/whether this receipt was already used/);
  fireEvent.submit(screen.getByRole('button').form);
  await screen.findByText(/Upload not confirmed/);
  expect(request).toHaveBeenCalledTimes(3);
  expect(refresh).not.toHaveBeenCalled();
});

test('Arabic customers get review confirmation, including when the server deduplicates a receipt', async () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  const { request, refresh } = bankForm();
  request.mockResolvedValue(Response.json({ ok: true, duplicate: true }));
  selectReceipt('image/jpeg');
  const button = screen.getByRole('button', { name: 'إرسال الإيصال للمراجعة' });
  expect(button).toBeEnabled();
  fireEvent.submit(button.form);
  await screen.findByText(/استلمنا الإيصال للمراجعة/);
  expect(refresh).toHaveBeenCalledOnce();
});

test('leaving the order aborts an in-flight request without refreshing a different order', async () => {
  const { request, refresh, unmount } = bankForm();
  request.mockImplementationOnce(waitForAbort);
  selectReceipt();
  fireEvent.submit(screen.getByRole('button').form);
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  const { signal } = request.mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  unmount();
  expect(signal.aborted).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
});

test('bounded progress, cancellation, uncertain delivery and successful retry use the same order and image', async () => {
  const { request, refresh } = bankForm({}, 'buyer');
  const sent = [];
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      upload = {};
      headers = {};
      open(method, url) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(key, value) {
        this.headers[key] = value;
      }
      send(body) {
        this.body = body;
        sent.push(this);
      }
      abort() {
        this.aborted = true;
        this.onabort();
        this.onloadend();
      }
      finish(status, text) {
        this.status = status;
        this.responseText = text;
        this.onload();
        this.onloadend();
      }
    },
  );
  selectReceipt();
  async function send() {
    const before = sent.length;
    fireEvent.submit(screen.getByRole('spinbutton').form);
    await waitFor(() => expect(sent).toHaveLength(before + 1));
    return sent.at(-1);
  }
  const first = await send();
  expect(first).toMatchObject({
    method: 'POST',
    url: '/api/bank-receipt',
    timeout: 90000,
    headers: { 'Content-Type': 'application/json' },
  });
  expect(JSON.parse(first.body)).toMatchObject({
    accountId: 'buyer',
    number: order.orderNumber,
    minor: 2500,
  });
  const progress = screen.getByRole('progressbar', { name: 'Upload progress' });
  act(() => first.upload.onprogress({ lengthComputable: false, loaded: 4, total: 10 }));
  act(() => first.upload.onprogress({ lengthComputable: true, loaded: 0, total: 0 }));
  expect(progress.value).toBe(0);
  act(() => first.upload.onprogress({ lengthComputable: true, loaded: 2, total: 3 }));
  expect(progress.value).toBe(67);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await screen.findByText(/Upload stopped/);
  expect(first.aborted).toBe(true);
  for (const failure of ['onerror', 'ontimeout', 0, 503, 409]) {
    const attempt = await send();
    expect(attempt.body).toBe(first.body);
    await act(async () => {
      if (typeof failure === 'string') {
        attempt[failure]();
        attempt.onloadend();
      } else attempt.finish(failure, '');
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      failure === 409 ? /receipt was already used/ : /Upload not confirmed/,
    );
    expect(refresh).not.toHaveBeenCalled();
  }
  const final = await send();
  await act(async () => final.finish(200, '{"ok":true}'));
  expect(screen.getByRole('status')).toHaveTextContent(/after approval/);
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

const variant = {
  sku: 'BLUE-L',
  size: 'L',
  color: 'blue',
  unitPrice: 18,
  stock: 3,
  inventoryTracking: true,
  readyToShip: true,
};
function bag({ line = {}, product = {}, enabled = true, saved = false } = {}) {
  const item = {
    id: 'shirt',
    type: 'product',
    key: 'product:shirt:black-M-retail',
    slug: 'shirt',
    sku: 'BLACK-M',
    color: 'black',
    size: 'M',
    price: 12,
    purchaseMode: 'retail',
    quantity: 2,
    lineId: 'old',
    ...line,
  };
  const other = {
    ...item,
    key: 'product:shirt:blue-S-retail',
    sku: 'BLUE-S',
    size: 'S',
    color: 'blue',
    lineId: 'other',
  };
  const catalogProduct = {
    id: 'shirt',
    sku: 'SHIRT',
    slug: 'shirt',
    price: 12,
    status: 'active',
    image: '/verified.jpg',
    mediaStatus: 'approved',
    colors: [{ key: 'blue', name: { en: 'Blue', ar: 'أزرق' } }],
    variants: [variant],
    ...product,
  };
  state.cart = { items: [item, other], replaceItems: vi.fn(), removeItem: vi.fn() };
  state.catalog = {
    getProduct: () => (product === null ? null : catalogProduct),
    capabilities: { cart: enabled },
  };
  state.wishlist = { has: vi.fn(() => saved), toggle: vi.fn() };
  const view = render(<BagOptions item={item} />, { wrapper: LanguageProvider });
  return { item, other, catalogProduct, ...state.cart, ...view };
}

test('bag replacement excludes unavailable, duplicate, non-retail and understocked choices', () => {
  const invalid = [
    { sku: null },
    { sku: 'BLACK-M', color: 'black', size: 'M' },
    { sku: 'BLUE-S', size: 'S' },
    { sku: 'DUPLICATE-KEY', size: 'S' },
    { sku: 'QUOTE', quoteOnly: true },
    { sku: 'DISPLAY', displayOnly: true },
    { sku: 'FREE', unitPrice: 0 },
    { sku: 'SHORT', stock: 1 },
    { sku: 'DISABLED', active: false },
  ].map((change) => ({ ...variant, ...change }));
  const { item, other, replaceItems } = bag({ product: { variants: [variant, ...invalid] } });
  fireEvent.click(screen.getByText('Change size or color'));
  const select = screen.getByRole('combobox', { name: 'Size and color' });
  expect(Array.from(select.options, (o) => o.textContent)).toEqual([
    'Choose an option',
    'Blue · L · 18 LYD',
  ]);
  const button = screen.getByRole('button', { name: 'Update bag' });
  expect(button).toBeDisabled();
  fireEvent.change(select, { target: { value: variant.sku } });
  fireEvent.click(button);
  expect(replaceItems).toHaveBeenCalledOnce();
  const [changed, unchanged] = replaceItems.mock.calls[0][0];
  expect(changed).toMatchObject({
    key: 'product:shirt:blue-L-retail',
    size: 'L',
    color: 'blue',
    sku: variant.sku,
    price: 18,
    quantity: 2,
    readyToShip: true,
    maxStock: 3,
    unavailable: false,
  });
  expect(changed.lineId).not.toEqual(item.lineId);
  expect(changed.lineId).toBeTruthy();
  expect(new Date(changed.updatedAt).toISOString()).toEqual(changed.updatedAt);
  expect(unchanged).toBe(other);
  expect(item.sku).toBe('BLACK-M');
});

test('bag rejects a stale selection after stock changes', () => {
  const { item, replaceItems, catalogProduct, rerender } = bag();
  fireEvent.click(screen.getByText('Change size or color'));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: variant.sku } });
  catalogProduct.variants = [
    { ...variant, stock: 0 },
    { ...variant, sku: 'BLUE-XL', size: 'XL' },
  ];
  rerender(<BagOptions item={item} />);
  expect(screen.getByRole('combobox')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Update bag' })).toBeDisabled();
  expect(replaceItems).not.toHaveBeenCalled();
});

test('wholesale changes respect minimums and show preorder price and reservation in Arabic', () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  const { replaceItems } = bag({
    line: { purchaseMode: 'wholesale' },
    product: {
      wholesaleAvailable: true,
      reservationAvailable: true,
      variants: [
        { ...variant, sku: 'BULK', wholesalePrice: 6, wholesaleMin: 3 },
        {
          ...variant,
          sku: 'PRE',
          size: 'OS',
          inventoryTracking: false,
          availabilityState: 'preorder',
          stock: 0,
          wholesalePrice: 9,
          wholesaleMin: 2,
        },
        variant,
      ],
    },
  });
  fireEvent.click(screen.getByText('تغيير المقاس أو اللون'));
  const select = screen.getByRole('combobox', { name: 'المقاس واللون' });
  expect(Array.from(select.options, (o) => o.textContent)).toEqual([
    'اختر البديل',
    'أزرق · 9 LYD · حجز',
  ]);
  fireEvent.change(select, { target: { value: 'PRE' } });
  fireEvent.click(screen.getByRole('button', { name: 'تحديث السلة' }));
  expect(replaceItems.mock.calls[0][0][0]).toMatchObject({
    price: 9,
    minQuantity: 2,
    quantity: 2,
    purchaseMode: 'wholesale',
    reservationAvailable: true,
  });
});

test.each([true, false])(
  'save for later removes only this line and preserves existing wishlist membership (%s)',
  (saved) => {
    const { removeItem, item } = bag({ enabled: false, saved });
    expect(screen.queryByText('Change size or color')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save for later' }));
    expect(state.wishlist.has).toHaveBeenCalledWith(item.id);
    expect(state.wishlist.toggle).toHaveBeenCalledTimes(saved ? 0 : 1);
    if (!saved) expect(state.wishlist.toggle).toHaveBeenCalledWith(item.id);
    expect(removeItem).toHaveBeenCalledWith(item.key);
  },
);

test.each([
  { line: { type: 'gift' } },
  { line: { configuration: {} } },
  { line: { designId: 'custom' } },
  { product: null },
  { product: { legacyLha: true } },
])('no bag actions on unsupported, protected, or missing items %#', (options) => {
  expect(bag(options).container).toBeEmptyDOMElement();
});
