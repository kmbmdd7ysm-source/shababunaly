import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, test, expect, vi } from 'vitest';
import ShippingQuote from '../../src/components/account/ShippingQuote';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';

const number = 'SHB-20261220-0012345';
const offered = {
  reference: 'SH-QTE-INT-20261220-0012345-000001',
  status: 'SENT',
  total: 7540,
  shipping: 540,
  minDays: 3,
  maxDays: 9,
  message: 'Tracked',
  validUntil: new Date(Date.now() + 3600000).toISOString(),
};
const result = (offer, extra = {}) => ({
  ok: true,
  json: async () => ({ number, merchandise: 7000, currency: 'USD', history: [offer], ...extra }),
});
const mount = (refreshOrder = vi.fn()) =>
  render(
    <LanguageProvider>
      <ShippingQuote
        number={number}
        accountId={null}
        accessToken="bound-token"
        refreshOrder={refreshOrder}
      />
    </LanguageProvider>,
  );

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem(STORAGE_KEYS.language);
});

test('requires a fresh, priced offer and a separate payment choice', async () => {
  const accepted = { ...offered, status: 'ACCEPTED' };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(result({ status: 'DRAFT', reference: 'DRAFT', total: null }))
    .mockResolvedValueOnce(result(offered))
    .mockResolvedValueOnce(result(accepted, { bankAvailable: true }))
    .mockResolvedValueOnce(result(accepted, { payable: true }));
  vi.stubGlobal('fetch', fetch);
  const refresh = vi.fn();
  mount(refresh);
  await screen.findByText(/checking delivery costs/);
  expect(screen.queryByText('0.00 USD')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh quote' }));
  await screen.findByText('75.40 USD');
  expect(screen.getByText('5.40 USD')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Accept quote' }));
  await screen.findByText('Quote accepted. No payment collected.');
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({
    number,
    action: 'accept',
    currency: 'USD',
    total: 7540,
    reference: offered.reference,
    accessToken: 'bound-token',
  });
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Continue with bank transfer' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(JSON.parse(fetch.mock.calls[3][1].body).action).toBe('bank_transfer');
});
test('a stale offer cannot be accepted after conflict or expiry', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(result(offered))
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce(result({ ...offered, status: 'EXPIRED' })),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Accept quote' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('could not verify');
  expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh quote' }));
  await screen.findByText(/quote has expired/);
  expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
});
test('Arabic decision controls decline without showing a payment action', async () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(result(offered))
      .mockResolvedValueOnce(result({ ...offered, status: 'REJECTED' })),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'رفض العرض' }));
  expect(await screen.findByText(/تم رفض العرض/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'المتابعة بحوالة مصرفية' })).toBeNull();
});
