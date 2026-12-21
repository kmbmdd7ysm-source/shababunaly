import { randomUUID } from 'node:crypto';
import { discardUnlinked, putPrivateObject, type Upload } from './_quarantine.js';
import { requireStaffSession } from './_staff-auth.js';
import { validateEncodedFiles } from './_file-security.js';
import { supabaseAdminRequest } from './_supabase-admin.js';
import { applyApiHeaders } from './_request-security.js';

type ApiReq = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
};
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};

type EncodedFile = {
  name: string;
  extension: string;
  detectedMime: string;
  byteSize: number;
  sha256: string;
  buffer: Buffer | Uint8Array;
};

const clean = (value: unknown, max = 1000): string =>
  String(value ?? '')
    .replace(/\0/g, '')
    .trim()
    .slice(0, max);

const json = (res: ApiRes, status: number, body: unknown) => res.status(status).json(body);

export default async function handler(req: ApiReq, res: ApiRes) {
  applyApiHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  const staged: Upload[] = [];
  try {
    const staff = await requireStaffSession(req, { requireAal2: true });
    if (!staff.user.id) return json(res, 401, { ok: false, error: 'unauthorized' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const entityType = clean(body.entityType, 80);
    const entityId = clean(body.entityId, 160);
    const assetRole = clean(body.assetRole || 'proof', 40);
    if (
      !/^[a-z0-9_-]{1,80}$/i.test(entityType) ||
      !/^[a-z0-9_-]{1,160}$/i.test(entityId) ||
      !['logo', 'sponsor', 'reference', 'proof', 'production', 'tech_pack'].includes(assetRole)
    )
      return json(res, 400, { ok: false, error: 'invalid_media_target' });
    const files = validateEncodedFiles(body.files) as EncodedFile[];
    if (!files.length) return json(res, 400, { ok: false, error: 'file_required' });
    const bucket = process.env.MEDIA_QUARANTINE_BUCKET || 'media-quarantine';
    const assets: Array<Record<string, unknown>> = [];
    for (const file of files) {
      const id = randomUUID();
      const path = `${entityType}/${entityId}/${id}.${file.extension}`;
      const upload = { id, bucket, path };
      await putPrivateObject(upload, file.buffer, file.detectedMime);
      staged.push(upload);
      const rows = (await supabaseAdminRequest('/rest/v1/media_assets?select=*', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          id,
          owner_user_id: staff.user.id,
          entity_type: entityType,
          entity_id: entityId,
          bucket,
          storage_path: path,
          original_name: file.name,
          mime_type: file.detectedMime,
          byte_size: file.byteSize,
          sha256: file.sha256,
          scan_status: 'quarantined',
          visibility: 'private',
          metadata: { assetRole, uploadedByRole: staff.role },
        }),
      })) as Array<Record<string, unknown>>;
      const asset = Array.isArray(rows) ? rows[0] : undefined;
      if (
        !asset ||
        asset.id !== id ||
        asset.storage_path !== path ||
        asset.owner_user_id !== staff.user.id ||
        asset.scan_status !== 'quarantined'
      )
        throw new Error('media_asset_create_failed');
      assets.push(asset);
    }
    if (entityType === 'design') {
      await supabaseAdminRequest('/rest/v1/design_assets', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify(
          assets.map((asset) => ({
            design_id: entityId,
            media_asset_id: asset.id,
            asset_role: assetRole,
          })),
        ),
      });
    }
    return json(res, 200, { ok: true, assets });
  } catch (error: unknown) {
    await Promise.all(staged.map(discardUnlinked));
    const msg = error instanceof Error ? error.message : '';
    if (['unauthorized', 'invalid_access_token', 'staff_required', 'mfa_required'].includes(msg))
      return json(res, ['unauthorized', 'invalid_access_token'].includes(msg) ? 401 : 403, {
        ok: false,
        error: msg,
      });
    if (
      [
        'too_many_files',
        'unsupported_file_type',
        'invalid_file_encoding',
        'invalid_file_size',
        'files_too_large',
        'executable_file_rejected',
        'file_signature_mismatch',
        'file_mime_mismatch',
        'product_image_must_be_image',
      ].includes(msg)
    )
      return json(res, 400, { ok: false, error: msg });
    return json(res, 503, { ok: false, error: 'media_upload_unavailable' });
  }
}
