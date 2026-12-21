import { validOrder, orderItems } from '../_shared/order-input.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const MAX_BYTES = 64_000;
const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });
const emailValid = (value: unknown): value is string =>
  typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (Number(request.headers.get('content-length') || 0) > MAX_BYTES)
    return json({ error: 'request_too_large' }, 413);

  const authHeader = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/i.test(authHeader)) return json({ error: 'unauthorized' }, 401);
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return json({ error: 'service_unavailable' }, 503);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const token = authHeader.replace(/^Bearer\s+/i, '');
  const { data: auth, error: authError } = await admin.auth.getUser(token);
  if (authError || !auth.user || !emailValid(auth.user.email))
    return json({ error: 'unauthorized' }, 401);

  const body: unknown = await request.json().catch(() => null);
  if (!validOrder(body, false)) return json({ error: 'invalid_request' }, 400);

  const manualTransfer = body.paymentMethod === 'bank_transfer';
  const { data, error } = await admin.rpc('create_order_transactional', {
    p_user_id: auth.user.id,
    p_customer_email: auth.user.email.trim().toLowerCase(),
    p_currency: 'USD',
    p_payment_method: manualTransfer ? 'cash' : body.paymentMethod,
    p_idempotency_key: body.idempotencyKey,
    p_shipping: manualTransfer
      ? { ...(body.shipping || {}), manualPaymentMethod: 'bank_transfer' }
      : body.shipping,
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
