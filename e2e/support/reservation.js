import { expect } from '@playwright/test';

// Only this page has an available test offer. No production checkout flags are changed.
export async function addReservationProduct(page) {
  await page.route('**/api/store-catalog', (route) =>
    route.fulfill({
      json: {
        ok: true,
        capabilities: { cart: true, checkout: true, cod: true, internationalQuote: true },
        policy: { version: 1, rate: 9, deliveryLyd: 2000, freeUsd: 7000 },
        variants: [
          {
            slug: 'nike-kobe-3-protro-halo',
            sku: 'GOAT-K03-01-LISTED-COLORWAY-9',
            price: 135,
            preorder: true,
          },
        ],
      },
    }),
  );
  await page.goto('/products/nike-kobe-3-protro-halo');
  const size = page.getByRole('button', { name: '9', exact: true });
  // Center the target before WebKit tries to scroll it behind the fixed mobile bar.
  await size.evaluate((button) => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(size).toBeInViewport({ ratio: 1 });
  await size.click();
  await expect(size).toHaveAttribute('aria-pressed', 'true');
  // The mobile buy bar stays in view while the product images load.
  await page
    .getByRole('button', { name: /Order by reservation/i })
    .last()
    .click();
  // The cart is persisted after React commits the add. Reload only once this size is saved.
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage)
          .filter((key) => key.startsWith('shababuna-cart:'))
          .some((key) =>
            JSON.parse(localStorage.getItem(key) || '[]').some(
              (line) => line.sku === 'GOAT-K03-01-LISTED-COLORWAY-9' && line.quantity === 1,
            ),
          ),
      ),
    )
    .toBe(true);
  await page.goto('/checkout');
  await expect(page.getByRole('heading', { name: /Checkout/i })).toBeVisible();
}
