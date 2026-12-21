import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogProvider } from '../../src/context/CatalogContext';
import CheckoutPage from '../../src/pages/CheckoutPage';
import CheckoutStatusPage from '../../src/pages/CheckoutStatusPage';
import { readPrivateSession } from '../../src/services/privateSession';
import {
  pendingCheckout,
  prepareCheckout,
  rememberCheckout,
} from '../../src/services/checkoutRecovery';
import { reportClientError } from '../../src/services/telemetry';
import { listAddresses } from '../../src/services/account/addressService';
import { isPaymentMethodConfigured, createCheckoutSession } from '../../src/utils/payments';

let cart, commerce, auth, language, flags, requests, verification, intake, preview, unexpected;
const number = 'SHB-20261221-0000001';
const email = 'customer@example.invalid';
const reference = 'TEST-REF-0001';
const account = { id: 'shopper', email };
const address = {
  id: 'domestic',
  first_name: 'Test',
  last_name: 'Customer',
  phone: '+218910000000',
  is_default: true,
  address_line_1: 'Example street',
  address_line_2: 'Entrance 2',
  city: 'Tripoli',
  country: 'LY',
};
const reservation = { readyToShip: false, reservationAvailable: true };
const wholesale = { purchaseMode: 'wholesale', deliveryProfile: 'custom' };
const configured = {
  bankCurrency: 'LYD',
  bankConfiguredKinds: ['ready', 'reservation', 'wholesale'],
};

vi.mock('../../src/context/CartContext', () => ({ useCart: () => cart }));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => commerce }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../src/context/LanguageContext', () => ({
  useLanguage: () => ({
    lang: language,
    t: {
      checkout: {
        title: 'Checkout',
        requiredError: 'Required',
        emailError: 'Check your email',
        termsError: 'Agree to terms',
        terms: 'I agree to',
      },
      nav: { terms: 'Terms' },
      cart: { continue: 'Shop' },
    },
    pick: (value) => (typeof value === 'string' ? value : value?.[language] || value?.en || ''),
  }),
}));
vi.mock('../../src/services/account/addressService', () => ({ listAddresses: vi.fn() }));
vi.mock('../../src/services/telemetry', () => ({ reportClientError: vi.fn() }));
vi.mock('../../src/utils/analytics', () => ({ trackEvent: vi.fn(), trackCommerceEvent: vi.fn() }));
vi.mock('../../src/utils/payments', () => ({
  isPaymentMethodConfigured: vi.fn(),
  createCheckoutSession: vi.fn(),
}));

const input = (name) => document.querySelector('input[autocomplete="' + name + '"]');
const radio = (value) => document.querySelector('input[value="' + value + '"]');
const change = (field, value) => fireEvent.change(field, { target: { value } });
const submit = () => fireEvent.submit(document.querySelector('.checkout-form'));
const button = () => document.querySelector('.checkout-submit');
const agree = () => fireEvent.click(document.querySelector('.field-check input'));
function fill() {
  change(input('email'), email);
  change(input('tel'), address.phone);
  change(input('given-name'), address.first_name);
  change(input('family-name'), address.last_name);
  change(input('address-line1'), address.address_line_1);
  change(input('address-line2'), address.address_line_2);
  change(input('address-level2'), address.city);
  agree();
}
function country(code) {
  fireEvent.click(document.querySelector('.country-picker-trigger'));
  const search = screen.getByRole('combobox');
  change(search, code);
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(commerce.setCountryCode).toHaveBeenLastCalledWith(code);
}
function order(overrides = {}) {
  return {
    order_number: number,
    customer_email: email,
    order_items: [{ sku: 'shirt-s', quantity: 1, unit_price: 100, line_total: 100 }],
    payment_method: 'bank_transfer',
    payment_status: 'pending',
    payment_plan: 'full',
    order_status: 'confirmed',
    bankPending: true,
    bankStatus: 'AWAITING_BANK_INSTRUCTIONS',
    bankReference: reference,
    bankDeadline: '2035-12-22T00:00:00Z',
    currency: 'USD',
    display_currency: 'LYD',
    subtotal: 100,
    total: 100,
    amount_due_now: 100,
    display_subtotal: 900,
    display_total: 900,
    display_amount_due_now: 900,
    display_remaining_balance: 0,
    delivery_profile: 'ready',
    shipping_quote_required: false,
    ...overrides,
  };
}
async function serve(path, init) {
  const body = init.body && JSON.parse(init.body);
  if (path === '/api/store-catalog')
    return Response.json({ ok: true, variants: [], policy: { version: 3 }, capabilities: flags });
  if (path === '/api/gift-card')
    return Response.json({
      ok: true,
      result: body.action === 'options' ? { redeeming: !!preview } : preview(body),
    });
  if (path === '/api/order-intake') {
    requests.push(body);
    return intake();
  }
  if (path === '/api/checkout-verification') return verification(body);
  unexpected.push(path);
  throw Error('Unexpected request');
}
function tree() {
  return (
    <MemoryRouter initialEntries={['/checkout']}>
      <CatalogProvider>
        <CheckoutPage />
      </CatalogProvider>
    </MemoryRouter>
  );
}
async function mount(line = {}, capabilities = {}) {
  Object.assign(cart.items[0], line);
  cart.subtotal = cart.items.reduce((sum, i) => sum + i.price * i.quantity, 0);
  Object.assign(flags, capabilities);
  const root = render(tree());
  await waitFor(() => expect(commerce.acceptPolicy).toHaveBeenCalled());
  return root;
}
async function confirmed() {
  await screen.findByText(language === 'en' ? 'Order received' : 'تم استلام طلبك');
  expect(screen.getByText(number)).toBeVisible();
  expect(reportClientError).not.toHaveBeenCalled();
}
function respond(row = order()) {
  intake.mockImplementation(async () =>
    Response.json({ ok: true, order: row, guestAccessToken: 'test-access' }),
  );
  verification.mockImplementation(async () =>
    Response.json({
      ok: true,
      orderNumber: number,
      orderStatus: row.order_status,
      paymentStatus: row.payment_status,
      method: row.payment_method,
      plan: row.payment_plan,
      quote: row.shipping_quote_required,
      bankPending: row.bankPending,
      bankStatus: row.bankStatus,
      bankReference: row.bankReference,
    }),
  );
}

