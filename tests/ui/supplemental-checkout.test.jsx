import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CheckoutPage from '../../src/pages/CheckoutPage';
import GiftPayment from '../../src/pages/checkout/GiftPayment';
import { presentOrderStatus } from '../../src/services/orderStatus';
import { snapshotCart, consumeReceipt, pendingCheckout } from '../../src/services/checkoutRecovery';
import { listAddresses } from '../../src/services/account/addressService';
import { isPaymentMethodConfigured, createCheckoutSession } from '../../src/utils/payments';
import { trackEvent } from '../../src/utils/analytics';
import { reportClientError } from '../../src/services/telemetry';

let auth, language, commerce, cart, catalog, respond, preview, verified, unexpected;
vi.mock('../../src/context/LanguageContext', () => ({ useLanguage: () => language }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => catalog }));
vi.mock('../../src/context/CartContext', () => ({ useCart: () => cart }));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => commerce }));
vi.mock('../../src/utils/analytics', () => ({ trackEvent: vi.fn(), trackCommerceEvent: vi.fn() }));
vi.mock('../../src/services/telemetry', () => ({ reportClientError: vi.fn() }));
vi.mock('../../src/services/account/addressService', () => ({ listAddresses: vi.fn() }));
vi.mock('../../src/utils/payments', () => ({
  isPaymentMethodConfigured: vi.fn(),
  createCheckoutSession: vi.fn(),
}));

const number = 'SHB-20261221-0000420';
const email = 'buyer@example.invalid';
const account = { id: 'second-account', email: 'new@example.invalid' };
const line = {
  key: 'socks-black',
  lineId: 'original-line',
  id: 'socks',
  type: 'product',
  sku: 'SOCK-001',
  name: 'Socks',
  quantity: 1,
  price: 100,
  readyToShip: true,
};
const order = {
  order_number: number,
  customer_email: email,
  payment_plan: 'full',
  payment_method: 'cash',
  order_status: 'received',
  payment_status: 'pending',
  subtotal: 100,
  total: 100,
  currency: 'USD',
  display_currency: 'LYD',
  display_total: 900,
  display_subtotal: 900,
  display_amount_due_now: 900,
  display_remaining_balance: 0,
  order_items: [
    { sku: 'SOCK-001', product_name: 'Socks', quantity: 1, unit_price: 100, line_total: 100 },
  ],
};
const confirmation = {
  ok: true,
  orderNumber: number,
  method: 'cash',
  orderStatus: 'received',
  paymentStatus: 'pending',
  plan: 'full',
};
const renderCheckout = () => (
  <MemoryRouter initialEntries={['/checkout']}>
    <CheckoutPage />
  </MemoryRouter>
);
const field = (name) => document.querySelector('input[autocomplete="' + name + '"]');
const change = (input, value) => fireEvent.change(input, { target: { value } });
function prepareContact() {
  change(field('email'), email);
  change(field('tel'), '+218910000000');
  if (!cart.digitalOnly) {
    change(field('given-name'), 'First');
    change(field('family-name'), 'Customer');
    change(field('address-line1'), 'Unit Street');
    change(field('address-level2'), 'Tripoli');
  }
  fireEvent.click(document.querySelector('.field-check input'));
}
const submit = () => fireEvent.submit(document.querySelector('.checkout-form'));
const button = () => document.querySelector('.checkout-submit');
function changeOwner(root) {
  auth.user = account;
  root.rerender(renderCheckout());
  expect(screen.getByText('Signed in')).toBeVisible();
  expect(field('email')).toHaveValue(account.email);
}
function card() {
  isPaymentMethodConfigured.mockImplementation((method) => method === 'online_card');
  respond.mockImplementation(async () =>
    Response.json({
      ok: true,
      order: { ...order, payment_method: 'online_card', order_status: 'awaiting_payment' },
    }),
  );
  verified.mockImplementation(async () =>
    Response.json({ ...confirmation, method: 'online_card', orderStatus: 'awaiting_payment' }),
  );
  const root = render(renderCheckout());
  prepareContact();
  fireEvent.click(screen.getByRole('radio', { name: /Card & Digital Payment/ }));
  return root;
}
beforeEach(() => {
  auth = { loading: false, user: null };
  language = {
    lang: 'en',
    t: {},
    pick: (value) => (typeof value === 'string' ? value : value?.en || ''),
  };
  catalog = {
    refresh: vi.fn(),
    capabilities: {
      cart: true,
      checkout: true,
      cod: true,
      internationalQuote: true,
      bankTransfer: true,
      bankRequests: true,
      bankKinds: ['ready'],
      bankConfiguredKinds: [],
      bankCurrency: '',
      channelRevision: 1,
      onlineMethods: ['online_card'],
    },
  };
  commerce = {
    countryCode: 'LY',
    currency: 'LYD',
    usdToLydRate: 9,
    policyVersion: 1,
    rateReady: true,
    setCountryCode: vi.fn(),
    convert: (value) => 9 * value,
  };
  cart = {
    items: [{ ...line }],
    hasPhysical: true,
    digitalOnly: false,
    subtotal: 100,
    settleCheckout: vi.fn(),
  };
  respond = vi.fn(async () =>
    Response.json({ ok: true, order, guestAccessToken: 'private-access' }),
  );
  preview = vi.fn();
  verified = vi.fn(async () => Response.json(confirmation));
  unexpected = [];
  listAddresses.mockResolvedValue([]);
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path, options) => {
      const body = JSON.parse(options.body);
      if (path === '/api/order-intake') return respond(body);
      if (path === '/api/checkout-verification') return verified(body);
      if (path === '/api/gift-card' && body.action === 'options')
        return Response.json({ ok: true, result: { redeeming: true } });
      if (path === '/api/gift-card' && body.action === 'preview') return preview(body);
      unexpected.push(path);
      throw Error('Unconfigured request');
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  expect(unexpected).toEqual([]);
});

