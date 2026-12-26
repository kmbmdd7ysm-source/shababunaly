import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const number = 'SHB-20261221-0000123';
const sku = 'GOAT-K03-01-LISTED-COLORWAY-9';
const email = 'checkout@example.invalid';

// All API traffic is served by the page fixture, including the guest proof.
// No checkout request, visitor information or payment is sent to a provider.
async function prepare(page, origin, { reservation, arabic }) {
  const orders = [];
  const sessions = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/create-session') sessions.push(url.pathname);
    return route.fulfill({
      json: { ok: true, user: null, items: [], result: { redeeming: false } },
    });
  });
  await page.route('**/api/store-catalog', (route) =>
    route.fulfill({
      json: {
        ok: true,
        capabilities: {
          cart: true,
          checkout: true,
          cod: true,
          internationalQuote: true,
          channelRevision: 4,
          bankTransfer: true,
          bankRequests: true,
          bankCurrency: null,
          bankKinds: ['reservation', 'ready'],
          bankConfiguredKinds: [],
        },
        policy: { version: 1, rate: 9, deliveryLyd: 2000, freeUsd: 7000 },
        variants: [
          {
            slug: 'nike-kobe-3-protro-halo',
            sku,
            price: 135,
            preorder: reservation,
            available: reservation ? null : 1,
          },
        ],
      },
    }),
  );
  const plan = reservation ? 'half' : 'full';
  const bank = {
    bankReference: number,
    bankPending: true,
    bankStatus: 'AWAITING_BANK_INSTRUCTIONS',
  };
  await page.route('**/api/order-intake', async (route) => {
    orders.push(route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: {
        ok: true,
        duplicate: false,
        guestAccessToken: 'isolated-access',
        order: {
          ...bank,
          order_number: number,
          customer_email: email,
          order_items: [{ sku, quantity: 1, unit_price: 135, line_total: 135 }],
          payment_method: 'bank_transfer',
          payment_plan: plan,
          payment_status: 'pending',
          order_status: 'confirmed',
          delivery_profile: reservation ? 'standard' : 'ready',
          currency: 'USD',
          display_currency: 'LYD',
          subtotal: 135,
          total: 135,
          amount_due_now: reservation ? 67.5 : 135,
          display_subtotal: 1215,
          display_total: 1215,
          display_amount_due_now: reservation ? 607.5 : 1215,
          display_remaining_balance: reservation ? 607.5 : 0,
        },
      },
    });
  });
  await page.route('**/api/checkout-verification', (route) => {
    const proof = route.request().postDataJSON();
    const first = orders[0];
    if (
      !first ||
      first.idempotencyKey !== proof.requestId ||
      first.guestContext !== proof.guestContext ||
      proof.orderNumber !== number
    )
      return route.fulfill({ status: 404, json: { ok: false } });
    return route.fulfill({
      json: {
        ...bank,
        ok: true,
        orderNumber: number,
        method: 'bank_transfer',
        paymentStatus: 'pending',
        orderStatus: 'confirmed',
        quote: false,
        plan,
      },
    });
  });
  await page.goto('/products/nike-kobe-3-protro-halo');
  // Wait for the single published offer. The initial static size list can
  // arrive before verified inventory and is deliberately not orderable.
  const size = page.locator('.pdx-sizes button:enabled');
  await expect(size).toHaveCount(1);
  await expect(size).toHaveText('9');
  await size.press('Enter');
  await expect(size).toHaveAttribute('aria-pressed', 'true');
  await page
    .getByRole('button', { name: reservation ? /Order by reservation/i : /Add to (cart|bag)/i })
    .last()
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        (expected) =>
          JSON.parse(localStorage.getItem('shababuna-cart:guest') || '[]').some(
            (item) => item.sku === expected && item.quantity === 1,
          ),
        sku,
      ),
    )
    .toBe(true);
  await page.evaluate((rtl) => {
    localStorage.setItem('shababuna-language', rtl ? 'ar' : 'en');
    localStorage.setItem('shababuna-display-currency:guest', JSON.stringify('LYD'));
    localStorage.setItem('shababuna-checkout-country:guest', JSON.stringify('US'));
  }, arabic);
  await page.goto('/checkout');
  await expect(page.locator('html')).toHaveAttribute('dir', arabic ? 'rtl' : 'ltr');
  await expect(page.locator('.checkout-submit')).toBeEnabled();
  return { orders, sessions };
}

