import { verifyGuestOrderToken } from './_guest-order-token.js';
import { sessionFromRequest } from './_customer-session.js';
import { applyApiHeaders, guardPublicPost } from './_request-security.js';
import { identity, numberPattern, object, store, type Request, type Response } from './_store.js';

// Reject encoded documents, truncated photos and oversized dimensions before
// forwarding. Center Vision validates the same RGB frame and binds its digest
// to the order inside the ledger transaction.
function receiptFrame(pixels: string) {
  const bytes = Buffer.from(pixels, 'base64');
  if (bytes.length < 7 || bytes.toString('base64') !== pixels) return false;
  const width = bytes.readUInt16BE(0);
  const height = bytes.readUInt16BE(2);
  return width <= 2048 && height <= 2048 && bytes.length === 4 + width * height * 3;
}

export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  if (
    !(await guardPublicPost(req, res, {
      maxBytes: 3904096,
      limit: 8,
      windowMs: 600000,
      bucket: 'bank-receipt',
      honeypot: false,
      allowEphemeralFallback: true,
    }))
  )
    return;
  const body = object(req.body);
  const { number, minor, currency, pixels } = body;
  if (
    typeof number !== 'string' ||
    !numberPattern.test(number) ||
    !Number.isSafeInteger(minor) ||
    Number(minor) <= 0 ||
    Number(minor) > 2147483647 ||
    typeof currency !== 'string' ||
    !['LYD', 'USD'].includes(currency) ||
    typeof pixels !== 'string' ||
    pixels.length > 3900000 ||
    pixels.length < 12 ||
    !receiptFrame(pixels)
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
    const data = await store('bank-receipt', { number, credential, minor, currency, pixels });
    if (data.submitted !== true) throw new Error('invalid_response');
    return res.status(200).json({ ok: true, duplicate: data.duplicate === true });
  } catch (error) {
    return res
      .status(error instanceof Error && error.message === 'order_conflict' ? 409 : 503)
      .json({ ok: false });
  }
}
