import { createHash } from 'node:crypto';
import { sessionFromRequest } from './_customer-session.js';

type Row = Record<string, unknown>;
export type Request = {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
};
export type Response = {
  setHeader: (key: string, value: string | string[]) => void;
  status: (code: number) => { json: (value: unknown) => unknown };
};
export const numberPattern = /^SHB-\d{8}-\d{7}$/;
export const object = (value: unknown): Row =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
// Read configuration at request time. No implicit destination for an order,
// customer identifier, inquiry, or service credential.
export function centerVisionApi() {
  const base = process.env.CENTER_VISION_API_BASE_URL?.trim();
  if (!base) throw new Error('store_unavailable');
  const url = new URL(base);
  const loopback =
    process.env.NODE_ENV === 'test' && url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (
    (url.protocol !== 'https:' && !loopback) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/api\/?$/.test(url.pathname)
  )
    throw new Error('store_unavailable');
  return url.origin + '/api';
}
export function configured() {
  return Boolean(
    process.env.CENTER_VISION_API_BASE_URL && process.env.SHABABUNA_STORE_SECRET?.trim(),
  );
}
export function accountPrincipal(id: string) {
  return 'account:' + createHash('sha256').update(id).digest('hex');
}
export function identity(req: Request, body: Row) {
  const session = sessionFromRequest(req);
  if (session) {
    if (
      session.id !== body.accountId ||
      (body.email && String(body.email).trim().toLowerCase() !== session.email)
    )
      throw new Error('invalid_owner');
    return { session, principal: accountPrincipal(session.id) };
  }
  const guest = String(body.guestContext ?? '');
  if (
    body.accountId ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(guest)
  )
    throw new Error('invalid_owner');
  return { session: null, principal: 'guest:' + createHash('sha256').update(guest).digest('hex') };
}
export async function store(
  path:
    | 'registration'
    | 'gift'
    | 'bank-receipt'
    | 'shipping-quote'
    | 'checkout'
    | 'order'
    | 'history'
    | 'catalog'
    | 'catalog-revision'
    | 'inquiry'
    | 'provider-event'
    | 'provider-intent',
  body: Row,
): Promise<Row> {
  const secret = process.env.SHABABUNA_STORE_SECRET?.trim();
  if (!configured() || !secret || secret.length < 32) throw new Error('store_unavailable');
  const url = centerVisionApi() + '/v1/public/store/shababuna/' + path;
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(path === 'registration' ? 3000 : 18000),
  });
  if (response.status === 404 && path === 'order') return { order: null };
  if (response.status === 409) throw new Error('order_conflict');
  if (response.status === 400) throw new Error('invalid_order');
  if (!response.ok) throw new Error('store_unavailable');
  const data = object(await response.json());
  if (data.version !== 1) throw new Error('invalid_store_response');
  return data;
}

export function verifiedOrder(value: unknown, number?: string) {
  const row = object(value);
  if (
    typeof row.order_number !== 'string' ||
    !numberPattern.test(row.order_number) ||
    (number && row.order_number !== number) ||
    typeof row.customer_email !== 'string' ||
    typeof row.payment_method !== 'string' ||
    typeof row.payment_status !== 'string' ||
    typeof row.order_status !== 'string' ||
    !Array.isArray(row.order_items) ||
    !row.order_items.length ||
    row.currency !== 'USD' ||
    !['USD', 'LYD'].includes(String(row.display_currency)) ||
    ![
      'subtotal',
      'total',
      'shipping_total',
      'display_total',
      'display_amount_due_now',
      'display_shipping_total',
      'amount_due_now',
    ].every((k) => typeof row[k] === 'number' && Number.isFinite(row[k]) && row[k] >= 0)
  )
    throw new Error('invalid_store_response');
  return {
    ...row,
    order_number: row.order_number,
    customer_email: row.customer_email,
    order_items: row.order_items,
  } as Row & { order_number: string; customer_email: string; order_items: unknown[] };
}

export function publicShipment(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.status !== 'string' ||
    ![
      'READY',
      'PICKED_UP',
      'IN_TRANSIT',
      'CUSTOMS',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'ISSUE',
      'RETURNED',
      'CANCELLED',
    ].includes(row.status)
  )
    return null;
  return Object.fromEntries(
    ['status', 'trackingNumber', 'carrier', 'pickedUpAt', 'shippedAt', 'deliveredAt', 'updatedAt']
      .filter((key) => typeof row[key] === 'string')
      .map((key) => [key, String(row[key]).slice(0, 160)]),
  );
}
