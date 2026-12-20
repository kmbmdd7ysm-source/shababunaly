import { applyApiHeaders } from './_request-security.js';
import { configured, store, type Request, type Response } from './_store.js';
export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ ok: false });
  if (!configured()) return res.status(200).json({ ok: false, configured: false });
  try {
    const { variants, policy, capabilities, site } = await store('catalog', {});
    if (!Array.isArray(variants)) throw new Error('invalid_catalog');
    return res.status(200).json({ ok: true, variants, policy, capabilities, site });
  } catch {
    return res.status(503).json({ ok: false });
  }
}