for (const scenario of [
  { reservation: false, arabic: false, label: 'English ready stock' },
  { reservation: true, arabic: true, label: 'Arabic 50% reservation' },
]) {
  test(
    'guest bank request, domestic delivery and verified return — ' + scenario.label,
    async ({ page, baseURL }) => {
      const { reservation, arabic } = scenario;
      const { orders, sessions } = await prepare(page, new URL(baseURL).origin, scenario);
      const bank = page.locator('input[value="bank_transfer"]');
      await expect(bank).toHaveCount(0);
      await expect(page.locator('input[value="cash"]')).toHaveCount(0);
      await page.locator('.country-picker-trigger').click();
      const destination = page.locator('.country-picker-search input');
      await destination.fill('LY');
      await destination.press('Enter');
      await expect(page.locator('.country-combobox__code')).toHaveText('LY');
      await expect(
        page.locator(reservation ? 'input[value="cash_deposit"]' : 'input[value="cash"]'),
      ).toBeChecked();
      await page.getByText(arabic ? 'حوالة مصرفية' : 'Bank Transfer', { exact: true }).click();
      await expect(bank).toBeChecked();
      if (reservation) {
        await page.getByText('100%', { exact: true }).click();
        await expect(page.locator('input[value="full"]')).toBeChecked();
        await page.getByText('50%', { exact: true }).click();
        await expect(page.locator('input[value="half"]')).toBeChecked();
      } else await expect(page.locator('input[name="cash-plan"]')).toHaveCount(0);
      for (const [field, value] of Object.entries({
        email,
        tel: '+218910000000',
        'given-name': 'Test',
        'family-name': 'Buyer',
        'address-line1': 'Example street',
        'address-level2': 'Tripoli',
      }))
        await page.locator('.checkout-form input[autocomplete="' + field + '"]').fill(value);
      await page.locator('.field-check input').check();
      await page.locator('.checkout-submit').click();
      const notice = arabic
        ? /سيتم تزويدك ببيانات التحويل المصرفي/
        : /Bank transfer instructions will be provided separately/;
      await expect(page.locator('.order-confirmed')).toContainText(notice);
      await expect(
        page.locator('.order-confirmed .payment-balance-card strong').first(),
      ).toHaveText(reservation ? '607.50 LYD' : '1215.00 LYD');
      await expect(page.locator('.order-confirmed a.btn-primary')).toHaveAttribute(
        'href',
        '/order-tracking/' + number,
      );
      expect(orders).toHaveLength(1);
      expect(orders[0]).toMatchObject({
        accountId: null,
        email,
        channelRevision: 4,
        paymentMethod: 'bank_transfer',
        guestContext: expect.any(String),
        idempotencyKey: expect.any(String),
        shipping: {
          country: 'LY',
          displayCurrency: 'LYD',
          paymentPlan: reservation ? 'half' : 'full',
          displayAmountDueNow: reservation ? 607.5 : 1215,
        },
        items: [{ quantity: 1, preorder: reservation, priceMinor: 13500 }],
      });
      const tab = await page.evaluate(() => JSON.stringify(sessionStorage));
      expect(tab).not.toContain('isolated-access');
      expect(tab).not.toContain(email);
      await page.goto('/checkout/success?ref=' + number);
      await expect(page.locator('.gw-terminal-copy')).toContainText(notice);
      await expect(page.locator('.gw-terminal-ref')).toHaveText(number);
      await page.reload();
      await expect(page.locator('.gw-terminal-copy')).toContainText(notice);
      expect(orders).toHaveLength(1);
      expect(sessions).toEqual([]);
    },
  );
}

