import { test, expect } from '@playwright/test';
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
];
const viewports = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 834, height: 1112 },
  { name: 'desktop', width: 1440, height: 1000 },
];
for (const route of routes)
  for (const locale of ['en', 'ar'])
    for (const viewport of viewports) {
      test(`visual ${viewport.name} ${locale} ${route}`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.addInitScript(
          (lang) => localStorage.setItem('shababuna-language', lang),
          locale,
        );
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto(route);
        await expect(page.locator('main h1').first()).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        // Decode offscreen images before a full-page screenshot. Reduced motion
        // is set before scripts start so decorative videos use the static state.
        await page.evaluate(async () => {
          const images = Array.from(document.images);
          for (const image of images) image.loading = 'eager';
          await Promise.allSettled(images.map((image) => image.decode()));
          await document.fonts.ready;
        });
        const slug = route === '/' ? 'home' : route.slice(1).replaceAll('/', '-');
        await expect(page).toHaveScreenshot(`${slug}-${locale}-${viewport.name}.png`, {
          fullPage: true,
          animations: 'disabled',
          maxDiffPixelRatio: 0.015,
        });
      });
    }
