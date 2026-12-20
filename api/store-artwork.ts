import { timingSafeEqual } from 'node:crypto';
import { applyApiHeaders } from './_request-security.js';
import { object, type Request, type Response } from './_store.js';
import { readArtwork } from './_store-artwork.js';
// The scoped staff controller resolves the immutable inquiry and allowed
// attachment IDs before using this server-to-server endpoint.
export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'no-store, private');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const secret = process.env.SHABABUNA_STORE_SECRET?.trim();
  const expected = Buffer.from('Bearer ' + secret);
  const header = Buffer.from(String(req.headers?.authorization || ''));
  if (
    !secret ||
    secret.length < 32 ||
    header.length !== expected.length ||
    !timingSafeEqual(header, expected)
  )
    return res.status(401).json({ ok: false });
  try {
    const file = await readArtwork(String(object(req.body).id || ''));
    if (!file) return res.status(404).json({ ok: false });
    return res.status(200).json({ ok: true, file });
  } catch {
    return res.status(503).json({ ok: false });
  }
}
