import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { applyApiHeaders, guardPublicPost } from './_request-security.js';
import { mutateBlobJson, readBlobJson, writeBlobJson } from './_blob-store.js';
import { sessionFromRequest, userDesignsPath } from './_customer-session.js';
import { object, type Request, type Response } from './_store.js';

type Row = Record<string, unknown>;
type Draft = Row & {
  id: string;
  version: number;
  name: string;
  design_data: Row;
  grant?: { digest: string; until: number; proof: Row };
};
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const sharePath = (token: string) => 'proofs/' + hash(token) + '.json';
const plain = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 120) : '');
const image = (v: unknown) =>
  typeof v === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(v) ? v : '';
const strip = ({ grant, ...draft }: Draft) => ({
  ...draft,
  shared: Boolean(grant && grant.until > Date.now()),
});

// A proof is an immutable, view-only projection. No roster, contact details,
// file metadata, private comments, prices or customer identifiers are shared.
function proof(draft: Draft): Row {
  const source = draft.design_data;
  const data: Row = {};
  for (const key of [
    'productType',
    'teamName',
    'primary',
    'secondary',
    'accent',
    'number',
    'variant',
    'pattern',
    'font',
    'collar',
    'sleeve',
  ]) {
    data[key] = plain(source[key]);
  }
  data.logoPreview = image(source.logoPreview);
  const studio = object(source.studio);
  const layers = Array.isArray(studio.layers)
    ? studio.layers.slice(0, 80).map((value) => {
        const raw = object(value);
        const layer: Row = {};
        for (const key of [
          'type',
          'view',
          'x',
          'y',
          'width',
          'rotation',
          'color',
          'font',
          'visible',
          'locked',
          'zIndex',
        ]) {
          if (['string', 'number', 'boolean'].includes(typeof raw[key])) layer[key] = raw[key];
        }
        layer.content = raw.type === 'logo' ? image(raw.content) : plain(raw.content);
        return layer;
      })
    : [];
  data.studio = { layers, activeView: plain(studio.activeView) };
  return {
    id: 'preview',
    status: 'proof',
    permissions: 'view',
    version: draft.version,
    name: draft.name,
    productType: data.productType,
    designData: data,
  };
}

export async function readNativeProof(token: string) {
  if (!/^shv1_[a-f0-9]{64}$/.test(token)) return null;
  const { value } = await readBlobJson<{ owner: string; design: string; until: number }>(
    sharePath(token),
  );
  if (!value || value.until <= Date.now()) return null;
  const { value: drafts } = await readBlobJson<Draft[]>(userDesignsPath(value.owner));
  const grant = drafts?.find((d) => d.id === value.design)?.grant;
  return grant && grant.digest === hash(token) && grant.until > Date.now() ? grant.proof : null;
}

export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  const user = sessionFromRequest(req);
  if (!user) return res.status(401).json({ ok: false, error: 'authentication_required' });
  if (req.headers?.['x-shababuna-account'] !== user.id)
    return res.status(409).json({ ok: false, error: 'customer_session_changed' });
  const path = userDesignsPath(user.id);
  try {
    if (req.method === 'GET') {
      const { value } = await readBlobJson<Draft[]>(path);
      return res.status(200).json({ ok: true, designs: (value || []).map(strip) });
    }
    if (req.method !== 'POST')
      return res.status(405).json({ ok: false, error: 'method_not_allowed' });
    if (
      !(await guardPublicPost(req, res, {
        bucket: 'customer-designs',
        maxBytes: 2_300_000,
        limit: 90,
        windowMs: 600000,
        honeypot: false,
        allowEphemeralFallback: true,
      }))
    )
      return;
    const body = object(req.body);
    const id = body.id || 'native-' + randomUUID();
    const action = String(body.action || '');
    if (
      typeof id !== 'string' ||
      !/^native-[a-f0-9-]{36}$/.test(id) ||
      !['save', 'share', 'revoke', 'remove'].includes(action)
    )
      return res.status(400).json({ ok: false, error: 'invalid_design' });
    const token = 'shv1_' + randomBytes(32).toString('hex');
    const until = Date.now() + 7 * 86400000;
    if (action === 'share') {
      const { value } = await readBlobJson<Draft[]>(path);
      if (!value?.some((d) => d.id === id && d.version === body.version))
        return res.status(409).json({ ok: false, error: 'design_conflict' });
      await writeBlobJson(
        sharePath(token),
        { owner: user.id, design: id, until },
        { allowOverwrite: false },
      );
    }
    const saved = await mutateBlobJson<Draft[]>(path, [], (drafts) => {
      const old = drafts.find((d) => d.id === id);
      if ((old && old.version !== body.version) || (!old && (body.id || action !== 'save')))
        throw new Error('design_conflict');
      const others = drafts.filter((d) => d.id !== id);
      if (action === 'remove') return others;
      let next: Draft;
      if (old && action === 'share')
        next = { ...old, grant: { digest: hash(token), until, proof: proof(old) } };
      else if (old && action === 'revoke') {
        next = { ...old };
        delete next.grant;
      } else {
        const data = object(body.design);
        if (!plain(data.productType)) throw new Error('invalid_design');
        const now = new Date().toISOString();
        next = {
          ...old,
          id,
          version: (old?.version || 0) + 1,
          name: plain(body.name) || old?.name || plain(data.teamName) || 'Design',
          product_type: plain(data.productType),
          design_data: data,
          user_id: user.id,
          status: 'draft',
          created_at: old?.created_at || now,
          updated_at: now,
        };
      }
      const records = [next, ...others];
      if (records.length > 80 || Buffer.byteLength(JSON.stringify(records)) > 3_800_000)
        throw new Error('design_storage_full');
      return records;
    });
    const draft = saved.find((d) => d.id === id);
    return res
      .status(200)
      .json({
        ok: true,
        design: draft ? strip(draft) : null,
        ...(action === 'share' ? { token, until } : {}),
      });
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    if (['design_conflict', 'invalid_design', 'design_storage_full'].includes(reason))
      return res
        .status(reason === 'design_conflict' ? 409 : 400)
        .json({ ok: false, error: reason });
    return res.status(503).json({ ok: false, error: 'design_storage_unavailable' });
  }
}
