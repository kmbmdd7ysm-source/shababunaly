import { publicTransferText } from './_public-transfer.js';
import { applyApiHeaders } from './_request-security.js';
import {
  identity,
  object,
  numberPattern,
  store,
  verifiedOrder,
  type Request,
  type Response,
} from './_store.js';

export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const body = object(req.body),
    number = typeof body.orderNumber === 'string' ? body.orderNumber : '';
  if (!numberPattern.test(number) || typeof body.requestId !== 'string' || !body.requestId.trim())
    return res.status(400).json({ ok: false });
  try {
    const { principal } = identity(req, body);
    const result = await store('order', { number, principal, requestId: body.requestId });
    if (!result.order) return res.status(404).json({ ok: false });
    const row = verifiedOrder(result.order, number);
    return res.status(200).json({
      ok: true,
      orderNumber: number,
      orderStatus: row.order_status,
      paymentStatus: row.payment_status,
      method: row.payment_method,
      plan: row.payment_plan,
      quote: row.shipping_quote_required === true,
      ...(row.payment_method === 'bank_transfer'
        ? {
            bankPending: row.bankPending === true || !row.bank,
            bankReference:
              [
                publicTransferText(row, 'bankReference'),
                publicTransferText(row, 'transfer_reference'),
              ].find((value) => typeof value === 'string' && value.trim()) || number,
            bankStatus: publicTransferText(row, 'bankStatus'),
          }
        : {}),
    });
  } catch {
    return res.status(503).json({ ok: false });
  }
}