beforeEach(() => {
  history.replaceState({}, '', '/checkout');
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(serve));
  language = 'en';
  auth = { user: null, loading: false };
  commerce = {
    currency: 'LYD',
    countryCode: 'LY',
    usdToLydRate: 9,
    rateReady: true,
    policyVersion: 3,
    convert: (value) => value * 9,
    setCountryCode: vi.fn(),
    acceptPolicy: vi.fn(),
  };
  cart = {
    hydrated: true,
    items: [
      {
        type: 'product',
        id: 'shirt',
        key: 'shirt-s',
        lineId: 'line',
        sku: 'shirt-s',
        quantity: 1,
        size: 'S',
        name: 'Test shirt',
        image: '/shirt.webp',
        price: 100,
        readyToShip: true,
      },
    ],
    settleCheckout: vi.fn(),
    hasPhysical: true,
    digitalOnly: false,
  };
  flags = {
    cart: true,
    checkout: true,
    internationalQuote: true,
    cod: true,
    bankTransfer: true,
    bankRequests: true,
    bankKinds: ['ready', 'reservation', 'wholesale', 'custom', 'gift'],
    bankCurrency: null,
    bankConfiguredKinds: [],
    channelRevision: 7,
  };
  requests = [];
  unexpected = [];
  preview = null;
  intake = vi.fn();
  verification = vi.fn();
  respond();
  listAddresses.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  history.replaceState({}, '', '/');
  expect(unexpected).toEqual([]);
});

describe('Domestic bank checkout', () => {
  it('accepts a guest request without bank details or a card provider and records only the verified order', async () => {
    await mount();
    expect(radio('cash')).toBeChecked();
    expect(screen.getByText('Checkout as guest')).toBeVisible();
    fireEvent.click(screen.getByText('Bank Transfer'));
    expect(radio('bank_transfer')).toBeChecked();
    expect(screen.getByText(/Wait for verified bank instructions/)).toBeVisible();
    expect(radio('half')).toBeNull();
    expect(button()).toHaveTextContent(/Confirm transfer order.*900.00/);
    fill();
    change(document.querySelector('textarea'), 'At the second door');
    fireEvent.click(document.querySelector('.checkbox input'));
    submit();
    submit();
    await confirmed();
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request).toMatchObject({
      email,
      accountId: null,
      policyVersion: 3,
      channelRevision: 7,
      currency: 'USD',
      paymentMethod: 'bank_transfer',
      shipping: {
        country: 'LY',
        notes: 'At the second door',
        emailUpdates: true,
        paymentPlan: 'full',
        displayCurrency: 'LYD',
        displayAmountDueNow: 900,
        displayRemainingBalance: 0,
      },
      items: [
        {
          productId: 'shirt',
          variantId: 'shirt:shirt-s',
          purchaseMode: 'retail',
          preorder: false,
          priceMinor: 10000,
        },
      ],
    });
    expect(verification).toHaveBeenCalledWith({
      accountId: null,
      guestContext: request.guestContext,
      orderNumber: number,
      requestId: request.idempotencyKey,
    });
    expect(screen.getByText(reference)).toBeVisible();
    expect(
      screen.getByText(/Bank transfer instructions will be provided separately/),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Track Order' })).toHaveAttribute(
      'href',
      '/order-tracking/' + number,
    );
    expect(screen.queryByText(/upload your receipt|paid with/i)).toBeNull();
    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(cart.settleCheckout).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ owner: 'guest', requestId: request.idempotencyKey }),
      number,
    );
    expect(await readPrivateSession('shababuna-order-access:' + number)).toBe('test-access');
    expect(await pendingCheckout('guest')).toMatchObject({
      owner: 'guest',
      number,
      requestId: request.idempotencyKey,
    });
    expect(JSON.stringify(sessionStorage)).not.toContain('test-access');
  });
});

