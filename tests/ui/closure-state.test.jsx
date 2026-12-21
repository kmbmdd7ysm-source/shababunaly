import { renderHook, act, cleanup } from '@testing-library/react';
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { CommerceProvider, useCommerce } from '../../src/context/CommerceContext';
import { LanguageProvider, useLanguage } from '../../src/context/LanguageContext';
import {
  readPendingCommercePreference,
  writePendingCommercePreference,
} from '../../src/services/commercePreferences';
import { STORAGE_KEYS } from '../../src/config';
const boundary = vi.hoisted(() => ({
  id: null,
  rate: vi.fn(),
  shipping: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
}));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: boundary.id ? { id: boundary.id } : null }),
}));
vi.mock('../../src/services/commerceSettings.ts', () => ({
  fetchUsdToLydRate: boundary.rate,
  fetchPublicShippingRates: boundary.shipping,
}));
vi.mock('../../src/services/sync/cloudState.ts', () => ({
  fetchProfile: boundary.read,
  updateCommercePreferences: boundary.save,
}));
const run = () => renderHook(useCommerce, { wrapper: CommerceProvider });
const advance = (time = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(time);
  });
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useFakeTimers();
  boundary.id = null;
  boundary.rate.mockResolvedValue(9);
  boundary.shipping.mockResolvedValue({});
  boundary.read.mockResolvedValue(null);
  boundary.save.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});
it('uses rounded catalog conversion until policy terms arrive and never refreshes over those terms', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const { result } = run();
  await advance();
  act(() => result.current.setCurrency('LYD'));
  expect(result.current.convert(0)).toBe(0);
  expect(result.current.convert(10.25, 'USD')).toBe(95);
  expect(result.current.convert('0.10', 'LYD')).toBe(5);
  await advance(300000);
  expect(boundary.rate).toHaveBeenCalledTimes(1);
  act(() =>
    result.current.acceptPolicy({
      version: 3,
      rate: 8,
      deliveryLyd: 2000,
      freeUsd: 7000,
    }),
  );
  visibility.mockReturnValue('visible');
  await advance(300000);
  expect(boundary.rate).toHaveBeenCalledTimes(1);
  expect(result.current.convert(10.25)).toBe(82);
});
it('ignores a failed shipping request retired when the visitor selects a different destination', async () => {
  const slow = Promise.withResolvers();
  boundary.shipping.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ TN: 25 });
  const { result } = run();
  await advance();
  act(() => result.current.setCountryCode('TN'));
  await advance();
  expect(result.current.shippingRates).toEqual({ TN: 25 });
  await act(async () => slow.reject(new Error('retired request')));
  expect(result.current.shippingRatesStatus).toBe('ready');
  expect(result.current.shippingRates).toEqual({ TN: 25 });
});
it.each(['success', 'error'])(
  'isolates the late profile %s from a prior login',
  async (outcome) => {
    const prior = Promise.withResolvers();
    boundary.id = 'former';
    boundary.read.mockReturnValueOnce(prior.promise).mockResolvedValueOnce({
      preferredCurrency: 'USD',
      preferredCountry: 'TN',
    });
    const { result, rerender } = run();
    await advance();
    boundary.id = 'current';
    rerender();
    await advance();
    expect(result.current.countryCode).toBe('TN');
    await act(async () =>
      outcome === 'success'
        ? prior.resolve({ preferredCountry: 'LY', preferredCurrency: 'LYD' })
        : prior.reject(new Error('expired')),
    );
    expect(result.current.preferenceStatus).toBe('synced');
    expect([result.current.currency, result.current.countryCode]).toEqual(['USD', 'TN']);
    expect(boundary.save).not.toHaveBeenCalled();
  },
);
it('replays a country-only change without replacing the account currency', async () => {
  boundary.id = 'club';
  writePendingCommercePreference(boundary.id, { preferredCountry: 'LY' });
  boundary.read.mockResolvedValue({
    preferredCountry: 'US',
    preferredCurrency: 'LYD',
  });
  const { result } = run();
  await advance(820);
  expect(result.current.countryCode).toBe('LY');
  expect(result.current.currency).toBe('LYD');
  expect(boundary.save).toHaveBeenCalledWith('club', {
    preferredCountry: 'LY',
  });
  expect(readPendingCommercePreference('club')).toBeNull();
});
it('retries a profile read after connection failure without publishing defaults', async () => {
  boundary.id = 'retry';
  boundary.read
    .mockRejectedValueOnce(new Error('temporary'))
    .mockResolvedValueOnce({ preferred_country: 'LY' });
  const { result } = run();
  await advance();
  expect(result.current.preferenceStatus).toBe('error');
  act(() => window.dispatchEvent(new Event('online')));
  await advance();
  expect(result.current.countryCode).toBe('LY');
  expect(boundary.read).toHaveBeenCalledTimes(2);
  act(() => window.dispatchEvent(new Event('online')));
  await advance();
  expect(boundary.read).toHaveBeenCalledTimes(2);
  expect(boundary.save).not.toHaveBeenCalled();
});
it('does not send a superseded pending update after an earlier write fails', async () => {
  boundary.id = 'shopper';
  const previous = Promise.withResolvers();
  boundary.save.mockReturnValueOnce(previous.promise);
  const { result } = run();
  await advance();
  act(() => result.current.setCountryCode('LY'));
  await advance(820);
  expect(boundary.save).toHaveBeenCalledTimes(1);
  act(() => result.current.setCountryCode('TN'));
  await advance(820);
  act(() => result.current.setCountryCode('EG'));
  await advance(820);
  await act(async () => previous.reject(new Error('prior update unavailable')));
  await advance();
  expect(boundary.save.mock.calls).toEqual([
    ['shopper', { preferredCountry: 'LY' }],
    ['shopper', { preferredCountry: 'EG' }],
  ]);
  expect(result.current.preferenceStatus).toBe('synced');
});
it('retains offline country on disk until the first successful retry', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  boundary.id = 'disconnected';
  const transaction = Promise.withResolvers();
  boundary.save.mockReturnValueOnce(transaction.promise);
  const { result } = run();
  await advance();
  act(() => result.current.setCountryCode('LY'));
  await advance(830);
  online.mockReturnValue(false);
  await act(async () => transaction.reject(new TypeError('offline')));
  expect(result.current.preferenceStatus).toBe('offline');
  expect(readPendingCommercePreference('disconnected')).toEqual({
    updatedAt: expect.any(Number),
    preferredCountry: 'LY',
  });
  online.mockReturnValue(true);
  act(() => window.dispatchEvent(new Event('online')));
  await advance(830);
  expect(boundary.save).toHaveBeenCalledTimes(2);
  expect(result.current.preferenceStatus).toBe('synced');
  expect(readPendingCommercePreference('disconnected')).toBeNull();
});
it('keeps an unmounted language consumer safe and normalizes a non-Arabic choice under the provider', () => {
  const fallback = renderHook(useLanguage);
  act(() => fallback.result.current.setLang('ar'));
  expect(fallback.result.current.lang).toBe('en');
  expect(localStorage.getItem(STORAGE_KEYS.language)).toBeNull();
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  const view = renderHook(useLanguage, { wrapper: LanguageProvider });
  expect(view.result.current.dir).toBe('rtl');
  act(() => view.result.current.setLang('en'));
  expect(document.documentElement.dir).toBe('ltr');
  expect(localStorage.getItem(STORAGE_KEYS.language)).toBe('en');
});