for (const arabic of [false, true]) {
  test(
    'verified private transfer and proof review — ' + (arabic ? 'Arabic' : 'English'),
    async ({ page, baseURL }, testInfo) => {
      const origin = new URL(baseURL).origin;
      const account = 'LY' + '0'.repeat(23);
      const amount = arabic ? 450 : 900;
      const proofs = [];
      await page.setViewportSize(
        testInfo.project.name.startsWith('mobile-')
          ? { width: 390, height: 844 }
          : { width: 1440, height: 900 },
      );
      await page.addInitScript((rtl) => {
        localStorage.setItem('shababuna-language', rtl ? 'ar' : 'en');
        window.copies = [];
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: async (value) => window.copies.push(value) },
        });
      }, arabic);
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (url.pathname === '/api/center-vision-order-lookup')
          return route.fulfill({
            json: { ok: true, status: 'CONFIRMED', paymentStatus: 'UNPAID' },
          });
        if (url.pathname === '/api/guest-order-access') {
          const query = route.request().postDataJSON();
          if (
            query.orderNumber !== number ||
            (query.email !== email && query.accessToken !== 'isolated-access')
          )
            return route.fulfill({ json: { ok: true, order: null } });
          return route.fulfill({
            json: {
              ok: true,
              accessToken: 'isolated-access',
              order: {
                order_number: number,
                order_status: 'confirmed',
                payment_method: 'bank_transfer',
                payment_plan: arabic ? 'half' : 'full',
                payment_status: 'unpaid',
                created_at: '2026-01-01T00:00:00Z',
                currency: 'USD',
                display_currency: 'LYD',
                subtotal: 100,
                total: 100,
                display_total: 900,
                display_subtotal: 900,
                amount_paid: 0,
                display_amount_paid: 0,
                amount_due_now: amount / 9,
                display_amount_due_now: amount,
                outstanding_balance: 100,
                display_outstanding_balance: 900,
                bankStatus: proofs.length ? 'UNDER_REVIEW' : 'AWAITING_TRANSFER',
                bankReference: number,
                bank: {
                  bank: 'Fixture bank',
                  account,
                  currency: 'LYD',
                  reference: 'Use the order number',
                  instructions: 'Transfer in LYD',
                  deadline: '2099-01-01T00:00:00Z',
                  ...(arabic ? { beneficiary: 'Private Holder', identifier: 'Hidden ID' } : {}),
                },
                transfer_receipts: proofs.map(({ minor }) => ({ minor, status: 'pending' })),
                items: [
                  { sku, product_name: 'Fixture', quantity: 1, unit_price: 100, line_total: 100 },
                ],
              },
            },
          });
        }
        if (url.pathname === '/api/bank-receipt') proofs.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true, user: null, items: [] } });
      });
      await page.goto('/order-tracking/' + number);
      await expect(page.locator('html')).toHaveAttribute('dir', arabic ? 'rtl' : 'ltr');
      await page.locator('.track-form input[type=email]').fill(email);
      await page.locator('.track-form button[type=submit]').click();
      const panel = page.locator('.sh-bank');
      await expect(panel).toContainText(account);
      await expect(panel).toContainText(amount.toFixed(2));
      await expect(panel).not.toContainText(/Private Holder|Hidden ID|Beneficiary|المستفيد/);
      expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await panel.getByRole('button', { name: arabic ? 'نسخ IBAN' : 'Copy IBAN' }).click();
      expect(await page.evaluate(() => window.copies)).toEqual([account]);
      const photo = await page.evaluate(
        () => document.createElement('canvas').toDataURL().split(',')[1],
      );
      await panel.locator('input[type=file]').setInputFiles({
        name: 'private.png',
        mimeType: 'image/png',
        buffer: Buffer.from(photo, 'base64'),
      });
      await panel.locator('button[type=submit]').click();
      await expect(panel).toContainText(arabic ? 'قيد المراجعة' : 'Under review');
      expect(proofs).toHaveLength(1);
      expect(proofs[0]).toMatchObject({ number, minor: amount * 100, currency: 'LYD' });
      expect(JSON.stringify(proofs)).not.toMatch(/private|beneficiary/i);
      const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
      expect(stored).not.toContain(account);
      expect(stored).not.toMatch(/Private Holder|Hidden ID|Fixture bank|private.png/);
    },
  );
}
