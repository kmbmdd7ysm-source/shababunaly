import { randomUUID } from 'node:crypto';
import { getSupabaseAdminConfig, supabaseAdminRequest } from './_supabase-admin.js';
import { applyApiHeaders } from './_request-security.js';

const clean = (value: unknown, max = 1000): string =>
  String(value ?? '')
    .replace(/\0/g, '')
    .trim()
    .slice(0, max);
type ApiReq = { method?: string; headers?: Record<string, string | string[] | undefined> };
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};
const json = (res: ApiRes, status: number, body: unknown) => res.status(status).json(body);
const authorized = (req: ApiReq) =>
  Boolean(process.env.CRON_SECRET) &&
  clean(req.headers?.authorization, 800) === `Bearer ${clean(process.env.CRON_SECRET, 500)}`;

async function fetchRows(table: string, userId: string, foreign = 'user_id') {
  const sort =
    table === 'organization_members'
      ? 'organization_id'
      : table === 'user_state'
        ? 'user_id'
        : 'id';
  const rows: unknown[] = [];
  for (;;) {
    const page = await supabaseAdminRequest(
      `/rest/v1/${table}?select=*&${foreign}=eq.${encodeURIComponent(userId)}&order=${sort}.asc&offset=${rows.length}&limit=1000`,
    );
    if (!Array.isArray(page)) throw new Error('privacy_export_source_failed');
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

async function upload(bucket: string, path: string, bytes: string | Uint8Array | Buffer) {
  const { base, serviceKey } = getSupabaseAdminConfig();
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const response = await fetch(
    `${base}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        'x-upsert': 'false',
      },
      body: bytes as BodyInit,
    },
  );
  if (!response.ok) throw new Error(`privacy_export_upload_failed:${response.status}`);
}

async function buildExport(userId: string) {
  const [
    profiles,
    userState,
    addresses,
    orders,
    quotes,
    designs,
    rosters,
    returns,
    specialRequests,
    organizations,
    organizationMemberships,
    privacyRequests,
  ] = await Promise.all([
    fetchRows('profiles', userId, 'id'),
    fetchRows('user_state', userId),
    fetchRows('addresses', userId),
    fetchRows('orders', userId),
    fetchRows('quote_requests', userId),
    fetchRows('custom_designs', userId),
    fetchRows('team_rosters', userId),
    fetchRows('return_requests', userId),
    fetchRows('special_requests', userId),
    fetchRows('organizations', userId, 'created_by'),
    fetchRows('organization_members', userId),
    fetchRows('privacy_export_requests', userId),
  ]);

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    userId,
    profiles,
    userState,
    addresses,
    orders,
    quotes,
    designs,
    rosters,
    returns,
    specialRequests,
    organizations,
    organizationMemberships,
    privacyRequests,
  };
}

export default async function handler(req: ApiReq, res: ApiRes) {
  applyApiHeaders(res);
  if (!['GET', 'POST'].includes(String(req.method || ''))) {
    res.setHeader('Allow', 'GET, POST');
    return json(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  if (!authorized(req)) return json(res, 401, { ok: false, error: 'unauthorized' });

  try {
    const requests = await supabaseAdminRequest(
      '/rest/v1/privacy_export_requests?select=*&status=eq.requested&order=created_at.asc&limit=5',
    );
    let ready = 0;
    let failed = 0;

    if (!Array.isArray(requests)) throw new Error('invalid_export_queue');
    for (const request of requests) {
      const userId = String(request.user_id || '');
      const pathFilter = `/rest/v1/privacy_export_requests?id=eq.${encodeURIComponent(request.id)}&user_id=eq.${encodeURIComponent(userId)}`;
      const claim = await supabaseAdminRequest(`${pathFilter}&status=eq.requested&select=id`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status: 'processing', updated_at: new Date().toISOString() }),
      });
      // An overlapping run may have claimed this request after the queue read.
      if (Array.isArray(claim) && claim.length === 0) continue;
      if (!Array.isArray(claim) || claim[0]?.id !== request.id) throw new Error('claim_failed');
      const processing = `${pathFilter}&status=eq.processing`;
      try {
        const data = await buildExport(userId);
        const bytes = Buffer.from(JSON.stringify(data, null, 2));
        const assetId = randomUUID();
        const bucket = process.env.PRIVACY_EXPORT_BUCKET || 'privacy-exports';
        const path = `${userId}/${String(request.id)}.json`;
        await upload(bucket, path, bytes);

        const assets = await supabaseAdminRequest('/rest/v1/media_assets?select=*', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            id: assetId,
            owner_user_id: userId,
            entity_type: 'privacy_export',
            entity_id: request.id,
            bucket,
            storage_path: path,
            original_name: `shababuna-privacy-export-${request.id}.json`,
            mime_type: 'application/json',
            byte_size: bytes.length,
            scan_status: 'clean',
            visibility: 'private',
            metadata: { generated: true, schemaVersion: 1 },
          }),
        });

        if (!Array.isArray(assets) || assets[0]?.id !== assetId)
          throw new Error('privacy_export_asset_missing');
        const updated = await supabaseAdminRequest(`${processing}&select=id`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            status: 'ready',
            export_asset_id: assetId,
            expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
            error_message: null,
            updated_at: new Date().toISOString(),
          }),
        });
        if (!Array.isArray(updated) || updated[0]?.id !== request.id)
          throw new Error('privacy_export_confirmation_missing');
        ready += 1;
      } catch {
        await supabaseAdminRequest(processing, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            status: 'failed',
            error_message: 'privacy_export_failed',
            updated_at: new Date().toISOString(),
          }),
        });
        failed += 1;
      }
    }

    return json(res, 200, {
      ok: true,
      processed: ready + failed,
      ready,
      failed,
    });
  } catch {
    return json(res, 503, { ok: false, error: 'privacy_queue_unavailable' });
  }
}
