import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import {
  visualCases,
  visualFileName,
  visualSnapshotSettings,
} from '../scripts/visual-baseline-contract.mjs';

const snapshots = visualSnapshotSettings();
for (const { route, locale, viewport, name } of visualCases) {
  test(`visual ${viewport.name} ${locale} ${route}`, async ({ page }, info) => {
    if (!snapshots.unsigned && info.config.updateSnapshots !== 'none')
      throw new Error(
        'Reviewed visual references are read-only. Use the unsigned capture command.',
      );
    expect(info.snapshotPath(name, { kind: 'screenshot' })).toBe(
      resolve(snapshots.directory, visualFileName(name, info.project.name)),
    );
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
    await expect(page).toHaveScreenshot(name, {
      fullPage: true,
      animations: 'disabled',
      timeout: 20_000,
      maxDiffPixelRatio: 0.015,
    });
  });
}