it('distinguishes verified receipt from financial credit and defaults to English when the locale is absent', () => {
  expect(presentOrderStatus('order', '  RECEIVED ')).toMatchObject({
    value: 'received',
    label: 'Order Received',
    accessibleLabel: 'Order Received',
    category: 'pending',
    known: true,
  });
  expect(presentOrderStatus('payment', 'unpaid')).toMatchObject({
    label: 'Unpaid',
    category: 'warning',
    known: true,
  });
  expect(presentOrderStatus('payment', 'partially_paid', 'ar')).toMatchObject({
    label: 'مدفوع جزئياً',
    accessibleLabel: 'مدفوع جزئياً',
    category: 'warning',
  });
  expect(presentOrderStatus('payment', 'pending_review')).toMatchObject({
    label: 'Status unavailable',
    known: false,
    category: 'neutral',
  });
});
it('removes fully consumed quantities only, preserving an unrelated line and preventing replay', () => {
  const other = { ...line, key: 'blue', lineId: 'blue', sku: 'blue', quantity: 3 };
  const submitted = snapshotCart([line], 'guest', crypto.randomUUID());
  const current = [line, other];
  expect(consumeReceipt(current, 'guest', submitted, number)).toEqual([other]);
  expect(consumeReceipt(current, 'guest', submitted, number)).toEqual(current);
});
it('blocks a queued Enter while a gift preview is pending and suppresses a superseded network error', async () => {
  const gate = Promise.withResolvers();
  preview.mockImplementationOnce(() => gate.promise);
  const notify = vi.fn();
  const gift = (amount) => (
    <GiftPayment
      currency="LYD"
      merchandise={amount}
      eligible={amount}
      shipping={2000}
      onChange={notify}
      disabled={false}
    />
  );
  const root = render(gift(20000));
  fireEvent.click(await screen.findByText('Use a gift card'));
  const code = screen.getByLabelText('Gift card code');
  change(code, 'GIFT-TEST-ONE');
  fireEvent.keyDown(code, { key: 'Tab' });
  expect(preview).not.toHaveBeenCalled();
  fireEvent.keyDown(code, { key: 'Enter' });
  expect(code).toBeDisabled();
  fireEvent.keyDown(code, { key: 'Enter' });
  expect(preview).toHaveBeenCalledOnce();
  root.rerender(gift(30000));
  await act(async () => gate.reject(new Error('Old total unavailable')));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(notify).toHaveBeenLastCalledWith(null);
  expect(code).toBeEnabled();
  preview.mockResolvedValueOnce(
    Response.json({
      ok: true,
      result: {
        currency: 'LYD',
        cardCurrency: 'LYD',
        debit: 9500,
        discount: 500,
        due: 22000,
        remaining: 0,
      },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Check and apply' }));
  expect(await screen.findByRole('status')).toHaveTextContent('To pay after gift card');
  expect(notify).toHaveBeenLastCalledWith({
    giftCode: 'GIFT-TEST-ONE',
    giftExpectedDebit: 9500,
    giftExpectedDiscount: 500,
  });
  expect(preview).toHaveBeenLastCalledWith(
    expect.objectContaining({ merchandise: 30000, shipping: 2000 }),
  );
});
it('uses a verified response when the optional translation bundles are unavailable', async () => {
  render(renderCheckout());
  prepareContact();
  submit();
  expect(await screen.findByRole('heading', { name: 'Order received' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Track Order' })).toHaveAttribute(
    'href',
    '/order-tracking/' + number,
  );
  expect(cart.settleCheckout).toHaveBeenCalledOnce();
});

it('keeps an unpaid order recoverable if a card session returns without a URL', async () => {
  createCheckoutSession.mockResolvedValueOnce({});
  card();
  submit();
  expect(await screen.findByText(/payment page could not be opened/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Track Order' })).toHaveAttribute(
    'href',
    '/order-tracking/' + number,
  );
  expect(reportClientError).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'payment_session_missing' }),
    { source: 'checkout_payment_session' },
  );
  expect(trackEvent).not.toHaveBeenCalledWith('payment_session_opened', expect.anything());
  expect(cart.settleCheckout).not.toHaveBeenCalled();
  expect(await pendingCheckout('guest')).toMatchObject({ number });
});

it.each(['resolved', 'rejected'])(
  'discards a %s card session after switching accounts',
  async (outcome) => {
    const gate = Promise.withResolvers();
    createCheckoutSession.mockImplementationOnce(() => gate.promise);
    const root = card();
    submit();
    await waitFor(() => expect(createCheckoutSession).toHaveBeenCalledOnce());
    changeOwner(root);
    await act(async () => {
      if (outcome === 'resolved') gate.resolve({ url: '#wrong-account' });
      else gate.reject(Error('superseded session'));
    });
    await waitFor(() => expect(button()).toBeEnabled());
    expect(location.hash).not.toBe('#wrong-account');
    expect(screen.queryByText(number)).toBeNull();
    expect(reportClientError).not.toHaveBeenCalled();
    expect(trackEvent).not.toHaveBeenCalledWith('payment_session_opened', expect.anything());
    expect(cart.settleCheckout).not.toHaveBeenCalled();
  },
);

it('ignores a previous guest intake failure while signed in', async () => {
  const gate = Promise.withResolvers();
  respond.mockImplementationOnce(() => gate.promise);
  const root = render(renderCheckout());
  prepareContact();
  submit();
  await waitFor(() => expect(respond).toHaveBeenCalledOnce());
  changeOwner(root);
  await act(async () => {
    gate.reject(Error('Guest order unavailable'));
  });
  await waitFor(() => expect(button()).toBeEnabled());
  expect(catalog.refresh).not.toHaveBeenCalled();
  expect(reportClientError).not.toHaveBeenCalled();
  expect(screen.queryByText(/We could not verify/)).toBeNull();
  expect(cart.settleCheckout).not.toHaveBeenCalled();
});

it('keeps the current saved address when a previous address lookup fails late', async () => {
  const gate = Promise.withResolvers();
  auth.user = { id: 'first-account', email };
  listAddresses
    .mockImplementationOnce(() => gate.promise)
    .mockResolvedValueOnce([
      { id: 'home', country: 'LY', address_line_1: 'New Street', city: 'Tripoli' },
    ]);
  const root = render(renderCheckout());
  expect(listAddresses).toHaveBeenCalledWith('first-account');
  changeOwner(root);
  const address = await screen.findByRole('combobox', { name: /Saved address/ });
  await act(async () => {
    gate.reject(Error('Prior address lookup failed'));
  });
  expect(address).toBeVisible();
  expect(address).toHaveValue('home');
  expect(field('address-line1')).toHaveValue('New Street');
});

it.each([
  ['preparing the cart', 'digest', 1],
  ['storing the return information', 'encrypt', 1],
  ['storing the guest token', 'encrypt', 2],
])('keeps the new account separate when switching while %s', async (_label, stage, ordinal) => {
  // Pause the selected browser operation, then let Web Crypto complete it normally.
  const gate = Promise.withResolvers();
  let count = 0;
  const subtle = {};
  for (const method of ['digest', 'encrypt', 'decrypt', 'generateKey']) {
    subtle[method] = async (...args) => {
      if (method === stage && ++count === ordinal) await gate.promise;
      return webcrypto.subtle[method](...args);
    };
  }
  vi.stubGlobal('crypto', {
    subtle,
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    randomUUID: webcrypto.randomUUID.bind(webcrypto),
  });
  const root = render(renderCheckout());
  prepareContact();
  submit();
  await waitFor(() => expect(count).toBe(ordinal));
  changeOwner(root);
  await act(async () => {
    gate.resolve();
  });
  await waitFor(() => expect(button()).toBeEnabled());
  expect(await pendingCheckout('user:' + account.id)).toBeNull();
  expect(screen.queryByText(number)).toBeNull();
  expect(cart.settleCheckout).not.toHaveBeenCalled();
  if (stage === 'digest') expect(respond).not.toHaveBeenCalled();
  else expect(verified).toHaveBeenCalledOnce();
  expect(trackEvent).not.toHaveBeenCalledWith('order_created', expect.anything());
});

it('prevents submission without an exchange rate or valid contact and highlights the summary', async () => {
  commerce.countryCode = 'US';
  commerce.rateReady = false;
  render(renderCheckout());
  expect(button()).toBeDisabled();
  submit();
  const summary = (await screen.findByText(/Fix the highlighted/)).closest('[role="alert"]');
  await waitFor(() => expect(summary).toHaveFocus());
  expect(summary).toHaveTextContent('Enter a phone number.');
  expect(summary).toHaveTextContent('The exchange rate is temporarily unavailable.');
  expect(respond).not.toHaveBeenCalled();
});

it('does not advertise domestic bank or consume a stale unpriced digital registration on rejection', async () => {
  cart.digitalOnly = true;
  cart.hasPhysical = false;
  cart.items = [
    {
      type: 'event',
      registrationId: 'evt',
      id: 'evt',
      key: 'evt',
      lineId: 'evt-1',
      quantity: 0,
      price: 0,
    },
  ];
  cart.subtotal = 0;
  commerce.convert = () => null;
  commerce.policyVersion = undefined;
  respond.mockResolvedValueOnce(
    Response.json({ ok: false, error: 'invalid_product' }, { status: 400 }),
  );
  render(renderCheckout());
  expect(screen.queryByRole('radio', { name: /Bank Transfer/i })).toBeNull();
  prepareContact();
  submit();
  expect(await screen.findByText(/We could not verify the order/)).toBeVisible();
  expect(respond).toHaveBeenCalledWith(
    expect.objectContaining({
      policyVersion: 1,
      shipping: expect.objectContaining({ country: 'LY', digital: true }),
      items: [expect.objectContaining({ priceMinor: 0, registrationId: 'evt' })],
    }),
  );
  expect(cart.settleCheckout).not.toHaveBeenCalled();
  expect(verified).not.toHaveBeenCalled();
});

it('retains delivery information in English when a locale has no entry in shipping messages', async () => {
  language.lang = 'fr';
  render(renderCheckout());
  expect(await screen.findByText('Use a gift card')).toBeVisible();
  expect(
    within(screen.getByRole('complementary')).getByText(/Libya delivery: 20 LYD/),
  ).toBeVisible();
});

it('keeps the new currency gift control when an earlier options lookup fails', async () => {
  const gate = Promise.withResolvers();
  fetch.mockImplementationOnce(() => gate.promise);
  const notify = vi.fn();
  const gift = (currency) => (
    <GiftPayment
      currency={currency}
      merchandise={6000}
      eligible={6000}
      shipping={0}
      onChange={notify}
      disabled={false}
    />
  );
  const root = render(gift('LYD'));
  root.rerender(gift('USD'));
  const control = await screen.findByText('Use a gift card');
  await act(async () => {
    gate.reject(Error('Stale availability'));
  });
  expect(control).toBeVisible();
  expect(notify).toHaveBeenLastCalledWith(null);
  expect(preview).not.toHaveBeenCalled();
});

it.each(['US', ''])(
  'rejects an unsupported digital destination %j before creating any order',
  async (destination) => {
    commerce.countryCode = destination;
    cart.digitalOnly = true;
    cart.hasPhysical = false;
    cart.items = [
      {
        type: 'training',
        id: 'train',
        key: 'training',
        lineId: 'training-1',
        quantity: 1,
        price: 100,
        name: 'Training',
      },
    ];
    render(renderCheckout());
    expect(screen.queryByRole('group', { name: 'Delivery address' })).toBeNull();
    expect(screen.queryByRole('radio', { name: /Bank Transfer/i })).toBeNull();
    prepareContact();
    submit();
    const summary = (await screen.findByText(/Fix the highlighted/)).closest('[role="alert"]');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent('No online payment method is currently available.');
    expect(respond).not.toHaveBeenCalled();
    expect(cart.settleCheckout).not.toHaveBeenCalled();
  },
);

it('discards a domestic bank choice when a saved address switches to an international quote', async () => {
  auth.user = { id: 'address-owner', email };
  listAddresses.mockResolvedValueOnce([
    { id: 'home', country: 'LY', address_line_1: 'Home Street', city: 'Tripoli' },
    {
      id: 'abroad',
      country: 'US',
      address_line_1: 'Test Street',
      city: 'Albany',
      region: 'NY',
      postal_code: '12201',
    },
  ]);
  render(renderCheckout());
  const address = await screen.findByRole('combobox', { name: /Saved address/ });
  const bank = screen.getByRole('radio', { name: /Bank Transfer/i });
  fireEvent.click(bank);
  expect(bank).toBeChecked();
  change(address, 'abroad');
  expect(screen.getByRole('button', { name: /Request a shipping quote/ })).toBeEnabled();
  expect(screen.queryByRole('radio', { name: /Bank Transfer/i })).toBeNull();
  expect(field('address-line1')).toHaveValue('Test Street');
  expect(commerce.setCountryCode).toHaveBeenLastCalledWith('US');
  expect(respond).not.toHaveBeenCalled();
});
