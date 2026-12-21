import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/config';
import { LanguageProvider } from '../../src/context/LanguageContext';
import BankTransfer from '../../src/components/account/BankTransfer';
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
  { bank: null },
  { bank: { ...order.bank, account: '' } },
  { bank: { ...order.bank, currency: 'USD' } },
  { bank: { ...order.bank, deadline: 'invalid' } },
])('withholds payment details and submission for invalid or closed order %#', (changes) => {
  const { container } = bankForm(changes);
  expect(container).toBeEmptyDOMElement();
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
