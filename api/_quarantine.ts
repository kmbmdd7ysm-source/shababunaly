import { getSupabaseAdminConfig, supabaseAdminRequest } from './_supabase-admin.js';

export type Upload = { id: string; bucket: string; path: string };

export async function putPrivateObject({ bucket, path }: Upload, buffer: Uint8Array, mime: string) {
  const { base, serviceKey } = getSupabaseAdminConfig();
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  const response = await fetch(
    `${base}/storage/v1/object/${encodeURIComponent(bucket)}/${encoded}`,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': mime,
        'x-upsert': 'false',
      },
      body: buffer as BodyInit,
    },
  );
  if (!response.ok) throw new Error('storage_upload_failed');
}

// Only for a path generated for this request and acknowledged as newly
// created by storage. A referenced asset is protected by the foreign key.
// Never discard its underlying bytes after a failed or ambiguous delete.
export async function discardUnlinked(upload: Upload) {
  const { id, bucket, path } = upload;
  try {
    await supabaseAdminRequest('/rest/v1/media_assets?id=eq.' + encodeURIComponent(id), {
      method: 'DELETE',
      redirect: 'error',
    });
    await supabaseAdminRequest('/storage/v1/object/' + encodeURIComponent(bucket), {
      method: 'DELETE',
      redirect: 'error',
      body: JSON.stringify({ prefixes: [path] }),
    });
  } catch {
    // A failed delete may indicate an already linked record. Ask staff to
    // reconcile the asset without exposing the filename or customer details.
    await supabaseAdminRequest('/rest/v1/security_events', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        severity: 'warning',
        source: 'private_upload',
        event_type: 'quarantine_cleanup_pending',
        message: 'Verify unlinked private upload',
        context: { assetId: id },
      }),
    }).catch(() => null);
  }
}
