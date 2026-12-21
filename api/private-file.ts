import { applyApiHeaders } from './_request-security.js';
import {
  getSupabaseAdminConfig,
  resolveSupabaseUser,
  supabaseAdminRequest,
} from './_supabase-admin.js';

const clean = (value: unknown, max = 1000): string =>
  String(value ?? '')
    .trim()
    .slice(0, max);
const STAFF_ROLES = new Set(['super_admin', 'admin', 'operations', 'sales']);

async function signedStorageUrl(bucket: string, path: string, expiresIn = 300) {
  const { base, serviceKey } = getSupabaseAdminConfig();
  const encodedPath = String(path).split('/').map(encodeURIComponent).join('/');
  const response = await fetch(
    `${base}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodedPath}`,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ expiresIn }),
      cache: 'no-store',
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.signedURL) throw new Error('signed_url_failed');
  return `${base}/storage/v1${data.signedURL}`;
}

type ApiReq = {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
};
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown; end?: () => unknown };
};
export default async function handler(req: ApiReq, res: ApiRes) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'no-store, private');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }

  try {
    const user = await resolveSupabaseUser(req.headers.authorization);
    if (!user?.id) return res.status(401).json({ ok: false, error: 'authentication_required' });
    const fileId = clean(req.query?.id || req.query?.assetId, 80);
    if (!/^[0-9a-f-]{36}$/i.test(fileId))
      return res.status(400).json({ ok: false, error: 'invalid_file_id' });

    const role = clean(user.app_metadata?.role, 80);
    const staff = STAFF_ROLES.has(role);

    const specialRows = await supabaseAdminRequest(
      `/rest/v1/special_request_files?select=*,special_requests!inner(user_id)&id=eq.${encodeURIComponent(fileId)}&limit=1`,
    ).catch(() => []);
    const special = Array.isArray(specialRows) ? specialRows[0] : null;
    if (special) {
      if (!staff && special.special_requests?.user_id !== user.id)
        return res.status(403).json({ ok: false, error: 'forbidden' });
      if (special.quarantine_status !== 'clean')
        return res.status(423).json({ ok: false, error: 'file_not_cleared' });
      return res.status(200).json({
        ok: true,
        url: await signedStorageUrl(special.storage_bucket, special.storage_path),
        expiresIn: 300,
        name: special.original_name,
        mime: special.detected_mime,
      });
    }

    const assetRows = await supabaseAdminRequest(
      `/rest/v1/media_assets?select=*&id=eq.${encodeURIComponent(fileId)}&limit=1`,
    ).catch(() => []);
    const asset = Array.isArray(assetRows) ? assetRows[0] : null;
    if (!asset) return res.status(404).json({ ok: false, error: 'file_not_found' });
    if (!staff && asset.owner_user_id !== user.id)
      return res.status(403).json({ ok: false, error: 'forbidden' });
    if (asset.scan_status !== 'clean')
      return res.status(423).json({ ok: false, error: 'file_not_cleared' });

    let expiresIn = 300;
    if (
      asset.entity_type === 'privacy_export' ||
      asset.bucket === (process.env.PRIVACY_EXPORT_BUCKET || 'privacy-exports')
    ) {
      if (asset.owner_user_id !== user.id)
        return res.status(403).json({ ok: false, error: 'forbidden' });
      const requests = await supabaseAdminRequest(
        `/rest/v1/privacy_export_requests?select=id,user_id,export_asset_id,status,expires_at&id=eq.${encodeURIComponent(asset.entity_id)}&user_id=eq.${encodeURIComponent(user.id)}&export_asset_id=eq.${fileId}&status=eq.ready&limit=1`,
      );
      const request = Array.isArray(requests) ? requests[0] : null;
      const remaining = Math.floor((Date.parse(request?.expires_at) - Date.now()) / 1000);
      if (
        !request ||
        request.id !== asset.entity_id ||
        request.user_id !== user.id ||
        request.export_asset_id !== fileId ||
        request.status !== 'ready' ||
        !Number.isFinite(remaining) ||
        remaining < 1
      )
        return res.status(410).json({ ok: false, error: 'export_unavailable' });
      expiresIn = Math.min(expiresIn, remaining);
    }

    return res.status(200).json({
      ok: true,
      url: await signedStorageUrl(asset.bucket, asset.storage_path, expiresIn),
      expiresIn,
      name: asset.original_name,
      mime: asset.mime_type,
    });
  } catch {
    return res.status(503).json({ ok: false, error: 'file_unavailable' });
  }
}
