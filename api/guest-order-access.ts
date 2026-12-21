import { guardPublicPost, applyApiHeaders } from './_request-security.js';
import {
  createGuestOrderToken,
  guestEmailHash,
  normalizeGuestEmail,
  normalizeGuestOrderNumber,
  verifyGuestOrderToken,
} from './_guest-order-token.js';
import { object, publicShipment } from './_store.js';
import { readNativeOrder } from './_native-orders.js';

// Project only the details the verified guest needs. Keep any future account
// settings, staff identifiers and private proof references off the wire.
function publicTransfer(row: Record<string, unknown>) {
  if (row.payment_method !== 'bank_transfer') return {};
  const bank = object(row.bank);
  const pending = row.bankPending === true || row.bankStatus === 'AWAITING_BANK_INSTRUCTIONS';
  const details =
    pending || row.bankStatus === 'PAYMENT_EXPIRED' || !bank.account
      ? undefined
      : {
          bank: bank.bank,
          beneficiary: bank.beneficiary,
          account: bank.account,
          identifier: bank.identifier,
          currency: bank.currency,
          reference: bank.reference,
          instructions: bank.instructions,
          deadline: bank.deadline,
        };
  return {
    bankPending: pending,
    bankStatus: row.bankStatus,
    bankReference: row.bankReference ?? row.transfer_reference,
    bankDeadline: row.bankDeadline,
    bank: details,
    transfer_receipts: Array.isArray(row.transfer_receipts)
      ? row.transfer_receipts.map((entry) => {
          const { minor, createdAt, reviewedAt, status, note } = object(entry);
          return { minor, createdAt, reviewedAt, status, note };
        })
      : [],
  };
}

function publicOrder(row: Record<string, unknown>) {
  const fields = [
    'order_number',
    'order_status',
    'fulfillment_status',
    'payment_status',
    'payment_method',
    'display_amount_paid',
    'display_outstanding_balance',
    'display_amount_refunded',
    'payment_plan',
    'delivery_profile',
    'shipping_quote_required',
    'created_at',
    'updated_at',
    'delivered_at',
    'currency',
    'subtotal',
    'total',
    'shipping_total',
    'amount_due_now',
    'amount_paid',
    'amount_refunded',
    'remaining_balance',
    'outstanding_balance',
    'display_currency',
    'display_subtotal',
    'display_shipping_total',
    'display_total',
    'display_remaining_balance',
    'display_amount_due_now',
    'verifiedAt',
  ];
  const safe = Object.fromEntries(
    fields.filter((key) => row[key] !== undefined).map((key) => [key, row[key]]),
  );
  const items = Array.isArray(row.order_items)
    ? row.order_items.map((item) => {
        const line = (item || {}) as Record<string, unknown>;
        return Object.fromEntries(
          [
            'sku',
            'product_id',
            'product_name',
            'quantity',
            'unit_price',
            'line_total',
            'purchase_mode',
          ].map((key) => [key, line[key]]),
        );
      })
    : [];
  return {
    ...safe,
    ...publicTransfer(row),
    items,
    shipment: publicShipment(row.shipment),
    shipments: Array.isArray(row.shipments)
      ? row.shipments.slice(0, 50).map(publicShipment).filter(Boolean)
      : [],
  };
}

function orderEmail(row: Record<string, unknown>): string {
  const shipping =
    row.shipping_summary && typeof row.shipping_summary === 'object'
      ? (row.shipping_summary as Record<string, unknown>)
      : {};
  const customer =
    row.customer_summary && typeof row.customer_summary === 'object'
      ? (row.customer_summary as Record<string, unknown>)
      : {};
  return normalizeGuestEmail(row.customer_email || customer.email || shipping.email || '');
}

type ApiReq = {
  method?: string;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
};
type ApiRes = {
  setHeader: (n: string, v: string | string[]) => void;
  status: (c: number) => { json: (b: unknown) => unknown; end?: () => unknown };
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
      maxBytes: 16_000,
      limit: 10,
      windowMs: 15 * 60_000,
      bucket: 'guest-order-access',
      allowEphemeralFallback: true,
    }))
  )
    return;

  try {
    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const orderNumber = normalizeGuestOrderNumber(body.orderNumber);
    if (!orderNumber) return res.status(200).json({ ok: true, order: null });

    const order = await readNativeOrder(orderNumber);
    if (!order || order.user_id || order.owner_kind === 'account')
      return res.status(200).json({ ok: true, order: null });

    const token =
      typeof body.accessToken === 'string' ? body.accessToken.trim().slice(0, 8000) : '';
    const existing = verifyGuestOrderToken(token, orderNumber);
    const storedEmail = orderEmail(order);
    if (!storedEmail) return res.status(200).json({ ok: true, order: null });

    if (existing) {
      if (guestEmailHash(storedEmail) !== existing.emailHash) {
        return res.status(200).json({ ok: true, order: null });
      }
      return res.status(200).json({
        ok: true,
        order: publicOrder(order),
        accessToken: token,
        expiresAt: new Date(existing.exp * 1000).toISOString(),
      });
    }

    const email = normalizeGuestEmail(body.email);
    if (!email || storedEmail !== email) {
      return res.status(200).json({ ok: true, order: null });
    }

    let accessToken = '';
    let expiresAt: string | null = null;
    try {
      accessToken = createGuestOrderToken({ orderNumber, email });
      const verified = verifyGuestOrderToken(accessToken, orderNumber);
      if (verified) expiresAt = new Date(verified.exp * 1000).toISOString();
      else accessToken = '';
    } catch {
      accessToken = '';
    }

    return res.status(200).json({
      ok: true,
      order: publicOrder(order),
      accessToken,
      expiresAt,
      sessionOnly: !accessToken,
    });
  } catch {
    return res.status(503).json({ ok: false, error: 'guest_order_access_unavailable' });
  }
}
