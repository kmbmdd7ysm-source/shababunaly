import { addReadyProduct, addReservationProduct } from './support/reservation.js';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';

const contractE2E = process.env.BROWSER_CONTRACT_E2E === 'true';
const supabaseUrl = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(
  /\/$/,
  '',
);
const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
const password = 'Shababuna!2026-Verified';
const uniqueEmail = (prefix) =>
  `${prefix}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@example.com`;

const adminHeaders = () => ({
  apikey: serviceKey,
  Authorization: `Bearer ${serviceKey}`,
  'Content-Type': 'application/json',
});
async function createVerifiedUser(request, metadata = {}) {
  const email = uniqueEmail('verified');
  const response = await request.post(`${supabaseUrl}/auth/v1/admin/users`, {
    headers: adminHeaders(),
    data: {
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'Verified Customer', account_type: 'customer', ...metadata },
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const user = await response.json();
  return { ...user, email };
}
async function deleteUser(request, id) {
  if (!id) return;
  await request.delete(`${supabaseUrl}/auth/v1/admin/users/${id}`, { headers: adminHeaders() });
}
async function signIn(page, email) {
  await page.goto('/account?mode=signin');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
}
function decodeBase32(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(secret).replace(/=+$/, '').toUpperCase();
  let bits = '';
  for (const char of clean) bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  return Buffer.from((bits.match(/.{8}/g) || []).map((byte) => Number.parseInt(byte, 2)));
}
function totp(secret, timestamp = Date.now()) {
  const counter = Math.floor(timestamp / 30_000);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', decodeBase32(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1] & 15;
  const value =
    ((digest[offset] & 127) << 24) |
    ((digest[offset + 1] & 255) << 16) |
    ((digest[offset + 2] & 255) << 8) |
    (digest[offset + 3] & 255);
  return String(value % 1_000_000).padStart(6, '0');
}
async function chooseCountry(page, name) {
  const trigger = page.locator('.country-combobox__trigger');
  await trigger.click();
  const search = page.getByRole('combobox', { name: /Search countries/i });
  await search.fill(name);
  await search.press('Enter');
}
async function fillAddress(page, country = 'Libya') {
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('checkout@example.com');
  await page
    .locator('input[autocomplete=tel]')
    .fill(country === 'Libya' ? '+218911234567' : '+12125551234');
  await page.getByLabel(/First name/i).fill('Checkout');
  await page.getByLabel(/Last name/i).fill('Tester');
  await chooseCountry(page, country);
  await page.getByLabel(/^Address/i).fill('1 Verified Street');
  await page.getByLabel(/^City/i).fill(country === 'Libya' ? 'Tripoli' : 'New York');
  if (country !== 'Libya') {
    await page.getByLabel(/^State/i).fill('NY');
    await page.getByLabel(/Postal/i).fill('10001');
  }
  await page.getByRole('checkbox', { name: /I agree to the Terms/i }).check();
}
async function mockOrder(page, capture, overrides = {}) {
  await page.route('**/api/checkout-verification', (route) => {
    const proof = route.request().postDataJSON();
    const entry = capture.at(-1);
    const number = `SHB-20260802-${String(capture.length).padStart(7, '0')}`;
    if (
      !entry ||
      proof.requestId !== entry.idempotencyKey ||
      proof.orderNumber !== number ||
      proof.accountId !== entry.accountId ||
      proof.guestContext !== entry.guestContext
    )
      return route.fulfill({ status: 404, json: { ok: false } });
    return route.fulfill({
      json: {
        ok: true,
        orderNumber: number,
        orderStatus: entry.shippingQuoteRequired
          ? 'awaiting_shipping_quote'
          : entry.paymentMethod === 'cash'
            ? 'received'
            : 'confirmed',
        paymentStatus: entry.shippingQuoteRequired ? 'shipping_quote_pending' : 'unpaid',
        method: entry.paymentMethod,
        plan: entry.paymentPlan,
        quote: entry.shippingQuoteRequired,
      },
    });
  });
  await page.route('**/api/order-intake', async (route) => {
    const body = route.request().postDataJSON();
    const shipping = body.shipping || {};
    const capturedOrder = {
      ...body,
      paymentPlan: shipping.paymentPlan,
      shippingQuoteRequired: shipping.shippingQuoteRequired,
      deliveryProfile: shipping.deliveryProfile,
    };
    capture.push(capturedOrder);
    const plan = capturedOrder.paymentPlan;
    const subtotal =
      body.items.reduce((sum, line) => sum + line.priceMinor * line.quantity, 0) / 100;
    const total = subtotal;
    const due = plan === 'half' ? total / 2 : plan === 'pending_shipping_quote' ? 0 : total;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        source: 'e2e-mock',
        notification: 'queued',
        order: {
          order_number: `SHB-20260802-${String(capture.length).padStart(7, '0')}`,
          order_items: body.items.map((line) => ({
            product_id: line.productId,
            quantity: line.quantity,
            unit_price: line.priceMinor / 100,
          })),
          customer_email: body.email,
          currency: body.currency,
          subtotal,
          shipping_total: 0,
          total,
          amount_due_now: due,
          remaining_balance: Math.max(0, total - due),
          payment_method: body.paymentMethod,
          payment_plan: plan,
          payment_status: capturedOrder.shippingQuoteRequired ? 'shipping_quote_pending' : 'unpaid',
          order_status: capturedOrder.shippingQuoteRequired
            ? 'awaiting_shipping_quote'
            : body.paymentMethod === 'cash'
              ? 'received'
              : 'confirmed',
          shipping_quote_required: capturedOrder.shippingQuoteRequired,
          delivery_profile: capturedOrder.deliveryProfile,
          ...overrides,
        },
      }),
    });
  });
  await page.route('https://formspree.io/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }),
  );
}

