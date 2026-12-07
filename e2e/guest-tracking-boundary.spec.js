import { expect, test } from '@playwright/test';

// Keep mocked guest requests observable after a service worker takes control.
test.use({ serviceWorkers: 'block' });

const number = 'SHB-20261207-0000001';
const email = 'guest@example.invalid';

for (const [locale, label, invalid, missing, limited, down] of [
  [
    'en',
    'Track Order',
    'Check the order number',
    'No matching order',
    'Too many attempts',
    'temporarily unavailable',
  ],
  ['ar', 'تتبّع الطلب', 'تأكد من صيغة', 'ما لقيناش طلب مطابق', 'المحاولات كثيرة', 'مش متاح توا'],
]) {
  test(`compact guest tracking distinguishes four offline fixture outcomes (${locale})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((lang) => {
      localStorage.setItem('shababuna-language', lang);
      localStorage.setItem('shababuna-commerce-welcome-v1', 'done');
    }, locale);
    let calls = 0;
    let status = 200;
    await page.route('**/api/guest-order-access', (r) => {
      calls++;
      return r.fulfill({ status, json: { ok: status === 200, order: null } });
    });
    await page.goto('/order-tracking');
    const submit = page.getByRole('button', { name: label, exact: true });
    await expect(submit).toBeVisible();
    const rect = await submit.boundingBox();
    expect(rect.y + rect.height).toBeLessThan(750);
    const orderField = page.locator('[data-field="order-number"] input');
    await submit.click();
    await expect(page.getByRole('alert').getByText(invalid, { exact: false })).toBeVisible();
    await expect(orderField).toBeFocused();
    expect(calls).toBe(0);
    await orderField.fill(number);
    await page.locator('[data-field="email"] input').fill(email);
    for (const [code, message] of [
      [200, missing],
      [429, limited],
      [503, down],
    ]) {
      status = code;
      await submit.click();
      await expect(page.getByRole('alert').getByText(message, { exact: false })).toBeVisible();
    }
    expect(calls).toBe(3);
  });
}

test('direct receipt requires confirmation and never restores a stored raw snapshot', async ({
  page,
}) => {
  await page.addInitScript((ref) => {
    sessionStorage.setItem(
      'shababuna-order-snapshot:' + ref,
      JSON.stringify({ orderNumber: ref, itemName: 'FAKE CACHE ONLY' }),
    );
    sessionStorage.setItem('shababuna-order-access:' + ref, 'offline-fixture-token');
  }, number);
  await page.route('**/api/guest-order-access', (r) =>
    r.fulfill({ status: 200, json: { ok: true, order: null } }),
  );
  await page.goto('/order-tracking/' + number);
  await expect(page.getByRole('alert')).toContainText('No matching order');
  await expect(page.locator('.order-detail')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Order email' })).toBeVisible();
  expect(
    await page.evaluate((ref) => sessionStorage.getItem('shababuna-order-access:' + ref), number),
  ).toBeNull();
});

test('verified session-only receipt works on navigation but is not written to disk', async ({
  page,
}) => {
  await page.route('**/api/guest-order-access', (route) =>
    route.fulfill({
      status: 200,
      json: {
        ok: true,
        accessToken: '',
        sessionOnly: true,
        order: { order_number: number, order_status: 'confirmed' },
      },
    }),
  );
  await page.goto('/order-tracking');
  await page.locator('[data-field="order-number"] input').fill(number);
  await page.locator('[data-field="email"] input').fill(email);
  await page.getByRole('button', { name: 'Track Order', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(number + '$'));
  await expect(page.locator('.order-detail')).toBeVisible();
  const stored = await page.evaluate(
    (ref) => ({
      raw: sessionStorage.getItem('shababuna-order-snapshot:' + ref),
      token: sessionStorage.getItem('shababuna-order-access:' + ref),
      routerOrder: history.state?.usr?.verifiedOrder ?? null,
    }),
    number,
  );
  expect(stored).toEqual({ raw: null, token: null, routerOrder: null });
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Order email' })).toBeVisible();
  await expect(page.locator('.order-detail')).toHaveCount(0);
});
