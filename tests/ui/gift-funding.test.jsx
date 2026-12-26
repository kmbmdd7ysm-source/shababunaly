import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import GiftCardsPage from '../../src/pages/GiftCardsPage';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';

const context = vi.hoisted(() => ({ currency: 'LYD', user: null }));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => context }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => context }));

const options = {
  issuing: true,
  redeeming: true,
  custom: true,
  basisPoints: 500,
  bankAvailable: true,
  limit: { min: 100, max: 500000, denominations: [10000, 20000] },
};
const reference = 'GC-1234567890ABCDEF';
const storage = 'shababuna:gift:reference:';
const email = 'fixture@example.invalid';
const pending = {
  reference,
  state: 'AWAITING_FUNDING',
  method: 'bank_transfer',
  amount: 20000,
  currency: 'LYD',
  fundingState: 'AWAITING_BANK_INSTRUCTIONS',
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
};
const bank = {
  currency: 'LYD',
  hours: 24,
  account: 'Synthetic account',
  identifier: 'Fixture identifier',
  bank: 'Fixture bank',
  beneficiary: 'Fixture beneficiary',
  instructions: 'Include the gift reference',
  reference: 'Gift',
};
const payable = { ...pending, bank, fundingState: 'AWAITING_TRANSFER' };
const ok = (result) => ({ ok: true, json: async () => ({ ok: true, result }) });
const open = (...responses) => {
  const fetch = vi.fn();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  const view = render(
    <MemoryRouter>
      <LanguageProvider>
        <GiftCardsPage />
      </LanguageProvider>
    </MemoryRouter>,
  );
  return { ...view, fetch, call: (n) => JSON.parse(fetch.mock.calls[n][1].body) };
};
const field = (name) => screen.getByLabelText(name);
const set = (name, value) => fireEvent.change(field(name), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const eligible = () => fireEvent.click(field(/Gift delivery is in Libya/));
const button = () => screen.getByRole('button', { name: 'Request funding' });
const payer = () => {
  fireEvent.click(field('For myself'));
  set('Your name', 'Fixture Sender');
  if (!context.user) set('Your email', email);
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  context.user = null;
  sessionStorage.clear();
  localStorage.removeItem(STORAGE_KEYS.language);
});
test('gift funding works without a personal name and copies only the released IBAN', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  sessionStorage.setItem(storage + 'guest', reference);
  const account = 'LY' + '0'.repeat(23);
  open(ok(options), ok({ ...payable, bank: { ...bank, account, beneficiary: undefined } }));
  await screen.findByText(account);
  expect(screen.queryByText(bank.identifier)).toBeNull();
  expect(screen.getByLabelText(/Receipt photo/)).toBeEnabled();
  expect(writeText).not.toHaveBeenCalled();
  click('Copy IBAN');
  await screen.findByText('Copied');
  expect(writeText).toHaveBeenCalledExactlyOnceWith(account);
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(account);
});

