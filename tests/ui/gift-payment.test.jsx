import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import { GiftBalance, GiftFunding } from '../../src/pages/GiftFunding';
import GiftPayment from '../../src/pages/checkout/GiftPayment';

const code = 'ABCD-1234-ABCD-1234-ABCD-1234-ABCD-1234-ABCD-9876';
const reference = 'GC-1234567890ABCDEF';
const amount = { currency: 'LYD', merchandise: 10000, eligible: 10000, shipping: 2000 };
const preview = {
  currency: 'LYD',
  debit: 11500,
  discount: 500,
  remaining: 3500,
  cardCurrency: 'LYD',
  due: 0,
};
const accepted = (result) => ({ ok: true, json: async () => ({ ok: true, result }) });
const enabled = accepted({ redeeming: true });
const body = (api, n = 0) => JSON.parse(api.mock.calls[n][1].body);
const mockApi = (...responses) => {
  const api = vi.fn();
  for (const response of responses) api.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', api);
  return api;
};
const inputCode = (input, value = code) => fireEvent.change(input, { target: { value } });
const button = (name) => screen.getByRole('button', { name });
const pending = () => {
  let resolve;
  const promise = new Promise((_resolve) => {
    resolve = _resolve;
  });
  return { promise, resolve };
};
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem(STORAGE_KEYS.language);
  sessionStorage.removeItem('shababuna-checkout-context');
});