describe('Bank eligibility and amounts', () => {
  it.each([
    ['reservation', 'half', reservation, 450],
    ['reservation', 'full', reservation, 900],
    ['wholesale', 'half', { ...reservation, ...wholesale }, 450],
    ['wholesale', 'full', wholesale, 900],
  ])('uses approved %s terms for a %s transfer', async (kind, plan, line, due) => {
    respond(
      order({
        delivery_profile: 'standard',
        payment_plan: plan,
        display_amount_due_now: due,
        display_remaining_balance: 900 - due,
      }),
    );
    await mount(line, { bankKinds: [kind] });
    expect(radio('cash')).toBeNull();
    expect(radio('cash_deposit')).toBeChecked();
    fireEvent.click(radio('bank_transfer'));
    expect(radio('half')).toBeChecked();
    fireEvent.click(radio('full'));
    expect(button()).toHaveTextContent('900.00');
    fireEvent.click(radio(plan));
    expect(button()).toHaveTextContent(due + '.00');
    fill();
    submit();
    await confirmed();
    expect(requests[0]).toMatchObject({
      paymentMethod: 'bank_transfer',
      items: [
        { purchaseMode: line.purchaseMode || 'retail', preorder: !!line.reservationAvailable },
      ],
      shipping: {
        paymentPlan: plan,
        shippingQuoteRequired: false,
        displayAmountDueNow: due,
        displayRemainingBalance: 900 - due,
      },
    });
    expect(document.querySelector('.payment-balance-card')).toHaveTextContent(
      900 - due + '.00 LYD',
    );
  });

  it('enforces a configured full transfer without changing the cash deposit choice', async () => {
    respond(
      order({
        bankPending: false,
        bankStatus: 'AWAITING_PAYMENT',
        bank: { currency: 'LYD' },
        display_amount_due_now: 897.5,
      }),
    );
    await mount(reservation, { ...configured, bankDepositPercent: 100 });
    fireEvent.click(radio('bank_transfer'));
    expect(screen.getByText(/Use the order reference/)).toBeVisible();
    expect(radio('half')).toBeNull();
    expect(button()).toHaveTextContent('900.00');
    fireEvent.click(radio('cash_deposit'));
    expect(radio('half')).toBeChecked();
    expect(button()).toHaveTextContent('450.00');
    fireEvent.click(radio('bank_transfer'));
    fill();
    submit();
    await confirmed();
    expect(requests[0].shipping.paymentPlan).toBe('full');
    expect(screen.getByText('897.50 LYD')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Transfer details & receipt' })).toHaveAttribute(
      'href',
      '/order-tracking/' + number,
    );
    expect(screen.queryByText(/instructions will be provided/)).toBeNull();
  });

  it('keeps a USD manual request distinct from a configured LYD account and uses Arabic pending wording', async () => {
    language = 'ar';
    commerce.currency = 'USD';
    respond(
      order({
        display_currency: 'USD',
        display_subtotal: 100,
        display_total: 100,
        display_amount_due_now: 50,
        display_remaining_balance: 50,
        payment_plan: 'half',
      }),
    );
    await mount(reservation, { ...configured, bankDepositPercent: 100 });
    fireEvent.click(screen.getByText('حوالة مصرفية'));
    expect(radio('half')).toBeChecked();
    expect(button()).toHaveTextContent(/50[.,]00/);
    expect(screen.getByText(/انتظر بيانات التحويل المعتمدة/)).toBeVisible();
    fill();
    submit();
    await confirmed();
    expect(screen.getByText(/سيتم تزويدك ببيانات التحويل المصرفي/)).toBeVisible();
    expect(screen.getByText(reference)).toBeVisible();
    expect(screen.getAllByText('50.00 USD')).toHaveLength(2);
    expect(requests[0].shipping).toMatchObject({ displayCurrency: 'USD', paymentPlan: 'half' });
  });

  it('uses current verified transfer status if the earlier catalogue advertised instructions', async () => {
    await mount({}, { ...configured, cod: false });
    expect(radio('bank_transfer')).toBeChecked();
    expect(screen.getByText(/Use the order reference/)).toBeVisible();
    fill();
    submit();
    await confirmed();
    expect(screen.getByText(/instructions will be provided separately/)).toBeVisible();
    expect(screen.queryByText(/upload your receipt/)).toBeNull();
  });

  it('supports older configured accounts and never treats a new manual-only kind as configured', async () => {
    await mount(
      {},
      { bankCurrency: 'LYD', bankRequests: undefined, bankConfiguredKinds: undefined },
    );
    expect(screen.getByText(/Use the order reference/)).toBeVisible();
    flags.bankRequests = true;
    intake.mockResolvedValueOnce(Response.json({ ok: false }, { status: 409 }));
    fill();
    submit();
    await screen.findByText(/Wait for verified bank instructions/);
    expect(cart.settleCheckout).not.toHaveBeenCalled();
  });

  it.each([
    ['disabled transfer', { bankTransfer: false }],
    ['disabled checkout', { checkout: false }],
    ['disabled cart', { cart: false }],
    ['disabled order type', { bankKinds: ['reservation'] }],
    ['missing types', { bankKinds: null }],
    ['non-boolean requests', { bankRequests: 'true' }],
    [
      'currency mismatch',
      { bankRequests: false, bankCurrency: 'USD', bankConfiguredKinds: ['ready'] },
    ],
    [
      'kind mismatch',
      { bankRequests: false, bankCurrency: 'LYD', bankConfiguredKinds: ['reservation'] },
    ],
  ])('does not offer transfers for %s', async (_reason, changes) => {
    await mount({}, changes);
    expect(radio('bank_transfer')).toBeNull();
    if (changes.checkout === false || changes.cart === false) expect(button()).toBeDisabled();
    else expect(radio('cash')).toBeChecked();
    expect(requests).toHaveLength(0);
  });

  it('switches to an international quote when delivery moves outside Libya and never submits a domestic tender', async () => {
    respond(
      order({
        payment_method: 'pending',
        order_status: 'pending_shipping_quote',
        payment_status: 'shipping_quote_pending',
        payment_plan: 'pending_shipping_quote',
        shipping_quote_required: true,
        display_amount_due_now: 0,
      }),
    );
    await mount();
    fireEvent.click(radio('bank_transfer'));
    country('US');
    expect(radio('bank_transfer')).toBeNull();
    expect(radio('cash')).toBeNull();
    expect(button()).toHaveTextContent('Request a shipping quote');
    fill();
    submit();
    expect(input('address-level1')).toHaveAttribute('aria-invalid', 'true');
    expect(input('postal-code')).toHaveAttribute('aria-invalid', 'true');
    expect(requests).toHaveLength(0);
    change(input('address-level1'), 'NY');
    change(input('postal-code'), '10001');
    submit();
    await confirmed();
    expect(requests[0]).toMatchObject({
      paymentMethod: 'pending',
      shipping: {
        country: 'US',
        paymentPlan: 'pending_shipping_quote',
        shippingQuoteRequired: true,
        displayAmountDueNow: 0,
      },
    });
    expect(screen.queryByText(reference)).toBeNull();
    expect(cart.settleCheckout).toHaveBeenCalledOnce();
  });

  it('enables bank by the signed-in delivery address even when the initial region is outside Libya', async () => {
    auth.user = account;
    commerce.countryCode = 'US';
    listAddresses.mockResolvedValueOnce([
      {
        id: 'abroad',
        label: 'Away',
        country: 'US',
        line1: 'Sample Lane',
        line2: 'Suite',
        region: 'NY',
        postal_code: '10001',
      },
      address,
    ]);
    await mount();
    const saved = await screen.findByLabelText('Saved address');
    expect(saved).toHaveValue(address.id);
    expect(input('email')).toHaveValue(email);
    expect(radio('bank_transfer')).toBeInTheDocument();
    change(saved, 'abroad');
    expect(input('address-line1')).toHaveValue('Sample Lane');
    expect(radio('bank_transfer')).toBeNull();
    change(saved, '');
    expect(input('address-line1')).toHaveValue('Sample Lane');
    change(saved, address.id);
    fireEvent.click(radio('bank_transfer'));
    agree();
    submit();
    await confirmed();
    expect(requests[0]).toMatchObject({
      accountId: account.id,
      email,
      shipping: { country: 'LY', line1: address.address_line_1 },
    });
    expect(requests[0]).not.toHaveProperty('guestContext');
    expect(verification).toHaveBeenCalledWith({
      accountId: account.id,
      requestId: requests[0].idempotencyKey,
      orderNumber: number,
    });
    expect(await readPrivateSession('shababuna-order-access:' + number)).toBeNull();
    expect(await pendingCheckout('user:' + account.id)).toMatchObject({ number });
  });

  it('allows manual address entry after saved addresses fail, without bypassing country validation', async () => {
    auth.user = account;
    commerce.countryCode = '';
    listAddresses.mockRejectedValueOnce(Error('Unavailable'));
    await mount();
    submit();
    expect(screen.getByText(/Fix the highlighted/)).toBeVisible();
    expect(input('tel')).toHaveAttribute('aria-invalid', 'true');
    expect(input('given-name')).toHaveAttribute('aria-invalid', 'true');
    expect(requests).toHaveLength(0);
    country('LY');
    fireEvent.click(radio('bank_transfer'));
    fill();
    submit();
    await confirmed();
  });
});

