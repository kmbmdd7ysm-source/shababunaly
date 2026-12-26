import { publicGiftPayment } from './_public-transfer.js';
import { guardPublicPost, applyApiHeaders } from './_request-security.js';
import { verifyFormTurnstileToken } from './_turnstile.js';
import { identity, object, store, type Request, type Response } from './_store.js';

export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const { accountId, guestContext, turnstileToken, formType, ...data } = object(req.body);
  const action = data.action;
  if (
    typeof action !== 'string' ||
    !['options', 'preview', 'balance', 'request', 'status', 'submit'].includes(action)
  )
    return res.status(400).json({ ok: false });
  if (
    !(await guardPublicPost(req, res, {
      maxBytes: action === 'submit' ? 4_000_000 : 8_192,
      limit: action === 'request' ? 5 : 24,
      windowMs: 60_000,
      bucket: 'gift-' + action,
      allowEphemeralFallback: true,
      honeypot: false,
    }))
  )
    return;
  try {
    const details = object(data.details);
    if (
      action === 'request' &&
      (formType !== 'gift_card_request' ||
        (details.method === 'bank_transfer' && details.country !== 'LY') ||
        !(await verifyFormTurnstileToken(turnstileToken)))
    )
      return res.status(400).json({ ok: false });
    if (['request', 'submit', 'status'].includes(action)) {
      const { principal } = identity(req, {
        accountId,
        guestContext,
        email: details.senderEmail,
      });
      data.principal = principal;
    }
    const { result } = await store('gift', data);
    if (!result || typeof result !== 'object' || Array.isArray(result))
      throw new Error('store_unavailable');
    return res.status(200).json({ ok: true, result: publicGiftPayment(object(result), action) });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    // Do not forward provider diagnostics, request payloads or credential details.
    const code =
      message === 'invalid_owner'
        ? 403
        : message === 'order_conflict'
          ? 409
          : message === 'store_unavailable'
            ? 503
            : 400;
    return res.status(code).json({ ok: false });
  }
}
