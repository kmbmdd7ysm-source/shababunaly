import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());
});

for (const [language, query, searchLabel, resetLabel, emptyLabel] of [
  ['en', 'all i know is win', 'Search Shababuna', 'Clear search filters', 'No results.'],
  ['ar', 'تيشيرت', 'ابحث في شبابنا', 'امسح فلاتر البحث', 'لا توجد نتائج.'],
]) {
  test(`keeps the ${language} search term when clearing restrictive filters`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((lang) => localStorage.setItem('shababuna-language', lang), language);
    const params = new URLSearchParams({ q: query, type: 'pages', brand: 'Nike' });
    await page.goto(`/search?${params}`);
    await expect(page.getByRole('heading', { name: emptyLabel })).toBeVisible();
    const reset = page.getByRole('button', { name: resetLabel });
    await reset.focus({ timeout: 4000 });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('searchbox', { name: searchLabel })).toBeFocused();
    await expect(page.getByRole('searchbox', { name: searchLabel })).toHaveValue(query);
    await expect(page.getByRole('heading', { name: emptyLabel })).toHaveCount(0);
    await expect(page.locator('a[href="/products/all-i-know-is-win-tee"]').first()).toBeVisible();
    expect([...new URL(page.url()).searchParams]).toEqual([['q', query]]);
    await page.reload();
    await expect(page.locator('a[href="/products/all-i-know-is-win-tee"]').first()).toBeVisible();
  });
}

test('retains the special-request link for a truly unmatched search', async ({ page }) => {
  await page.goto('/search?q=unmatchedplaceholderrecord');
  await expect(page.getByRole('heading', { name: 'No results.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Send a product request' })).toHaveAttribute(
    'href',
    '/special-request',
  );
  await expect(page.getByRole('button', { name: 'Clear search filters' })).toHaveCount(0);
});