describe('Gift and cash coexistence', () => {
  async function redeem() {
    fireEvent.click(await screen.findByText('Use a gift card'));
    const code = screen.getByLabelText('Gift card code');
    change(code, '  TEST-GIFT  ');
    fireEvent.keyDown(code, { key: 'Enter' });
    await screen.findByText('Gift card payment');
  }
  it('applies a 5 LYD discount and a 95 LYD debit once to 200 LYD merchandise, plus shipping', async () => {
    commerce.usdToLydRate = 10;
    commerce.convert = (value) => 10 * value;
    preview = vi.fn(() => ({
      currency: 'LYD',
      cardCurrency: 'LYD',
      discount: 500,
      debit: 9500,
      due: 12000,
      remaining: 0,
    }));
    respond(
      order({
        subtotal: 19.5,
        total: 21.5,
        amount_due_now: 12,
        display_subtotal: 195,
        display_total: 215,
        display_amount_due_now: 120,
      }),
    );
    await mount({ price: 20 });
    fireEvent.click(radio('bank_transfer'));
    await redeem();
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        currency: 'LYD',
        merchandise: 20000,
        eligible: 20000,
        shipping: 2000,
      }),
    );
    expect(button()).toHaveTextContent('120.00');
    fill();
    submit();
    await confirmed();
    expect(requests[0]).toMatchObject({
      paymentMethod: 'bank_transfer',
      giftCode: 'TEST-GIFT',
      giftExpectedDebit: 9500,
      giftExpectedDiscount: 500,
      shipping: {
        displayShippingTotal: 20,
        displaySubtotal: 200,
        displayTotal: 215,
        displayAmountDueNow: 120,
        displayRemainingBalance: 0,
      },
    });
    expect(screen.getByText('120.00 LYD')).toBeVisible();
    expect(JSON.stringify(sessionStorage)).not.toContain('TEST-GIFT');
  });

  it('suppresses bank selection when a gift fully covers the balance and never starts a transfer', async () => {
    preview = () => ({
      currency: 'LYD',
      cardCurrency: 'LYD',
      discount: 0,
      debit: 90000,
      due: 0,
      remaining: 100,
    });
    respond(
      order({
        payment_method: 'gift',
        payment_status: 'paid',
        display_amount_due_now: 0,
        amount_due_now: 0,
      }),
    );
    await mount();
    fireEvent.click(radio('bank_transfer'));
    await redeem();
    expect(radio('bank_transfer')).toBeNull();
    fill();
    submit();
    await confirmed();
    expect(requests[0].paymentMethod).toBe('gift');
    expect(screen.getByText('Paid with your gift card.')).toBeVisible();
    expect(screen.queryByText(reference)).toBeNull();
  });

  it.each([
    ['cash', {}, 'full'],
    ['cash_deposit', reservation, 'half'],
  ])('preserves %s after a change of mind', async (method, line, plan) => {
    respond(order({ payment_method: method, payment_plan: plan, order_status: 'received' }));
    await mount(line);
    fireEvent.click(radio('bank_transfer'));
    fireEvent.click(radio(method));
    fill();
    submit();
    await confirmed();
    expect(requests[0]).toMatchObject({ paymentMethod: method, shipping: { paymentPlan: plan } });
    expect(screen.queryByText(reference)).toBeNull();
    expect(
      screen.getByText(method === 'cash' ? /when your order arrives/ : /selected cash payment/),
    ).toBeVisible();
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });
});

