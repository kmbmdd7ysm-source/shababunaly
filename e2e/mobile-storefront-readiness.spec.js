import { expect, test } from '@playwright/test';

const copy = {
  en: {
    shop: 'Shop now',
    browse: 'Browse products',
    products: 'Products',
    categories: 'Product categories',
    filters: 'Filters',
    close: 'Close',
  },
  ar: {
    shop: 'تسوق الآن',
    browse: 'تصفّح المنتجات',
    products: 'المنتجات',
    categories: 'فئات المنتجات',
    filters: 'الفلاتر',
    close: 'إغلاق',
  },
};

for (const [locale, labels] of Object.entries(copy)) {
  test(`mobile shopping path at 320px (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((lang) => localStorage.setItem('shababuna-language', lang), locale);
    await page.goto('/');
    const shop = page.getByRole('link', { name: labels.shop, exact: true });
    await expect(shop).toBeInViewport();
    await shop.click();
    await expect(page).toHaveURL(/\/shop$/);
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const browse = page.getByRole('link', { name: labels.browse });
    await expect(browse).toBeInViewport();
    await browse.click();
    await expect(page).toHaveURL(/\/shop#shop-catalog$/);
    await expect(
      page.getByRole('heading', { name: labels.products, exact: true }),
    ).toBeInViewport();
    expect(await page.locator('#shop-catalog article').count()).toBeGreaterThan(0);
    const categories = page.getByRole('navigation', { name: labels.categories });
    await expect(categories.locator('[aria-current="page"]')).toHaveAttribute('href', '/shop');
    const filters = page.getByRole('button', { name: labels.filters, exact: true });
    await expect(filters.locator('span').last()).toBeVisible();
    await filters.click();
    await expect(filters).toHaveAttribute('aria-expanded', 'true');
    const dialog = page.getByRole('dialog', { name: labels.filters });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: labels.close }).last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(filters).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      322,
    );
  });
}

for (const [locale, play, stop] of [
  ['en', 'Play video', 'Stop video'],
  ['ar', 'تشغيل الفيديو', 'إيقاف الفيديو'],
]) {
  test(`shop video plays by request on a phone (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((lang) => localStorage.setItem('shababuna-language', lang), locale);
    await page.goto('/shop');
    const hero = page.locator('.s2-shop-hero');
    await expect(hero.locator('img')).toHaveAttribute('src', '/media/hero-posters/shop.webp');
    await expect(hero.locator('video')).toHaveCount(0);
    await hero.getByRole('button', { name: play }).click();
    await expect(hero.locator('video')).toHaveAttribute('playsinline', '');
    await expect(hero.locator('video source').first()).toHaveAttribute(
      'src',
      '/media/hero-videos/shop.mp4',
    );
    await hero.getByRole('button', { name: stop }).click();
    await expect(hero.locator('video')).toHaveCount(0);
    await expect(hero.getByRole('button', { name: play })).toBeFocused();
  });
}

test('Arabic catalog search works without the unfiltered campaign', async ({ page }) => {
  await page.goto('/shop?q=%D9%83%D9%88%D8%A8%D9%8A');
  await expect(page.locator('.s2-shop-hero')).toHaveCount(0);
  await expect(
    page.locator('#shop-catalog').getByRole('link', { name: /Kobe/i }).first(),
  ).toBeVisible();
});

const item = {
  key: 'product:p014:black-M-retail',
  type: 'product',
  id: 'p014',
  slug: 'all-i-know-is-win-tee',
  name: { en: 'LHA Win Tee', ar: 'LHA Win Tee' },
  image: '/images/products/all-i-know-is-win-tee-black.webp',
  price: 20,
  size: 'M',
  color: 'black',
  sku: 'LHA-TEE-WIN-BL-M',
  maxStock: 99,
  inventoryTracking: false,
  minQuantity: 1,
  href: '/products/all-i-know-is-win-tee',
  quantity: 1,
  purchaseMode: 'retail',
  deliveryProfile: 'standard',
};

for (const coreCommerce of [false, true]) {
  test(`checkout follows core commerce readiness (${coreCommerce})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 740 });
    await page.addInitScript((row) => {
      localStorage.setItem('shababuna-cart:guest', JSON.stringify([row]));
    }, item);
    await page.route('**/api/readiness', (route) =>
      route.fulfill({
        status: 503,
        json: { ready: false, features: { core_commerce: coreCommerce } },
      }),
    );
    let submissions = 0;
    await page.route('**/api/order-intake', (route) => {
      submissions += 1;
      return route.abort();
    });
    const responded = page.waitForResponse('**/api/readiness');
    await page.goto('/checkout');
    await responded;
    if (coreCommerce) {
      await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toBeVisible();
    } else {
      await expect(page.getByText('Checkout is temporarily unavailable')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toHaveCount(0);
      await page.getByRole('link', { name: 'Back to bag' }).click();
      await expect(page).toHaveURL(/\/cart$/);
      await expect(
        page.locator('main').getByText('LHA Win Tee', { exact: true }).first(),
      ).toBeVisible();
    }
    expect(submissions).toBe(0);
  });
}

test('cash plans are visible only on eligible Libya delivery', async ({ page }) => {
  await page.addInitScript((row) => {
    localStorage.setItem(
      'shababuna-cart:guest',
      JSON.stringify([{ ...row, reservationAvailable: true }]),
    );
    localStorage.setItem('shababuna-checkout-country:guest', JSON.stringify('LY'));
  }, item);
  await page.route('**/api/readiness', (route) =>
    route.fulfill({ status: 200, json: { ready: true, features: { core_commerce: true } } }),
  );
  await page.route('**/api/order-intake', (route) => route.abort());
  await page.goto('/checkout');
  await page.locator('input[value="cash"]').check();
  const paymentPlan = page.getByRole('group', { name: 'Payment amount' });
  await expect(paymentPlan.getByRole('radio', { name: /50%/ })).toBeVisible();
  await expect(paymentPlan.getByRole('radio', { name: /100%/ })).toBeVisible();
  await page.locator('.country-combobox__trigger').click();
  const countrySearch = page.getByRole('combobox', { name: /Search countries/i });
  await countrySearch.fill('United States');
  await countrySearch.press('Enter');
  await expect(page.locator('input[value="cash"]')).toHaveCount(0);
  await expect(paymentPlan).toHaveCount(0);
});

for (const [locale, choose] of [
  ['en', 'Choose size'],
  ['ar', 'اختار المقاس'],
]) {
  test(`the mobile product action guides to the size picker before adding (${locale})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((lang) => {
      localStorage.setItem('shababuna-language', lang);
      localStorage.setItem('shababuna-commerce-welcome-v1', 'done');
    }, locale);
    await page.goto('/products/all-i-know-is-win-tee');
    const action = page.locator('.pdx-mobile-buybar button');
    await expect(action).toHaveText(choose);
    const sizes = page.locator('.pdx-sizes');
    const firstAvailable = sizes.locator('button:enabled').first();
    await action.click();
    await expect(firstAvailable).toBeFocused();
    await expect(firstAvailable).toBeInViewport();
    await expect(page.locator('.cart-drawer.open')).toHaveCount(0);
    const medium = sizes.getByRole('button', { name: 'M', exact: true });
    await medium.click();
    await expect(medium).toHaveAttribute('aria-pressed', 'true');
    await expect(action).not.toHaveText(choose);
    await action.click();
    await expect(page.locator('.cart-drawer.open')).toContainText('LHA Win Tee');
  });
}
