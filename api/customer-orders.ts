import { publicOrderPayment } from './_public-transfer.js';
import { applyApiHeaders } from './_request-security.js';
import { legacyHistory, readLegacyOrder } from './_native-orders.js';
import { sessionFromRequest } from './_customer-session.js';
import {
  accountPrincipal,
  configured,
  numberPattern,
  store,
  verifiedOrder,
  type Request,
  type Response,
} from './_store.js';

export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  try {
    const session = sessionFromRequest(req);
    if (!session) return res.status(401).json({ ok: false, error: 'authentication_required' });
    const principal = accountPrincipal(session.id);
    const page = Number(req.query?.page ?? 1);
    const snapshot = req.query?.snapshot === undefined ? undefined : Number(req.query.snapshot);
    const number = String(req.query?.number ?? '').toUpperCase();
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 100000 ||
      (snapshot !== undefined && (!Number.isSafeInteger(snapshot) || snapshot < 0)) ||
      (number && !numberPattern.test(number))
    )
      return res.status(400).json({ ok: false, error: 'invalid_query' });
    if (number) {
      const data = configured() ? await store('order', { number, principal }) : null;
      const legacy = !data?.order ? await readLegacyOrder(number) : null;
      const order = data?.order
        ? verifiedOrder(data.order, number)
        : legacy?.user_id === session.id
          ? legacy
          : null;
      return res.status(200).json({
        ok: true,
        orders: order ? [{ ...publicOrderPayment(order), user_id: session.id }] : [],
      });
    }
    if (!configured() || req.query?.legacy === '1') {
      const data = await legacyHistory(session.id, page, snapshot);
      return res.status(200).json({
        ok: true,
        ...data,
        orders: data.orders.map(publicOrderPayment),
        legacy: true,
        hasLegacy: configured(),
      });
    }
    const result = await store('history', { principal, page, snapshot });
    if (
      !Array.isArray(result.orders) ||
      result.orders.length > 20 ||
      result.page !== page ||
      !Number.isSafeInteger(result.snapshot) ||
      !Number.isSafeInteger(result.total)
    )
      throw new Error('invalid_history');
    const orders = result.orders.map((row) => ({
      ...publicOrderPayment(verifiedOrder(row)),
      user_id: session.id,
    }));
    return res.status(200).json({
      ok: true,
      orders,
      total: result.total,
      unavailable: result.unavailable,
      page,
      snapshot: result.snapshot,
      hasLegacy: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
    });
  } catch {
    return res.status(503).json({ ok: false, error: 'orders_unavailable' });
  }
}
