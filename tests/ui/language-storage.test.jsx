import { render, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LanguageProvider, useLanguage } from '../../src/context/LanguageContext';
function Toggle() {
  const { lang, setLang } = useLanguage();
  return <button onClick={() => setLang('ar')}>{lang}</button>;
}
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem('shababuna-language');
  document.documentElement.dir = 'ltr';
  document.body.dir = 'ltr';
});
it('does not write on mount and saves only an explicit language choice', () => {
  const write = vi.spyOn(Storage.prototype, 'setItem');
  render(
    <LanguageProvider>
      <Toggle />
    </LanguageProvider>,
  );
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button'));
  expect(write).toHaveBeenCalledWith('shababuna-language', 'ar');
  expect(document.documentElement.dir).toBe('rtl');
});
it('still permits selection when storage is blocked', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  render(
    <LanguageProvider>
      <Toggle />
    </LanguageProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'en' }));
  expect(document.documentElement.dir).toBe('rtl');
});