test('a guest explicitly confirms Libya, retries a lost request under its original operation, then refreshes the same payment after staff setup', async () => {
  const { call, fetch } = open(
    ok(options),
    { ok: false },
    ok(pending),
    ok({ ...payable, rejection: 'Unreadable photo' }),
  );
  await screen.findByLabelText('Funding method');
  expect(screen.queryByRole('option', { name: 'Bank Transfer' })).toBeNull();
  expect(button()).toBeDisabled();
  payer();
  eligible();
  set('Funding method', 'bank_transfer');
  eligible();
  expect(field('Funding method')).toHaveValue('cash');
  eligible();
  set('Funding method', 'bank_transfer');
  click('Request funding');
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be sent');
  // The remounted verification widget issues its next token in an effect.
  // The error becomes visible before the retry is necessarily enabled.
  expect(fetch).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(button()).toBeEnabled());
  click('Request funding');
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  expect(await screen.findByText('Awaiting bank instructions')).toBeVisible();
  expect(screen.getByText(/Wait for verified/)).toBeVisible();
  expect(screen.getByText(/Request expires/)).toBeVisible();
  expect(screen.queryByText(/cash collection/)).toBeNull();
  expect(screen.queryByLabelText(/Receipt photo/)).toBeNull();
  expect(call(1)).toMatchObject({
    action: 'request',
    formType: 'gift_card_request',
    guestContext: expect.any(String),
    details: {
      method: 'bank_transfer',
      country: 'LY',
      currency: 'LYD',
      amount: 20000,
      senderEmail: email,
      recipientEmail: email,
      recipientName: 'Fixture Sender',
      operation: expect.any(String),
    },
  });
  expect(call(2)).toEqual(call(1));
  expect(sessionStorage.getItem(storage + 'guest')).toBe(reference);
  click('Refresh status');
  expect(await screen.findByText(bank.account)).toBeVisible();
  expect(screen.getByText(bank.identifier)).toBeVisible();
  expect(document.body.textContent).not.toContain(bank.beneficiary);
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(
    /Fixture beneficiary|Synthetic account/,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Unreadable photo');
  expect(field(/Receipt photo/)).toBeEnabled();
  expect(call(3)).toEqual({ action: 'status', guestContext: call(1).guestContext, reference });
  expect(fetch).toHaveBeenCalledTimes(4);
  click('New gift card');
  expect(field('Funding method')).toHaveValue('cash');
  expect(field(/Gift delivery is in Libya/)).not.toBeChecked();
  expect(sessionStorage.getItem(storage + 'guest')).toBeNull();
});
test('cash for an account retains recipient details, presets and delivery date without adding a bank destination', async () => {
  context.user = { id: 'local', email };
  const { call } = open(
    ok({ ...options, custom: false, bankAvailable: false }),
    ok({ ...pending, method: 'cash', amount: 10000, fundingState: undefined }),
  );
  await screen.findByLabelText('Funding method');
  expect(screen.queryByLabelText(/Gift delivery is in Libya/)).toBeNull();
  expect(screen.queryByLabelText(/Custom amount/)).toBeNull();
  expect(field('Your email')).toHaveAttribute('readonly');
  click('100 LYD');
  set('Recipient name', 'Recipient');
  set('Recipient email', 'other@example.invalid');
  set('Your name', 'Sender');
  set(/Preferred delivery date/, '2099-11-21');
  set(/Gift message/, 'Happy birthday');
  click('Request funding');
  expect(await screen.findByText(/cash collection/)).toBeVisible();
  expect(call(1)).toMatchObject({
    accountId: 'local',
    details: {
      method: 'cash',
      amount: 10000,
      recipientName: 'Recipient',
      recipientEmail: 'other@example.invalid',
      message: 'Happy birthday',
      deliveryDate: '2099-11-21',
    },
  });
  expect(call(1)).not.toHaveProperty('guestContext');
  expect(call(1).details).not.toHaveProperty('country');
  expect(sessionStorage.getItem(storage + 'local')).toBe(reference);
});
test('invalid options recover on retry, and custom amount limits block malformed and out-of-range values', async () => {
  const { fetch } = open(
    ok({}),
    ok({ ...options, limit: { ...options.limit, denominations: [10000] } }),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not refresh');
  click('Retry');
  await screen.findByLabelText('Funding method');
  payer();
  const amount = screen.getByRole('textbox', { name: /Custom amount/ });
  expect(amount).toHaveValue('100');
  for (const invalid of ['0.99', '5.011', '5000.01', '0..2', 'text']) {
    fireEvent.change(amount, { target: { value: invalid } });
    expect(button()).toBeDisabled();
    fireEvent.submit(button().form);
    expect(screen.getByText(/valid gift-card value/)).toBeVisible();
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  fireEvent.change(amount, { target: { value: '5000.00' } });
  expect(button()).toBeEnabled();
});
test.each([
  { reference: 'GC-INVALID' },
  { amount: 1 },
  { currency: 'USD' },
  { method: 'bank_transfer' },
])('declines unexpected request response %j', async (mismatch) => {
  const card = { ...pending, method: 'cash', ...mismatch };
  open(ok(options), ok(card));
  await screen.findByLabelText('Funding method');
  payer();
  click('Request funding');
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be sent');
  expect(sessionStorage.getItem(storage + 'guest')).toBeNull();
  expect(screen.queryByText(/cash collection/)).toBeNull();
});
test.each([
  ['waiting with stray instructions', { ...pending, bank }],
  ['wrong currency', { ...payable, bank: { ...bank, currency: 'USD' } }],
  ['missing account', { ...payable, bank: { ...bank, account: '' } }],
  ['server expiry', { ...payable, fundingState: 'PAYMENT_EXPIRED' }],
  ['invalid expiry', { ...payable, expiresAt: 'invalid' }],
])('never shows a payment destination or upload form for %s', async (_, card) => {
  sessionStorage.setItem(storage + 'guest', reference);
  open(ok(options), ok(card));
  await screen.findByText('Gift card request');
  expect(screen.queryByText(bank.account)).toBeNull();
  expect(screen.queryByText(bank.identifier)).toBeNull();
  expect(screen.queryByLabelText(/Receipt photo/)).toBeNull();
  expect(screen.queryByText(/cash collection/)).toBeNull();
});
test('an open request hides bank details and evidence controls at the deadline in Arabic', async () => {
  vi.useFakeTimers();
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  sessionStorage.setItem(storage + 'guest', reference);
  open(ok(options), ok({ ...payable, expiresAt: new Date(Date.now() + 10000).toISOString() }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText(bank.account)).toBeVisible();
  expect(field(/صورة الإيصال/)).toBeEnabled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(screen.queryByText(bank.account)).toBeNull();
  expect(screen.queryByLabelText(/صورة الإيصال/)).toBeNull();
  expect(screen.getByText(/انتهت مهلة التحويل/)).toBeVisible();
});
test('a mismatched saved reference does not reveal another card and recovery can retry', async () => {
  sessionStorage.setItem(storage + 'guest', reference);
  open(ok(options), ok({ ...payable, reference: 'GC-0000000000000000' }), ok(options), ok(pending));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not refresh');
  expect(screen.queryByText(bank.account)).toBeNull();
  click('Retry');
  expect(await screen.findByText('Awaiting bank instructions')).toBeVisible();
});
test('account switching ignores stale status and options and does not reopen a guest card', async () => {
  let done;
  const later = new Promise((resolve) => {
    done = resolve;
  });
  sessionStorage.setItem(storage + 'guest', reference);
  const { rerender } = open(later, later, ok({ ...options, issuing: false }));
  context.user = { id: 'other', email };
  rerender(
    <MemoryRouter>
      <LanguageProvider>
        <GiftCardsPage />
      </LanguageProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByText(/New cards are temporarily unavailable/)).toBeVisible();
  await act(async () => {
    done(ok(payable));
    await later;
  });
  expect(screen.queryByText(bank.account)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});
test('late guest request failures cannot overwrite a new account’s active form', async () => {
  let fail;
  const later = new Promise((_resolve, reject) => {
    fail = reject;
  });
  sessionStorage.setItem(storage + 'guest', reference);
  const { rerender } = open(later, later, ok(options));
  context.user = { id: 'other', email };
  rerender(
    <MemoryRouter>
      <LanguageProvider>
        <GiftCardsPage />
      </LanguageProvider>
    </MemoryRouter>,
  );
  await screen.findByLabelText('Funding method');
  await act(async () => {
    fail(new Error('stale'));
    await later.catch(() => {});
  });
  expect(field('Your email')).toHaveValue(email);
  expect(screen.queryByRole('alert')).toBeNull();
});
