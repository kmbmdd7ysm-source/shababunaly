import { resolveFormspreeEndpoint } from './_formspree-endpoint.js';
import { guardPublicPost } from './_request-security.js';

type ApiReq = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
};
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};

export const resolveOrderNotificationEndpoint = (): string => resolveFormspreeEndpoint();

const safe = (value: unknown, max = 12000): string =>
  String(value ?? '')
    .replace(/\0/g, '')
    .slice(0, max);

async function loadTrustedOrder(orderNumber: string) {
  const base = safe(process.env.SUPABASE_URL, 1000).replace(/\/$/, '');
  const key = safe(process.env.SUPABASE_SERVICE_ROLE_KEY, 5000);
  if (!base || !key) return { configured: false, order: null as Record<string, unknown> | null };
  if (new URL(base).protocol !== 'https:') throw new Error('invalid_database');
  const select = [
    'order_number',
    'customer_email',
    'currency',
    'subtotal',
    'shipping_total',
    'tax_total',
    'discount_total',
    'total',
    'payment_method',
    'payment_plan',
    'amount_due_now',
    'remaining_balance',
    'order_status',
    'payment_status',
    'items_snapshot',
    'shipping_summary',
    'created_at',
  ].join(',');
  const response = await fetch(
    `${base}/rest/v1/orders?select=${select}&order_number=eq.${encodeURIComponent(orderNumber)}&limit=1`,
    {
      headers: { Accept: 'application/json', apikey: key, Authorization: `Bearer ${key}` },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!response.ok) throw new Error('trusted_order_lookup_failed');
  const rows = (await response.json()) as Array<Record<string, unknown>>;
  if (
    !Array.isArray(rows) ||
    rows.length > 1 ||
    (rows.length === 1 &&
      (rows[0]?.order_number !== orderNumber ||
        typeof rows[0].customer_email !== 'string' ||
        !rows[0].customer_email.trim()))
  )
    throw new Error('trusted_order_lookup_failed');
  return { configured: true, order: rows[0] ?? null };
}

export default async function handler(req: ApiReq, res: ApiRes) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }
  if (
    !(await guardPublicPost(req, res, { maxBytes: 32000, limit: 6, allowEphemeralFallback: true }))
  )
    return;
  const endpoint = resolveOrderNotificationEndpoint();
  if (!endpoint || !/^https:\/\//i.test(endpoint))
    return res.status(503).json({ ok: false, error: 'formspree_not_configured' });
  const input = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
    string,
    unknown
  >;
  if (
    typeof input.orderNumber !== 'string' ||
    !/^SHB-\d{8}-\d{7}$/i.test(input.orderNumber) ||
    typeof input.message !== 'string' ||
    !input.message.trim()
  ) {
    return res.status(400).json({ ok: false, error: 'missing_order_payload' });
  }
  let lookup: { configured: boolean; order: Record<string, unknown> | null };
  try {
    lookup = await loadTrustedOrder(safe(input.orderNumber, 80).toUpperCase());
  } catch {
    return res.status(502).json({ ok: false, error: 'trusted_order_lookup_failed' });
  }
  // Only legacy checkout may use the rate-limited client payload for a local cash order.
  const trusted = lookup.order;
  // Central checkout already owns its notifications. A missing legacy row
  // cannot authorize client-provided receipts for a centralized order.
  if (!trusted && (process.env.CENTER_VISION_API_BASE_URL || process.env.SHABABUNA_STORE_SECRET))
    return res.status(503).json({ ok: false, error: 'trusted_order_unavailable' });
  const display = trusted?.shipping_summary as Record<string, unknown> | undefined;
  const displayPair =
    display?.displayTotal != null &&
    typeof display.displayCurrency === 'string' &&
    display.displayCurrency.length > 0;

  const submittedEmail = safe(input.customerEmail || input.email, 240).toLowerCase();
  if (trusted && submittedEmail !== safe(trusted.customer_email, 240).toLowerCase()) {
    return res.status(403).json({ ok: false, error: 'order_customer_mismatch' });
  }
  const authoritativeMessage = trusted
    ? JSON.stringify(
        {
          orderNumber: trusted.order_number,
          customerEmail: trusted.customer_email,
          canonicalCurrency: trusted.currency,
          displayCurrency: displayPair ? display?.displayCurrency : trusted.currency,
          subtotal: trusted.subtotal,
          displaySubtotal: display?.displaySubtotal,
          shipping: trusted.shipping_total,
          displayShipping: display?.displayShippingTotal,
          tax: trusted.tax_total,
          discount: trusted.discount_total,
          total: trusted.total,
          displayTotal: display?.displayTotal,
          paymentMethod: trusted.payment_method,
          paymentPlan: trusted.payment_plan,
          amountDueNow: trusted.amount_due_now,
          displayAmountDueNow: display?.displayAmountDueNow,
          remainingBalance: trusted.remaining_balance,
          displayRemainingBalance: display?.displayRemainingBalance,
          orderStatus: trusted.order_status,
          paymentStatus: trusted.payment_status,
          items: trusted.items_snapshot,
          shippingAddress: trusted.shipping_summary,
          createdAt: trusted.created_at,
        },
        null,
        2,
      )
    : safe(input.message);
  const notificationSubject = safe(
    (!trusted && input._subject) ||
      `New Shababuna order ${String(trusted?.order_number || input.orderNumber)}`,
    180,
  );
  const params = new URLSearchParams({
    subject: notificationSubject,
    _subject: notificationSubject,
    _template: 'table',
    form_type: 'order',
    order_number: safe(input.orderNumber, 80),
    customer_name: safe(input.customerName || input.name, 160),
    customer_email: safe(input.customerEmail || input.email, 240),
    customer_phone: safe(input.customerPhone, 80),
    payment_method: safe(trusted ? trusted.payment_method : input.paymentMethod, 100),
    total: safe(trusted ? (displayPair ? display?.displayTotal : trusted.total) : input.total, 100),
    currency: safe(
      trusted ? (displayPair ? display?.displayCurrency : trusted.currency) : input.currency,
      20,
    ),
    canonical_currency: safe(trusted?.currency || 'USD', 20),
    email: safe(input.customerEmail || input.email, 240),
    _replyto: safe(input.customerEmail || input.email, 240),
    message: safe(authoritativeMessage),
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: params.toString(),
      signal: controller.signal,
      redirect: 'error',
      cache: 'no-store',
    });
    if (!upstream.ok) {
      return res.status(502).json({
        ok: false,
        error: 'formspree_rejected',
        status: upstream.status,
      });
    }
    return res
      .status(200)
      .json({ ok: true, provider: 'formspree', orderNumber: input.orderNumber });
  } catch {
    return res.status(502).json({ ok: false, error: 'formspree_delivery_failed' });
  } finally {
    clearTimeout(timeout);
  }
}