describe('Transfer safety and recovery', () => {
  it('preserves the original request after a failed response, then settles a verified duplicate once', async () => {
    intake
      .mockRejectedValueOnce(new Error('Lost response'))
      .mockResolvedValueOnce(Response.json({ ok: true, order: order(), duplicate: true }));
    await mount();
    fill();
    fireEvent.click(radio('bank_transfer'));
    submit();
    await screen.findByText(/We could not verify the order/);
    expect(verification).not.toHaveBeenCalled();
    expect(cart.settleCheckout).not.toHaveBeenCalled();
    expect(await pendingCheckout('guest')).toBeNull();
    expect(button()).toBeEnabled();
    submit();
    await screen.findByText('Order received');
    expect(requests).toHaveLength(2);
    expect(requests[0].idempotencyKey).toBeTruthy();
    expect(requests[0]).toEqual(requests[1]);
    expect(cart.settleCheckout).toHaveBeenCalledOnce();
    expect(screen.getByText(reference)).toBeVisible();
  });

  it.each([
    ['unmatched', { orderNumber: 'SHB-20260505-0000002' }],
    ['cancelled', { orderStatus: 'cancelled' }],
    ['failed', { paymentStatus: 'failed' }],
  ])('never presents a receipt for a %s verification', async (_reason, overrides) => {
    verification.mockResolvedValueOnce(
      Response.json({
        ok: true,
        orderNumber: number,
        orderStatus: 'confirmed',
        paymentStatus: 'pending',
        method: 'bank_transfer',
        bankPending: true,
        bankReference: reference,
        ...overrides,
      }),
    );
    await mount();
    fireEvent.click(radio('bank_transfer'));
    fill();
    submit();
    await screen.findByText(/We could not confirm this checkout/);
    expect(screen.queryByText(reference)).toBeNull();
    expect(screen.queryByText(number)).toBeNull();
    expect(await pendingCheckout('guest')).toBeNull();
    expect(cart.settleCheckout).not.toHaveBeenCalled();
  });

  it('discards a delayed response when the guest signs into a different account', async () => {
    const gate = Promise.withResolvers();
    intake.mockImplementationOnce(() => gate.promise);
    const root = await mount();
    fireEvent.click(radio('bank_transfer'));
    fill();
    submit();
    await waitFor(() => expect(intake).toHaveBeenCalledOnce());
    auth.user = account;
    root.rerender(tree());
    await act(async () =>
      gate.resolve(Response.json({ ok: true, order: order(), guestAccessToken: 'test-access' })),
    );
    await waitFor(() => expect(button()).toBeEnabled());
    expect(screen.getByText('Signed in')).toBeVisible();
    expect(input('given-name')).toHaveValue('');
    expect(screen.queryByText(reference)).toBeNull();
    expect(cart.settleCheckout).not.toHaveBeenCalled();
    expect(verification).not.toHaveBeenCalled();
  });

  it('blocks unavailable items and an unconfirmed exchange rate even on a direct form submit', async () => {
    commerce.rateReady = false;
    await mount({ unavailable: true });
    expect(button()).toBeDisabled();
    submit();
    expect(input('email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/Fix the highlighted/)).toBeVisible();
    expect(screen.getAllByText(/exchange rate is temporarily unavailable/)).toHaveLength(2);
    expect(screen.getAllByText(/no longer available/)).toHaveLength(2);
    expect(requests).toHaveLength(0);
  });

  it('fails closed when configuration is missing', async () => {
    await mount({}, { cod: false, bankTransfer: false });
    fill();
    expect(button()).toBeDisabled();
    submit();
    expect(screen.getAllByText(/No online payment method/)).toHaveLength(2);
    expect(requests).toHaveLength(0);
  });

  it('leaves the card providers selectable and never turns a provider failure into a bank payment', async () => {
    isPaymentMethodConfigured.mockImplementation((method) =>
      ['online_card', 'libyan_bank_card'].includes(method),
    );
    createCheckoutSession.mockRejectedValueOnce(Error('Provider unavailable'));
    respond(order({ payment_method: 'libyan_bank_card', payment_status: 'pending' }));
    await mount(
      {},
      { onlinePayment: true, onlineMethods: ['libyan_bank_card', 'online_card', 'other'] },
    );
    expect(radio('other')).toBeNull();
    fireEvent.click(radio('bank_transfer'));
    fireEvent.click(radio('online_card'));
    expect(radio('online_card')).toBeChecked();
    fireEvent.click(radio('libyan_bank_card'));
    expect(radio('libyan_bank_card')).toBeChecked();
    fill();
    submit();
    await screen.findByText('Order received');
    expect(screen.getByText(/payment page could not be opened/)).toBeVisible();
    expect(screen.queryByText(/selected cash payment/)).toBeNull();
    expect(createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMethod: 'libyan_bank_card',
        orderNumber: number,
        idempotencyKey: requests[0].idempotencyKey,
      }),
    );
    expect(cart.settleCheckout).not.toHaveBeenCalled();
    expect(screen.queryByText(reference)).toBeNull();
  });

  it.each([
    ['pending', {}, /instructions will be provided separately/],
    [
      'issued',
      { bankPending: false, bankStatus: 'AWAITING_PAYMENT' },
      /Open your order for bank details/,
    ],
    ['review', { bankPending: false, bankStatus: 'UNDER_REVIEW' }, /receipt is under review/],
    ['expired', { bankStatus: 'PAYMENT_EXPIRED' }, /payment window has expired/],
    ['paid', { paymentStatus: 'paid' }, /You can track your order/],
    ['cash', { method: 'cash' }, /Awaiting cash confirmation/],
  ])(
    're-verifies the original request on return and reports the current %s status',
    async (_status, changes, copy) => {
      const snapshot = await prepareCheckout(cart.items, 'guest', []);
      await rememberCheckout(snapshot, number);
      verification.mockResolvedValueOnce(
        Response.json({
          ok: true,
          orderNumber: number,
          orderStatus: 'confirmed',
          paymentStatus: 'pending',
          method: 'bank_transfer',
          bankPending: true,
          bankReference: reference,
          ...changes,
        }),
      );
      render(
        <MemoryRouter initialEntries={['/checkout/success?ref=' + number]}>
          <CheckoutStatusPage />
        </MemoryRouter>,
      );
      expect(await screen.findByText(copy)).toBeVisible();
      expect(verification).toHaveBeenCalledWith(
        expect.objectContaining({ orderNumber: number, requestId: snapshot.requestId }),
      );
      expect(cart.settleCheckout).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: snapshot.requestId }),
        number,
      );
      if (changes.method === 'cash') expect(screen.queryByText(reference)).toBeNull();
      else {
        expect(screen.queryByText(/cash confirmation/)).toBeNull();
        expect(screen.getByText(reference)).toBeVisible();
      }
    },
  );

  it('never reveals bank information from a mismatched return URL or an explicit cancellation', async () => {
    await rememberCheckout(await prepareCheckout(cart.items, 'guest', []), number);
    const root = render(
      <MemoryRouter initialEntries={['/checkout/success?ref=SHB-20261221-0000002']}>
        <CheckoutStatusPage />
      </MemoryRouter>,
    );
    await act(async () => {
      await pendingCheckout('guest');
    });
    expect(screen.getByText('Order not verified')).toBeVisible();
    root.unmount();
    render(
      <MemoryRouter initialEntries={['/checkout/cancelled?ref=' + number]}>
        <CheckoutStatusPage status="cancelled" />
      </MemoryRouter>,
    );
    expect(screen.getByText('Payment cancelled')).toBeVisible();
    expect(verification).not.toHaveBeenCalled();
    expect(screen.queryByText(reference)).toBeNull();
    expect(cart.settleCheckout).not.toHaveBeenCalled();
  });
});

