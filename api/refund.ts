import crypto from 'node:crypto';
import { applyApiHeaders, guardPublicPost } from './_request-security.js';
import { requireStaffSession } from './_staff-auth.js';
import { supabaseAdminRequest } from './_supabase-admin.js';
import { getPaymentAdapter } from './payments/registry.js';
import { recordBusinessEvent } from './_business-events.js';

type ApiReq = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
};
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};

const clean = (value: unknown, max = 1000): string =>
  String(value ?? '')
    .trim()
    .slice(0, max);

// PostgREST can return either numbers or fixed-precision numeric strings.
// Parse the decimal representation once, without a floating-point refund tolerance.
function minorUnits(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = /^(\d{1,13})(?:\.(\d{1,2})0{0,4})?$/.exec(String(value).trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
}

export function refundTerms(order: Record<string, unknown>, body: Record<string, unknown>) {
  const requested = minorUnits(body.amount);
  const paid = minorUnits(order.amount_paid);
  const refunded = minorUnits(order.amount_refunded);
  if (requested === null || requested <= 0) return { error: 'invalid_refund_request' } as const;
  if (paid === null || refunded === null || requested > paid - refunded)
    return { error: 'refund_exceeds_refundable_amount' } as const;

  const provider = typeof order.payment_provider === 'string' ? order.payment_provider.trim() : '';
  const transactionId =
    typeof order.payment_reference === 'string' ? order.payment_reference.trim() : '';
  if (
    !provider ||
    !transactionId ||
    transactionId.length > 240 ||
    (body.provider != null && body.provider !== provider) ||
    (body.transactionId != null && body.transactionId !== transactionId)
  )
    return { error: 'refund_payment_mismatch' } as const;
  return { amount: requested / 100, provider, transactionId };
}

export default async function handler(req: ApiReq, res: ApiRes) {
  applyApiHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }
  if (
    !(await guardPublicPost(req, res, {
      maxBytes: 32_000,
      limit: 12,
      windowMs: 60_000,
      bucket: 'staff-refund',
    }))
  )
    return;
  try {
    const staff = await requireStaffSession(req, {
      roles: new Set(['operations', 'admin', 'super_admin']),
      requireAal2: true,
    });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const orderNumber = clean(body.orderNumber, 80).toUpperCase();
    const requested = minorUnits(body.amount);
    const reason = clean(body.reason, 500);
    const returnRequestId = clean(body.returnRequestId, 80) || null;
    if (!/^SHB-[A-Z0-9-]+$/i.test(orderNumber) || requested === null || requested <= 0)
      return res.status(400).json({ ok: false, error: 'invalid_refund_request' });
    const orders = await supabaseAdminRequest(
      `/rest/v1/orders?select=id,order_number,total,amount_paid,amount_refunded,currency,payment_provider,payment_reference,customer_email&order_number=eq.${encodeURIComponent(orderNumber)}&limit=1`,
    );
    const order = (Array.isArray(orders) ? orders[0] : null) as Record<string, unknown> | null;
    if (!order) return res.status(404).json({ ok: false, error: 'order_not_found' });
    const terms = refundTerms(order, body);
    if ('error' in terms) return res.status(409).json({ ok: false, error: terms.error });
    const { amount, provider, transactionId } = terms;
    const adapter = getPaymentAdapter(provider);
    if (!adapter || !adapter.capabilities?.().refund || !adapter.refund)
      return res.status(503).json({ ok: false, error: 'refund_provider_not_connected' });
    const idempotencyKey =
      'refund:' +
      crypto
        .createHash('sha256')
        .update(
          JSON.stringify([
            order.id,
            transactionId,
            returnRequestId,
            requested,
            clean(body.idempotencyKey, 160),
          ]),
        )
        .digest('hex');
    const staffUser = (staff as { user?: { id?: string } }).user;
    const result = await adapter.refund({
      transactionId,
      amount,
      currency: String(order.currency || 'USD'),
      idempotencyKey,
      reason,
      metadata: { orderNumber, returnRequestId, requestedBy: staffUser?.id },
    });
    await recordBusinessEvent('refund_requested', {
      entityType: 'order',
      entityReference: orderNumber,
      actorUserId: staffUser?.id,
      customerIdentifier: order.customer_email,
      valueUsd: amount,
      currency: String(order.currency || 'USD'),
      channel: provider,
      sourceEventId: result.id,
      properties: { status: result.status, return_request_id: returnRequestId },
    });
    await supabaseAdminRequest('/rest/v1/security_events', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        severity: 'info',
        source: 'refund_api',
        event_type: 'refund_requested',
        message: `Refund requested for ${orderNumber}`,
        context: {
          orderNumber,
          amount,
          provider,
          providerRefundId: result.id,
          status: result.status,
          returnRequestId,
        },
        request_id: crypto.randomUUID(),
        user_id: staffUser?.id,
      }),
    });
    return res.status(202).json({
      ok: true,
      provider,
      refundId: result.id,
      status: result.status,
    });
  } catch (error: unknown) {
    const status =
      error && typeof error === 'object' && 'status' in error
        ? Number((error as { status?: unknown }).status || 503)
        : 503;
    const allowed = [
      'unauthorized',
      'invalid_access_token',
      'staff_required',
      'mfa_required',
      'provider_rejected',
    ];
    const message =
      error instanceof Error && allowed.includes(error.message)
        ? error.message
        : 'refund_unconfirmed';
    return res.status(status).json({ ok: false, error: message });
  }
}