describe('Gift payment at checkout', () => {
  async function open(props = {}) {
    const onChange = vi.fn();
    const panel = (changes = {}) => (
      <LanguageProvider>
        <GiftPayment {...amount} onChange={onChange} disabled={false} {...props} {...changes} />
      </LanguageProvider>
    );
    const { rerender } = render(panel());
    fireEvent.click(await screen.findByText(/Use a gift card|استخدم بطاقة هدية/));
    const input = screen.getByLabelText(/Gift card code|رمز بطاقة الهدية/);
    return { onChange, input, update: (changes) => rerender(panel(changes)) };
  }

  test('uses the approved 5% merchandise discount, keeps delivery intact and removes the selection without debiting a card', async () => {
    const api = mockApi(enabled, accepted(preview));
    const { onChange, input, update } = await open();
    expect(input).toHaveAttribute('type', 'password');
    inputCode(input, '   ');
    expect(button('Check and apply')).toBeDisabled();
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(api).toHaveBeenCalledTimes(1);
    inputCode(input);
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    const totals = await screen.findByRole('status');
    expect(totals).toHaveTextContent('Discount on eligible items 5.00 LYD');
    expect(totals).toHaveTextContent('Gift payment 115.00 LYD');
    expect(totals).toHaveTextContent('To pay after gift card 0.00 LYD');
    expect(totals).toHaveTextContent('Card balance after confirmation 35.00 LYD');
    expect(body(api, 1)).toEqual({ action: 'preview', ...amount, code });
    expect(api.mock.calls[1][0]).toBe('/api/gift-card');
    expect(api.mock.calls[1][1]).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'same-origin',
    });
    expect(onChange).toHaveBeenLastCalledWith({
      giftCode: code,
      giftExpectedDebit: 11500,
      giftExpectedDiscount: 500,
    });
    expect(document.body.textContent).not.toContain(code);
    update({ disabled: true });
    expect(button('Remove card')).toBeDisabled();
    update({ disabled: false });
    fireEvent.click(button('Remove card'));
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(screen.getByLabelText('Gift card code')).toHaveValue('');
    expect(api).toHaveBeenCalledTimes(2);
  });

  test('announces partial funding and the balance in the original currency in Arabic', async () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    const api = mockApi(enabled, accepted({ ...preview, debit: 9500, due: 10000, remaining: 0 }));
    const { input, onChange } = await open({ merchandise: 20000, eligible: 20000, shipping: 0 });
    inputCode(input);
    fireEvent.click(button('تحقق وطبّق'));
    const totals = await screen.findByRole('status');
    expect(totals).toHaveTextContent('المتبقي للدفع 100.00 LYD');
    expect(totals).toHaveTextContent('خصم المنتجات المؤهلة 5.00 LYD');
    expect(totals).toHaveTextContent('رصيد البطاقة بعد التأكيد 0.00 LYD');
    expect(onChange).toHaveBeenLastCalledWith({
      giftCode: code,
      giftExpectedDebit: 9500,
      giftExpectedDiscount: 500,
    });
    expect(body(api, 1)).toMatchObject({ merchandise: 20000, eligible: 20000, shipping: 0 });
  });

  test('uses the server allocation on a mixed basket and discards a stale response after quantity changes', async () => {
    const delayed = pending();
    const api = mockApi(
      enabled,
      delayed.promise,
      accepted({ ...preview, due: 10000, remaining: 500, cardCurrency: 'USD' }),
    );
    const { input, onChange, update } = await open();
    inputCode(input);
    fireEvent.click(button('Check and apply'));
    expect(input).toBeDisabled();
    const busy = button('Checking…');
    fireEvent.click(busy);
    expect(api).toHaveBeenCalledTimes(2);
    update({ merchandise: 20000 });
    expect(input).toBeEnabled();
    await act(async () => {
      delayed.resolve(accepted(preview));
      await delayed.promise;
    });
    expect(onChange.mock.calls.every(([item]) => item === null)).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(button('Check and apply'));
    const amounts = await screen.findByRole('status');
    expect(amounts).toHaveTextContent('Card balance after confirmation 5.00 USD');
    expect(body(api, 2)).toMatchObject({ merchandise: 20000, eligible: 10000 });
    update({ merchandise: 20000, shipping: 0 });
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole('status')).toBeNull();
  });

  test.each([
    ['unexpected currency', { currency: 'USD' }],
    ['negative discount', { discount: -1 }],
    ['empty debit', { debit: 0 }],
    ['negative balance', { remaining: -1 }],
    ['fractional minor unit', { due: 0.5 }],
    ['amount mismatch', { debit: 11499 }],
  ])('declines a preview with %s and allows a fresh retry', async (_reason, override) => {
    mockApi(enabled, accepted({ ...preview, ...override }), accepted(preview));
    const { onChange, input } = await open();
    inputCode(input);
    fireEvent.click(button('Check and apply'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the code and balance');
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(input).toBeEnabled();
    fireEvent.click(button('Check and apply'));
    expect(await screen.findByRole('status')).toHaveTextContent('Gift payment 115.00 LYD');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('keeps the control closed after an unconfigured, failed or stale readiness check', async () => {
    const delayed = pending();
    const api = mockApi(delayed.promise, accepted({ redeeming: false }), { ok: false }, enabled);
    const changed = vi.fn();
    const panel = (currency) => (
      <GiftPayment {...amount} currency={currency} disabled={false} onChange={changed} />
    );
    const { rerender } = render(panel('USD'));
    rerender(panel('LYD'));
    await act(async () => {
      delayed.resolve(enabled);
      await delayed.promise;
    });
    expect(screen.queryByText('Use a gift card')).toBeNull();
    await act(async () => {
      rerender(panel('USD'));
    });
    expect(screen.queryByText('Use a gift card')).toBeNull();
    rerender(panel('LYD'));
    expect(await screen.findByText('Use a gift card')).toBeVisible();
    expect(api).toHaveBeenCalledTimes(4);
    expect(changed.mock.calls.every(([item]) => item === null)).toBe(true);
  });
});

describe('Funding and balance privacy', () => {
  const cash = {
    reference,
    method: 'cash',
    currency: 'USD',
    amount: 5000,
    state: 'AWAITING_FUNDING',
  };
  const transfer = {
    ...cash,
    method: 'bank_transfer',
    createdAt: new Date().toISOString(),
    bank: {
      bank: 'Test bank',
      beneficiary: 'Fixture',
      currency: 'USD',
      account: 'Test account',
      instructions: 'Include reference',
      reference: 'Fixture reference',
      hours: 24,
    },
  };
  function Funding({ initial, owner = null, done = vi.fn() }) {
    const [card, setCard] = useState(initial);
    return (
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <LanguageProvider>
          <GiftFunding card={card} owner={owner} setCard={setCard} done={done} />
        </LanguageProvider>
      </MemoryRouter>
    );
  }
  test('masks a funded balance, clears the code after success, and permits retry after a transient lookup failure', async () => {
    const delayed = pending();
    const api = mockApi({ ok: false }, delayed.promise);
    render(<GiftBalance />);
    fireEvent.click(screen.getByText('Check a gift card balance'));
    const input = screen.getByLabelText('Gift card code');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(button('Check balance')).toBeDisabled();
    fireEvent.submit(input.form);
    expect(api).not.toHaveBeenCalled();
    inputCode(input);
    fireEvent.click(button('Check balance'));
    expect(await screen.findByRole('status')).toHaveTextContent('Check the code');
    inputCode(input, code.toLowerCase());
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(button('Check balance'));
    expect(input).toBeDisabled();
    await act(async () => {
      delayed.resolve(accepted({ suffix: '9876', balance: 1234, currency: 'USD' }));
      await delayed.promise;
    });
    expect(await screen.findByRole('status')).toHaveTextContent('•••• 9876 · 12.34 USD');
    expect(body(api, 1)).toEqual({ action: 'balance', code: code.toLowerCase() });
    expect(input).toHaveValue('');
    expect(document.body.textContent).not.toContain(code);
  });

  test('requires the same reference and verified payment before showing a funded cash request', async () => {
    const active = { ...cash, state: 'ACTIVE' };
    const api = mockApi(
      accepted({ ...active, reference: 'GC-AAAAAAAAAAAAAAAA' }),
      accepted(active),
    );
    const done = vi.fn();
    render(<Funding initial={cash} done={done} />);
    expect(screen.getByRole('status')).toHaveTextContent('Awaiting payment');
    expect(screen.getByText(/staff verify payment/)).toBeVisible();
    expect(screen.queryByLabelText(/Receipt photo/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Contact Shababuna' })).toHaveAttribute(
      'href',
      '/contact',
    );
    fireEvent.click(button('Refresh status'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not refresh');
    expect(screen.getByRole('status')).toHaveTextContent('Awaiting payment');
    fireEvent.click(button('Refresh status'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Funded.'));
    expect(body(api, 0)).toMatchObject({
      action: 'status',
      reference,
      guestContext: expect.any(String),
    });
    expect(body(api, 1)).toEqual(body(api, 0));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(button('New gift card'));
    expect(done).toHaveBeenCalledTimes(1);
  });

  test('refuses expired bank instructions without exposing the old account or accepting uploads', () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    render(
      <Funding
        initial={{ ...transfer, createdAt: new Date(Date.now() - 25 * 3600000).toISOString() }}
      />,
    );
    expect(screen.getByText(/انتهت مهلة التحويل/)).toBeVisible();
    expect(screen.queryByText('Test account')).toBeNull();
    expect(screen.queryByLabelText(/صورة الإيصال/)).toBeNull();
    expect(button('تحديث الحالة')).toBeEnabled();
  });

  test('rejects invalid files, retries a lost receipt submission without reissuing a request and waits for a verified review', async () => {
    vi.stubGlobal('XMLHttpRequest', undefined);
    const underReview = accepted({ ...transfer, state: 'UNDER_REVIEW' });
    const delayed = pending();
    const api = mockApi({ ok: false }, delayed.promise, accepted({ ...transfer, state: 'ACTIVE' }));
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 1, height: 1, close }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
      drawImage() {},
      fillRect() {},
      getImageData: () => ({ data: new Uint8ClampedArray([12, 24, 36, 255]) }),
    }));
    render(<Funding initial={transfer} owner="account-1" />);
    expect(screen.getByText('Test account')).toBeVisible();
    const upload = screen.getByLabelText(/Receipt photo/);
    const send = button('Submit receipt for review');
    expect(send).toBeDisabled();
    fireEvent.change(upload, {
      target: { files: [new File(['text'], 'fake.txt', { type: 'text/plain' })] },
    });
    fireEvent.submit(send.closest('form'));
    expect(await screen.findByText(/Upload not confirmed/)).toBeVisible();
    expect(api).not.toHaveBeenCalled();
    fireEvent.change(upload, {
      target: { files: [new File(['image'], 'receipt.png', { type: 'image/png' })] },
    });
    await waitFor(() =>
      expect(screen.getByText('Preview receipt').closest('details')).not.toHaveAttribute('hidden'),
    );
    fireEvent.submit(send.closest('form'));
    expect(await screen.findByText(/Upload not confirmed/)).toBeVisible();
    expect(body(api)).toEqual({
      action: 'submit',
      accountId: 'account-1',
      reference,
      pixels: btoa(String.fromCharCode(0, 1, 0, 1, 12, 24, 36)),
    });
    fireEvent.submit(send.closest('form'));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(send).toBeDisabled();
    expect(upload).toBeDisabled();
    expect(button('New gift card')).toBeDisabled();
    expect(body(api, 1)).toEqual(body(api));
    expect(close).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('progressbar')).toBeVisible();
    await act(async () => {
      delayed.resolve(underReview);
      await delayed.promise;
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Receipt under review. Your balance is still pending.',
    );
    expect(screen.queryByLabelText(/Receipt photo/)).toBeNull();
    fireEvent.click(button('Refresh status'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Funded.'));
    expect(body(api, 2)).toEqual({ action: 'status', accountId: 'account-1', reference });
  });
  test('duplicate refresh clicks use one request and reject malformed status payloads', async () => {
    const wait = pending();
    const api = mockApi(wait.promise);
    render(<Funding initial={cash} />);
    const refresh = button('Refresh status');
    act(() => {
      refresh.click();
      refresh.click();
    });
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => {
      wait.resolve(accepted(null));
      await wait.promise;
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not refresh');
    expect(screen.getByRole('status')).toHaveTextContent('Awaiting payment');
  });
  test('an upload conflict or unexpected funded response cannot grant a gift card', async () => {
    vi.stubGlobal('XMLHttpRequest', undefined);
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockResolvedValue({ width: 1, height: 1, close: vi.fn() }),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage() {},
      fillRect() {},
      getImageData: () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }),
    });
    const api = mockApi({ ok: false, status: 409 }, accepted({ ...transfer, state: 'ACTIVE' }));
    render(<Funding initial={transfer} />);
    const input = screen.getByLabelText(/Receipt photo/);
    fireEvent.change(input, {
      target: { files: [new File(['fixture'], 'receipt.png', { type: 'image/png' })] },
    });
    fireEvent.submit(input.form);
    expect(await screen.findByText(/receipt was already used/)).toBeVisible();
    fireEvent.submit(input.form);
    expect(await screen.findByText(/Upload not confirmed/)).toBeVisible();
    expect(api).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Funded\./)).toBeNull();
    expect(screen.getByText('Awaiting payment')).toBeVisible();
  });
});
