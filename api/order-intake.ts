import { publicOrderPayment } from './_public-transfer.js';
import { guardPublicPost, applyApiHeaders } from './_request-security.js';
import { createGuestOrderToken } from './_guest-order-token.js';
import { createNativeOrder } from './_native-orders.js';

type Row = Record<string, unknown>;
type ApiReq = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
};
type ApiRes = {
  setHeader: (n: string, v: string | string[]) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};

export default async function handler(req: ApiReq, res: ApiRes) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }
  if (
    !(await guardPublicPost(req, res, {
      maxBytes: 96_000,
      limit: 8,
      windowMs: 10 * 60_000,
      bucket: 'order-intake',
      honeypot: false,
      allowEphemeralFallback: true,
    }))
  )
    return;

  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Row) : {};
    const created = await createNativeOrder(req, body);
    const order = created.order;
    // Token issuance is optional. Never turn an accepted order into a failed checkout.
    let guestAccessToken: string | null = null;
    if (!created.session) {
      try {
        guestAccessToken = createGuestOrderToken({
          orderNumber: order.order_number,
          email: order.customer_email,
          ttlSeconds: 3600,
        });
      } catch {
        guestAccessToken = null;
      }
    }
    return res.status(created.duplicate ? 200 : 201).json({
      ok: true,
      order: publicOrderPayment(order),
      duplicate: created.duplicate,
      guestAccessToken,
      notification: 'queued',
      centerVision: 'accepted',
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'order_conflict') return res.status(409).json({ ok: false, error: code });
    if (
      [
        'invalid_owner',
        'invalid_country',
        'invalid_items',
        'invalid_product',
        'invalid_order',
      ].includes(code)
    )
      return res.status(400).json({ ok: false, error: code });
    return res.status(503).json({ ok: false, error: 'order_service_unavailable' });
  }
}
