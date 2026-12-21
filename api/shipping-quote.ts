import { verifyGuestOrderToken } from './_guest-order-token.js';
import { sessionFromRequest } from './_customer-session.js';
import { applyApiHeaders, guardPublicPost } from './_request-security.js';
import { identity, numberPattern, object, store, type Request, type Response } from './_store.js';

// Take ownership only from the established account, checkout context or
// order-bound guest credential. Never forward a caller's principal or email.
export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  if (
    !(await guardPublicPost(req, res, {
      maxBytes: 12000,
      limit: 30,
      windowMs: 60000,
      bucket: 'shipping-quote',
      honeypot: false,
      allowEphemeralFallback: true,
    }))
  )
    return;
  const body = object(req.body);
  const { number, action, reference, currency, total } = body;
  if (
    typeof number !== 'string' ||
    !numberPattern.test(number) ||
    typeof action !== 'string' ||
    !['read', 'accept', 'decline', 'bank_transfer'].includes(action)
  )
    return res.status(400).json({ ok: false });
  let credential;
  try {
    const token =
      !sessionFromRequest(req) &&
      !body.accountId &&
      verifyGuestOrderToken(body.accessToken, number);
    credential = token
      ? { guestEmailHash: token.emailHash }
      : { principal: identity(req, body).principal };
  } catch {
    return res.status(401).json({ ok: false });
  }
  try {
    const result = await store('shipping-quote', {
      number,
      action,
      credential,
      ...(action === 'read' ? {} : { reference, currency, total }),
    });
    if (result.number !== number || !Array.isArray(result.history))
      throw new Error('invalid_store_response');
    // Whitelist buyer-facing data independently from the operations API.
    const history = result.history.map((raw) => {
      const {
        reference,
        status,
        total,
        shipping,
        minDays,
        maxDays,
        message,
        validUntil,
        createdAt,
      } = object(raw);
      return {
        reference,
        status,
        total,
        shipping,
        minDays,
        maxDays,
        message,
        validUntil,
        createdAt,
      };
    });
    return res.status(200).json({
      ok: true,
      number,
      history,
      currency: result.currency,
      merchandise: result.merchandise,
      bankAvailable: result.bankAvailable === true,
      payable: result.payable === true,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    return res
      .status(code === 'order_conflict' ? 409 : code === 'invalid_order' ? 400 : 503)
      .json({ ok: false });
  }
}