test.describe('shop video and sticky product controls', () => {
  test.use({ serviceWorkers: 'block', reducedMotion: 'no-preference' });

  for (const [width, height, lang, heroHeight, section] of [
    [1440, 900, 'en', 423, 'footwear'],
    [1366, 768, 'ar', 361, 'accessories'],
    [780, 990, 'en', 400, 'basketballs'],
    [430, 932, 'en', 330, 'equipment'],
    [390, 844, 'ar', 304, ''],
  ]) {
    test(`category filters reach the top and return below the video at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((language) => {
        localStorage.setItem('shababuna-language', language);
        localStorage.setItem('shababuna-commerce-welcome-v1', 'done');
      }, lang);
      const bar = page.locator('.s2-plp-toolbar-wrap');
      const top = () => bar.evaluate((el) => el.getBoundingClientRect().top);
      for (const category of [section, 'clothing']) {
        await page.goto(category ? `/shop/${category}` : '/shop');
        const banner = page.locator(category ? '.s2-category-banner' : '.s2-shop-hero');
        const film = banner.locator('> video');
        await expect(film).toBeVisible();
        await expect(film).toHaveCSS('object-fit', 'cover');
        await expect(banner.locator('h1')).toBeInViewport({ ratio: 1 });
        if (category) await expect(banner.locator('.s2-plp-head__count')).toBeInViewport();
        await page.evaluate(() => document.fonts.ready);
        const video = await film.boundingBox();
        expect(Math.round(video.height)).toBe(heroHeight);
        expect(video.width).toBe(width);
        expect(video).toEqual(await banner.boundingBox());
        expect(await top()).toBeCloseTo(video.y + video.height, 0);
      }
      await expect(bar.locator('nav')).toHaveCount(2);
      const initialTop = await top();

      await page.evaluate(() => window.scrollTo({ top: 700, behavior: 'instant' }));
      await expect.poll(top).toBe(0);
      await bar.locator('.s2-filter-trigger').click();
      await expect(page.locator('.s2-filter-sheet')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.s2-filter-sheet')).toBeHidden();
      await expect.poll(top).toBe(0);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await expect.poll(top).toBeCloseTo(initialTop, 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    });
  }
});

test.describe('isolated browser contract workflows with mocked provider boundaries', () => {
  test.use({ serviceWorkers: 'block' });
  test.beforeAll(() => {
    expect(
      contractE2E,
      'BROWSER_CONTRACT_E2E=true is required for the explicitly mocked contract suite.',
    ).toBeTruthy();
    expect(supabaseUrl, 'SUPABASE_URL is required').toMatch(/^https?:\/\//);
    expect(serviceKey, 'SUPABASE_SERVICE_ROLE_KEY is required').not.toBe('');
  });

  test('deployed style policy keeps the opening frame off rewritten routes', async ({ page }) => {
    const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
    const policy = config.headers
      .find((entry) => entry.source === '/(.*)')
      .headers.find((header) => header.key === 'Content-Security-Policy').value;
    expect(policy).toContain("style-src-attr 'none'");
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        if (event.effectiveDirective.startsWith('style-src'))
          document.documentElement.dataset.blockedStyle = event.effectiveDirective;
      });
    });
    await page.route('**/*', async (route) => {
      if (route.request().resourceType() !== 'document') return route.continue();
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'content-security-policy': policy },
      });
    });
    for (const [path, heading] of [
      ['/checkout', '#gw-checkout-title'],
      ['/special-request', '.gw-request'],
      ['/basketball', '.s2-plp-head'],
    ]) {
      await page.goto(path);
      await expect(page.locator(heading)).toBeVisible();
      expect(await page.locator('#home-opening').isVisible()).toBe(false);
      await expect(page.locator('main h1').first()).toBeInViewport();
      expect(await page.locator('html').getAttribute('data-blocked-style')).toBeNull();
    }
    // Hold back React so the actual opening frame can be checked before handover.
    await page.route('**/assets/*.js', (route) => route.abort());
    await page.goto('/');
    await expect(page.locator('#home-opening')).toBeInViewport();
    await page.locator('#skip-link').focus();
    await expect(page.locator('#skip-link')).toBeInViewport();
    expect(await page.locator('html').getAttribute('data-blocked-style')).toBeNull();
  });

  test('registration UI requests verification; an admin-confirmed test account signs in on another browser context', async ({
    page,
    request,
    browser,
  }) => {
    const email = uniqueEmail('registration');
    let userId = '';
    try {
      await page.goto('/account?mode=signup');
      await page.getByLabel('Full name').fill('Registration Customer');
      await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
      const signupPasswords = page.locator('input[autocomplete="new-password"]');
      await signupPasswords.first().fill(password);
      await signupPasswords.last().fill(password + '-mismatch');
      await page.getByRole('button', { name: 'Create Account' }).click();
      await expect(page.locator('#account-error-summary')).toHaveText('Passwords do not match.');
      await expect(signupPasswords.last()).toBeFocused();
      await signupPasswords.last().fill(password);
      await page.getByRole('button', { name: 'Create Account' }).click();
      await expect(page.getByText('Verify your email')).toBeVisible();
      const usersResponse = await request.get(
        `${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1000`,
        { headers: adminHeaders() },
      );
      expect(usersResponse.ok()).toBeTruthy();
      const usersBody = await usersResponse.json();
      const users = Array.isArray(usersBody) ? usersBody : usersBody.users || [];
      const user = users.find((entry) => entry.email === email);
      expect(user?.id).toBeTruthy();
      userId = user.id;
      const confirm = await request.put(`${supabaseUrl}/auth/v1/admin/users/${userId}`, {
        headers: adminHeaders(),
        data: { email_confirm: true },
      });
      expect(confirm.ok(), await confirm.text()).toBeTruthy();
      const second = await browser.newContext();
      const secondPage = await second.newPage();
      await signIn(secondPage, email);
      await expect(secondPage.getByText(email)).toBeVisible();
      await second.close();
    } finally {
      await deleteUser(request, userId);
    }
  });

  test('login, logout, password-reset request UI and cross-device sessions use Supabase without claiming email-link completion', async ({
    page,
    request,
    browser,
  }) => {
    const user = await createVerifiedUser(request);
    try {
      await signIn(page, user.email);
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
      await page.getByRole('button', { name: 'Forgot password?' }).click();
      await page.getByRole('textbox', { name: 'Email', exact: true }).fill(user.email);
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('alert')).toContainText('Check your email');
      const other = await browser.newContext();
      await signIn(await other.newPage(), user.email);
      await other.close();
    } finally {
      await deleteUser(request, user.id);
    }
  });

  test('MFA enrollment verifies a real TOTP factor and reaches AAL2', async ({ page, request }) => {
    const user = await createVerifiedUser(request);
    try {
      await signIn(page, user.email);
      await page.goto('/account?section=security');
      await page.getByRole('button', { name: 'Add authenticator' }).click();
      const secret = (await page.locator('.mfa-enrollment code').textContent())?.trim();
      expect(secret).toBeTruthy();
      await page.getByLabel('Six-digit code').fill(totp(secret));
      await page.getByRole('button', { name: 'Verify and enable' }).click();
      await expect(page.locator('.mfa-security-panel .workspace-status')).toContainText('AAL2');
    } finally {
      await deleteUser(request, user.id);
    }
  });

  test('Libya ready stock submits cash on delivery and shows an unpaid receipt', async ({
    page,
  }) => {
    const captured = [];
    await mockOrder(page, captured);
    await addReadyProduct(page);
    await fillAddress(page, 'Libya');
    await expect(page.getByRole('radio', { name: /Cash on Delivery/i })).toBeChecked();
    await expect(page.locator('[value=cash_deposit],input[name=cash-plan]')).toHaveCount(0);
    await page.getByRole('button', { name: /Confirm Order/i }).click();
    await expect(page.getByRole('heading', { name: 'Order received' })).toBeVisible();
    await expect(
      page.getByText('Pay the outstanding balance when your order arrives.'),
    ).toBeVisible();
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      paymentMethod: 'cash',
      paymentPlan: 'full',
      shippingQuoteRequired: false,
    });
  });

  for (const plan of ['half', 'full'])
    test(`Libya cash reservation ${plan === 'half' ? '50%' : '100%'} saves the trusted payment plan`, async ({
      page,
    }) => {
      const captured = [];
      await mockOrder(page, captured);
      await addReservationProduct(page);
      await fillAddress(page, 'Libya');
      await expect(page.locator('input[name=payment][value=cash]')).toHaveCount(0);
      await page.locator('input[name="payment"][value="cash_deposit"]').check();
      await page.locator(`input[name="cash-plan"][value="${plan}"]`).check();
      await page.getByRole('button', { name: /Confirm Order/i }).click();
      await expect(page.getByRole('heading', { name: 'Order received' })).toBeVisible();
      expect(captured).toHaveLength(1);
      expect(captured[0].paymentMethod).toBe('cash_deposit');
      expect(captured[0].paymentPlan).toBe(plan);
      const reference = 'SHB-20260802-0000001';
      const sealed = await page.evaluate(() => sessionStorage.getItem('shababuna-return:guest'));
      expect(sealed).toBeTruthy();
      expect(sealed).not.toContain(reference);
      expect(sealed).not.toContain(captured[0].idempotencyKey);
      expect(sealed).not.toContain('GOAT-K03');
      await page.goto('/checkout/success?ref=' + reference);
      await expect(page.locator('.gw-terminal-ref')).toHaveText(reference);
      await page.reload();
      await expect(page.locator('.gw-terminal-ref')).toHaveText(reference);
      expect(captured).toHaveLength(1);
    });

  test('card provider configuration alone cannot authorize a session or an incomplete receipt', async ({
    page,
  }) => {
    const captured = [],
      sessions = [];
    await mockOrder(page, captured, { order_items: [] });
    await page.route('**/api/create-session', (route) => {
      sessions.push(route.request().method());
      return route.abort();
    });
    await addReservationProduct(page);
    await fillAddress(page, 'Libya');
    // Generic publishable keys in CI do not pair the payment and order authorities.
    await expect(
      page.locator('input[value=online_card],input[value=libyan_bank_card]'),
    ).toHaveCount(0);
    await page.locator('input[name=payment][value=cash_deposit]').check();
    await page.getByRole('button', { name: /Confirm Order/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: /Your bag is saved/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Order received' })).toHaveCount(0);
    expect(captured).toHaveLength(1);
    expect(sessions).toEqual([]);
    await page.reload();
    await expect(page.locator('input[name=payment][value=cash_deposit]')).toBeVisible();
  });

  test('international checkout accepts address requirements and creates a shipping-quote order when no live rate exists', async ({
    page,
  }) => {
    const captured = [];
    await mockOrder(page, captured);
    await addReservationProduct(page);
    await fillAddress(page, 'United States');
    await expect(page.locator('input[name=payment]')).toHaveCount(0);
    await page.getByRole('button', { name: /Request a shipping quote/i }).click();
    await expect(page.getByRole('heading', { name: 'Order received' })).toBeVisible();
    expect(captured[0].shippingQuoteRequired).toBe(true);
    expect(captured[0].paymentPlan).toBe('pending_shipping_quote');
  });

  test('protected route contracts do not claim B2B, return, refund or inventory lifecycle completion', async ({
    page,
  }) => {
    await page.goto('/teams-wholesale');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Outfit your team.', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Start a team request' })).toHaveAttribute(
      'href',
      '#team-quote',
    );
    await expect(page.locator('#team-quote')).toBeVisible();
    await page.goto('/operations');
    await expect(page).toHaveURL(/\/account/);
    await page.goto('/team-locker/private-team');
    await expect(page).toHaveURL(/\/account/);
    // This suite serves the built SPA with the production-test static server.
    // API readiness is covered by Node/source gates and full-stack staging tests, not this static contract suite.
    expect(process.env.FULL_STACK_E2E).not.toBe('true');
  });
});
