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
        await page.addInitScript((lang) => {
          localStorage.setItem('shababuna-language', lang);
          // Use a returning visitor in every project, independent of render speed.
          localStorage.setItem('shababuna-commerce-welcome-v1', 'done');
        }, locale);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.clock.setFixedTime(new Date('2026-12-19T12:00:00Z'));
        // A public, read-only catalogue with no live supplier or account data.
        await page.route('**/api/store-catalog', (request) =>
          request.fulfill({ json: { ok: false, configured: false } }),
        );
        await page.goto(route, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        await expect(page.locator('#home-opening')).toBeHidden();
        await page.locator('.deferred-footer').scrollIntoViewIfNeeded();
        await expect(page.locator('.deferred-footer footer')).toBeVisible();
        await page.evaluate(async () => {
          window.scrollTo({ top: 0, behavior: 'instant' });
          await Promise.all(
            Array.from(document.images, async (image) => {
              if (!image.getClientRects().length || !image.getAttribute('src')) return;
              image.loading = 'eager';
              // Full-page captures must repaint decoded images outside the viewport.
              image.decoding = 'sync';
              await image.decode().catch(() => {
                if (image.isConnected && image.getClientRects().length && !image.naturalWidth)
                  throw new Error('Image unavailable: ' + image.currentSrc);
              });
            }),
          );
          await document.fonts.ready;
          for (const video of document.querySelectorAll('video')) {
            video.pause();
            if (video.readyState >= 1 && video.currentTime) video.currentTime = 0;
          }
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        ).toBeLessThanOrEqual(1);
        const slug = route === '/' ? 'home' : route.slice(1).replaceAll('/', '-');
        await expect(page).toHaveScreenshot(`${slug}-${locale}-${viewport.name}.png`, {
          timeout: 45_000,
          fullPage: true,
          scale: 'css',
          animations: 'disabled',
          maxDiffPixelRatio: 0.015,
        });
      });
    }
