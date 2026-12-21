import { validOrder, orderItems } from '../_shared/order-input.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const MAX_BYTES = 64_000;
const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });
async function hash(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (Number(request.headers.get('content-length') || 0) > MAX_BYTES)
    return json({ error: 'request_too_large' }, 413);

  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const salt = Deno.env.get('EDGE_RATE_LIMIT_SALT');
  if (!url || !key || !salt) return json({ error: 'service_unavailable' }, 503);

  const body: unknown = await request.json().catch(() => null);
  if (!validOrder(body, true) || !body.email) return json({ error: 'invalid_request' }, 400);
  const shipping = body.shipping;
  const email = body.email.trim().toLowerCase();
  const admin = createClient(url, key, { auth: { persistSession: false } });
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0] ||
    'unknown';
  const subject = await hash(`${salt}:${ip}:${email}`);
  const { data: allowed, error: limitError } = await admin.rpc('consume_edge_rate_limit', {
    p_bucket: 'guest-create',
    p_subject_hash: subject,
    p_limit: 5,
    p_window_seconds: 900,
  });
  if (limitError) return json({ error: 'service_unavailable' }, 503);
  if (allowed !== true) return json({ error: 'too_many_requests' }, 429);

  const manualTransfer = body.paymentMethod === 'bank_transfer';
  const { data, error } = await admin.rpc('create_order_transactional', {
    p_user_id: null,
    p_customer_email: email,
    p_currency: 'USD',
    p_payment_method: manualTransfer ? 'cash' : body.paymentMethod,
    p_idempotency_key: body.idempotencyKey,
    p_shipping: manualTransfer ? { ...shipping, manualPaymentMethod: 'bank_transfer' } : shipping,
    p_items: orderItems(body.items),
  });
  if (error) {
    const message = String(error.message || '');
    if (
      /invalid_|insufficient_|unavailable|cash_available_only_in_libya|retail_unavailable/i.test(
        message,
      )
    )
      return json({ error: 'invalid_order' }, 400);
    return json({ error: 'order_service_unavailable' }, 503);
  }
  if (manualTransfer && data?.order) {
    data.order.payment_method = 'bank_transfer';
    data.order.shipping_summary = {
      ...(data.order.shipping_summary || {}),
      manualPaymentMethod: 'bank_transfer',
    };
  }
  return json(data, data?.duplicate ? 200 : 201);
});
