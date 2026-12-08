import { expect, test } from '@playwright/test';

const routes = [
  ['en', 'Shopping path', 'Shop', 'Product', 'Bag'],
  ['ar', 'مسار التسوق', 'المتجر', 'المنتج', 'الحقيبة'],
];

for (const [locale, label, shopText, productText, bagText] of routes) {
  for (const width of [390, 1440]) {
    test(`shop to bag follows the same wayfinding at ${width}px (${locale})`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript((lang) => {
        localStorage.setItem('shababuna-language', lang);
        localStorage.setItem('shababuna-commerce-welcome-v1', 'done');
        localStorage.setItem('shababuna-checkout-country:guest', JSON.stringify('LY'));
      }, locale);
      await page.route('**/api/order-intake', (route) => route.abort());
      await page.goto('/shop');
      const nav = page.getByRole('navigation', { name: label });
      await expect(nav.locator('[aria-current="step"]')).toHaveText(new RegExp(shopText));
      const skip = page.locator('#skip-link');
      await expect(skip).toHaveCSS('clip-path', 'inset(50%)');
      await page.keyboard.press('Tab');
      await expect(skip).toBeFocused();
      await expect(skip).toHaveCSS('clip-path', 'none');
      await page.keyboard.press('Enter');
      await expect(page.locator('#main-content')).toBeFocused();
      if (width === 390) {
        const poster = page.locator('.s2-shop-hero img');
        await expect(poster).toHaveAttribute('src', '/media/hero-posters/shop.webp');
        const heroSize = await page.locator('.s2-shop-hero').boundingBox();
        expect(heroSize?.height).toBeLessThan(335);
      }

      await page.goto('/shop?q=win');
      await page.locator('#shop-catalog a[href="/products/all-i-know-is-win-tee"]').first().click();
      await expect(page).toHaveURL(/\/products\/all-i-know-is-win-tee/);
      await expect(nav.locator('[aria-current="step"]')).toHaveText(new RegExp(productText));
      await expect(page.locator('main')).toHaveCount(1);
      const size = page.locator('.pdx-sizes').getByRole('button', { name: 'M', exact: true });
      await size.click();
      await expect(size).toHaveAttribute('aria-pressed', 'true');
      await page.locator('.pdx-purchase .pdx-add').click();
      await page.locator('.cart-drawer.open a[href="/cart"]').click();
      await expect(page).toHaveURL(/\/cart$/);
      await expect(nav.locator('[aria-current="step"]')).toHaveText(new RegExp(bagText));
      await expect(page.getByText('LHA Win Tee', { exact: true }).first()).toBeVisible();
      await expect(page.locator('.cc-cart-summary__checkout')).toBeVisible();
      await expect(nav.getByRole('link', { name: shopText })).toHaveAttribute('href', '/shop');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow).toBeLessThanOrEqual(2);
    });
  }
}

test('malformed public price filter and sort do not hide the catalog', async ({ page }) => {
  await page.goto('/shop?min=-5&max=Infinity&sort=unknown');
  await expect(page.locator('#shop-catalog article').first()).toBeVisible();
  await expect(page.locator('.sort-select select')).toHaveValue('featured');
});

test('cold Home and Shop do not request unused marketplace listings', async ({ page }) => {
  const marketRequests = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (/^\/api\/kobe-.*-catalog$/.test(pathname)) marketRequests.push(pathname);
  });

  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Shop now', exact: true })).toBeVisible();
  // A bounded negative check spans the former idle callback's 2.2s deadline.
  await page.waitForTimeout(2400);
  await page.getByRole('link', { name: 'Shop now', exact: true }).click();
  await expect(page.locator('#shop-catalog article').first()).toBeVisible();
  await page.waitForTimeout(2400);
  expect(marketRequests).toEqual([]);
});

for (const [locale, tracking, orderNumber, email] of [
  ['en', 'Track an order', 'Order number', 'Email'],
  ['ar', 'تتبّع طلبك', 'رقم الطلب', 'البريد الإلكتروني'],
]) {
  test(`Help opens guest order tracking without sign-in (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((lang) => localStorage.setItem('shababuna-language', lang), locale);
    await page.goto('/help');
    await page.getByRole('link', { name: tracking, exact: true }).click();
    await expect(page).toHaveURL(/\/order-tracking$/);
    await expect(page.getByRole('textbox', { name: orderNumber, exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: email, exact: true })).toBeVisible();
    // This deliberately stops before supplying or submitting any order data.
  });
}

for (const [label, viewport, expectedPoster] of [
  ['portrait phone', { width: 390, height: 844 }, 'home-portrait.webp'],
  ['landscape phone', { width: 690, height: 390 }, 'home.webp'],
  ['desktop', { width: 1440, height: 900 }, 'home.webp'],
]) {
  test(`home only requests its matching fallback poster on a ${label}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      localStorage.setItem('shababuna-commerce-welcome-v1', 'done');
    });
    const posterRequests = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (/^\/media\/hero-posters\/home(?:-portrait)?\.webp$/.test(path)) {
        posterRequests.push(path.split('/').at(-1));
      }
    });

    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Shop now', exact: true })).toBeVisible();
    const poster = page.locator('.s2-hero__poster');
    await expect(poster).toHaveAttribute('src', `/media/hero-posters/${expectedPoster}`);
    await expect
      .poll(() => poster.evaluate((image) => image.complete && image.naturalWidth > 0))
      .toBe(true);
    await expect(page.locator('.s2-hero video')).toHaveCount(0);
    expect(posterRequests).toEqual([expectedPoster]);
  });
}
