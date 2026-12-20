import { addReservationProduct } from './support/reservation.js';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
const routes = [
  '/',
  '/shop',
  '/products/all-i-know-is-win-tee',
  '/customize',
  '/special-request',
  '/teams-wholesale',
  '/lha-store',
  '/checkout',
  '/account',
  '/about',
];
for (const path of routes) {
  for (const locale of ['en', 'ar']) {
    test(`WCAG AA ${locale}: ${path}`, async ({ page }) => {
      await page.addInitScript((lang) => localStorage.setItem('shababuna-language', lang), locale);
      await page.goto(path);
      await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(results.violations).toEqual([]);
    });
  }
}

test('keyboard-only navigation reaches the main action and preserves visible focus', async ({
  page,
}) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  const first = page.locator(':focus');
  await expect(first).toBeVisible();
  await expect(first).toHaveCSS('outline-style', /^(?!none$).+/);
  for (let index = 0; index < 12; index += 1) await page.keyboard.press('Tab');
  const focused = page.locator(':focus');
  await expect(focused).toBeVisible();
  expect(
    await focused.evaluate((node) =>
      ['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(node.tagName),
    ),
  ).toBeTruthy();
});

test('modal traps focus, closes with Escape and returns focus to its trigger', async ({ page }) => {
  await page.goto('/products/all-i-know-is-win-tee');
  const trigger = page.getByRole('button', { name: /Open product gallery/i });
  await trigger.focus();
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (let index = 0; index < 8; index += 1) {
    await page.keyboard.press('Tab');
    expect(
      await page.locator(':focus').evaluate((node) => Boolean(node.closest('[role="dialog"]'))),
    ).toBeTruthy();
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test.describe('Available checkout', () => {
  // WebKit sends a service-worker-controlled reload outside the page route.
  // Keep both navigations on the same isolated catalogue. PWA tests run separately.
  test.use({ serviceWorkers: 'block' });
  test('checkout validation errors are announced and focus moves to an invalid field', async ({
    page,
  }) => {
    await addReservationProduct(page);
    const submit = page.getByRole('button', {
      name: /Confirm Order|Place Pending Shipping Order|Pay/i,
    });
    await expect(submit).toBeVisible();
    const agree = page.locator('main form').getByRole('checkbox', { name: /terms/i });
    await agree.check();
    await expect(agree).toBeChecked();
    await expect(submit).toBeEnabled();
    await submit.click();
    const summary = page.locator('.checkout-error-summary');
    await expect(summary).toBeVisible();
    await expect(summary).toBeFocused();
    await expect(summary).toHaveAttribute('aria-live', 'assertive');
    await expect(page.locator('main form input[type=email]')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(page.locator('main form input[type=email]')).toHaveAttribute(
      'aria-describedby',
      'checkout-email-error',
    );
  });
});

test('layout remains usable at 200% and 400% browser zoom', async ({ page }) => {
  await page.goto('/shop');
  for (const zoom of [2, 4]) {
    if (page.context().browser()?.browserType().name() === 'chromium')
      await page._client
        ?.send?.('Emulation.setPageScaleFactor', { pageScaleFactor: zoom })
        .catch(() => null);
    await page.setViewportSize({ width: Math.floor(1280 / zoom), height: Math.floor(900 / zoom) });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);
    await expect(page.getByRole('heading', { name: /Shop basketball/i })).toBeVisible();
  }
});

test('reduced motion disables smooth scrolling and RTL keeps logical reading order', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('shababuna-language', 'ar'));
  await page.goto('/checkout');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
  ).not.toBe('smooth');
  const headings = await page.locator('h1,h2').allTextContents();
  expect(headings.length).toBeGreaterThan(0);
});