describe('Checkout continuity', () => {
  it('remembers a signed-in order before handing off to its card provider', async () => {
    auth.user = account;
    listAddresses.mockResolvedValueOnce([address]);
    isPaymentMethodConfigured.mockReturnValue(true);
    createCheckoutSession.mockResolvedValueOnce({ url: '#test-provider' });
    respond(order({ payment_method: 'online_card', payment_status: 'pending' }));
    await mount({}, { onlinePayment: true, onlineMethods: ['online_card'] });
    fireEvent.click(radio('online_card'));
    agree();
    submit();
    await waitFor(() => expect(location.hash).toBe('#test-provider'));
    expect(await pendingCheckout('user:' + account.id)).toMatchObject({
      number,
      requestId: requests[0].idempotencyKey,
    });
    expect(createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: account.id,
        guestContext: undefined,
        paymentMethod: 'online_card',
      }),
    );
    expect(cart.settleCheckout).not.toHaveBeenCalled();
    expect(screen.queryByText(reference)).toBeNull();
  });

  it('presents a settled bank order as verified when a retry finds it already paid', async () => {
    respond(
      order({
        payment_status: 'paid',
        display_amount_due_now: 0,
        bankPending: false,
        bankStatus: 'FULLY_PAID',
      }),
    );
    await mount();
    fireEvent.click(radio('bank_transfer'));
    fill();
    submit();
    await confirmed();
    expect(screen.getByText('Payment verified')).toBeVisible();
    expect(screen.queryByText(/upload your receipt|before sending any money/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Track Order' })).toBeVisible();
  });

  it('does not discard a bag on an interrupted or missing status check', async () => {
    const snapshot = await prepareCheckout(cart.items, 'guest', []);
    await rememberCheckout(snapshot, number);
    const gate = Promise.withResolvers();
    verification.mockImplementationOnce(() => gate.promise);
    const status = (ref = '') => (
      <MemoryRouter initialEntries={['/checkout/success' + ref]}>
        <CheckoutStatusPage />
      </MemoryRouter>
    );
    const missing = render(status());
    expect(screen.getByText('Order not verified')).toBeVisible();
    expect(verification).not.toHaveBeenCalled();
    missing.unmount();
    const valid = render(status('?ref=' + number));
    await waitFor(() => expect(verification).toHaveBeenCalledOnce());
    valid.unmount();
    await act(async () =>
      gate.resolve(
        Response.json({
          ok: true,
          orderNumber: number,
          orderStatus: 'confirmed',
          paymentStatus: 'paid',
          method: 'bank_transfer',
        }),
      ),
    );
    expect(cart.settleCheckout).not.toHaveBeenCalled();
    expect(await pendingCheckout('guest')).toMatchObject({ number });
  });

  it('recovers a signed-in, not yet collected payment without removing the bag', async () => {
    auth.user = account;
    const owner = 'user:' + account.id;
    await rememberCheckout(await prepareCheckout(cart.items, owner, []), number);
    respond(
      order({
        payment_method: 'online_card',
        payment_status: 'pending',
        order_status: 'awaiting_payment',
      }),
    );
    render(
      <MemoryRouter initialEntries={['/checkout/success?ref=' + number]}>
        <CheckoutStatusPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Awaiting payment')).toBeVisible();
    expect(verification).toHaveBeenCalledWith(expect.objectContaining({ accountId: account.id }));
    expect(cart.settleCheckout).not.toHaveBeenCalled();
    expect(screen.queryByText(reference)).toBeNull();
  });
});

describe('Exact transfer requests', () => {
  it('keeps an LYD balance numerically equal to the original USD amount after gift redemption', async () => {
    preview = () => ({
      currency: 'LYD',
      cardCurrency: 'LYD',
      discount: 0,
      debit: 80000,
      due: 10000,
      remaining: 0,
    });
    respond(order({ display_amount_due_now: 100, amount_due_now: 11.11 }));
    await mount();
    fireEvent.click(radio('bank_transfer'));
    fireEvent.click(await screen.findByText('Use a gift card'));
    change(screen.getByLabelText('Gift card code'), 'TEST-GIFT');
    fireEvent.click(screen.getByText('Check and apply'));
    await screen.findByText('Gift card payment');
    expect(button()).toHaveTextContent('100.00');
    fill();
    submit();
    await confirmed();
    expect(requests[0].shipping.displayAmountDueNow).toBe(100);
    expect(screen.getByText('100.00 LYD')).toBeVisible();
  });

  it('applies the 20 LYD domestic delivery fee exactly to merchandise priced at 50 USD', async () => {
    respond(
      order({
        display_subtotal: 450,
        display_shipping_total: 20,
        display_amount_due_now: 470,
        display_total: 470,
        subtotal: 50,
        shipping_total: 2.22,
        amount_due_now: 52.22,
        total: 52.22,
      }),
    );
    await mount({ price: 50 });
    fireEvent.click(radio('bank_transfer'));
    expect(button()).toHaveTextContent('470.00');
    fill();
    submit();
    await confirmed();
    expect(requests[0].shipping).toMatchObject({
      displaySubtotal: 450,
      displayShippingTotal: 20,
      displayAmountDueNow: 470,
      displayTotal: 470,
    });
    expect(screen.getByText('470.00 LYD')).toBeVisible();
  });

  it('keeps unpriced custom work and large equipment out of the domestic payment chooser', async () => {
    const root = await mount({ deliveryProfile: 'custom' });
    expect(radio('bank_transfer')).toBeNull();
    expect(screen.getByText('Payment comes after the shipping quote.')).toBeVisible();
    Object.assign(cart.items[0], { deliveryProfile: 'ready', largeEquipment: true });
    root.rerender(tree());
    expect(radio('bank_transfer')).toBeNull();
    expect(button()).toHaveTextContent('Request a shipping quote');
    expect(requests).toHaveLength(0);
  });

  it('does not offer a transfer for an unverified fulfillment mode', async () => {
    await mount({ readyToShip: false, size: 'OS', image: '', name: '' });
    expect(button()).toBeDisabled();
    expect(radio('bank_transfer')).toBeNull();
    expect(screen.getByText('Delivery')).toBeVisible();
    expect(requests).toHaveLength(0);
  });
});

describe('Checkout transitions', () => {
  it('never promotes a merchandise transfer for a nonphysical registration without a destination', async () => {
    cart.hasPhysical = false;
    cart.digitalOnly = true;
    await mount({ type: 'event', registrationId: 'test-registration', size: undefined });
    expect(radio('bank_transfer')).toBeNull();
    expect(input('address-line1')).toBeNull();
    expect(screen.queryByText('Bank Transfer')).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it('keeps the bag empty state free of payment options', async () => {
    cart.items = [];
    render(tree());
    await waitFor(() => expect(commerce.acceptPolicy).toHaveBeenCalled());
    expect(document.querySelector('.empty-state a')).toHaveAttribute('href', '/shop');
    expect(button()).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it('does not reuse a malformed or delayed address book across signed-in accounts', async () => {
    auth.user = account;
    const delayed = Promise.withResolvers();
    listAddresses
      .mockImplementationOnce(() => delayed.promise)
      .mockResolvedValueOnce({ addresses: [address] });
    const root = await mount();
    auth.user = { id: 'other', email: 'other@example.invalid' };
    root.rerender(tree());
    await act(async () => delayed.resolve([address]));
    expect(input('email')).toHaveValue(auth.user.email);
    expect(input('address-line1')).toHaveValue('');
    expect(screen.queryByLabelText('Saved address')).toBeNull();
    expect(listAddresses).toHaveBeenCalledWith('other');
  });

  it('validates incomplete saved details and never submits a transfer with missing delivery information', async () => {
    auth.user = account;
    listAddresses.mockResolvedValueOnce([{ city: 'Tripoli' }]);
    await mount();
    await waitFor(() => expect(input('address-level2')).toHaveValue('Tripoli'));
    fireEvent.click(radio('bank_transfer'));
    agree();
    submit();
    expect(input('address-line1')).toHaveAttribute('aria-invalid', 'true');
    expect(input('tel')).toHaveAttribute('aria-invalid', 'true');
    expect(requests).toHaveLength(0);
  });

  it('does not expose a guest reference when verification resolves after a session switch', async () => {
    const gate = Promise.withResolvers();
    verification.mockImplementationOnce(() => gate.promise);
    const root = await mount();
    fireEvent.click(radio('bank_transfer'));
    fill();
    submit();
    await waitFor(() => expect(verification).toHaveBeenCalledOnce());
    auth.user = account;
    root.rerender(tree());
    await act(async () =>
      gate.resolve(
        Response.json({
          ok: true,
          orderNumber: number,
          orderStatus: 'confirmed',
          paymentStatus: 'unpaid',
          method: 'bank_transfer',
          bankPending: true,
          bankReference: reference,
        }),
      ),
    );
    await waitFor(() => expect(button()).toBeEnabled());
    expect(await pendingCheckout('guest')).toBeNull();
    expect(screen.queryByText(reference)).toBeNull();
    expect(cart.settleCheckout).not.toHaveBeenCalled();
  });
});
