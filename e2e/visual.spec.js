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
        // Reference the returning-shopper state. Otherwise the first-visit currency
        // welcome opens after 15 seconds, making slower full-page captures nondeterministic.
        await page.addInitScript((lang) => {
          localStorage.setItem('shababuna-language', lang);
          localStorage.setItem('shababuna-commerce-welcome-v1', 'done');
        }, locale);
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

          // Prime the compositor at every vertical band. A decoded image can
          // still be absent from the first offscreen full-page raster tile.
          const settlePaint = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const step = Math.max(1, Math.floor(innerHeight * 0.8));
          const scrollHeight = document.documentElement.scrollHeight;
          for (let y = 0; y < scrollHeight; y += step) {
            scrollTo({ top: y, left: 0, behavior: 'instant' });
            await settlePaint();
          }
          scrollTo({ top: 0, left: 0, behavior: 'instant' });
          await settlePaint();
        });
        const slug = route === '/' ? 'home' : route.slice(1).replaceAll('/', '-');
        await expect(page).toHaveScreenshot(`${slug}-${locale}-${viewport.name}.png`, {
          fullPage: true,
          animations: 'disabled',
          timeout: 20_000,
          maxDiffPixelRatio: 0.015,
        });
      });
    }
