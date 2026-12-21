import { prepareArtwork, postWithProgress, type UploadControl } from './privateUploads.ts';
import { getSupabase } from './supabase.ts';

const clean = (value: unknown, max = 3000): string =>
  String(value ?? '')
    .trim()
    .slice(0, max);

async function authorizationHeader(): Promise<Record<string, string>> {
  const client = await getSupabase();
  if (!client) return {};
  const { data } = await client.auth.getSession();
  const token = data?.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function submitPublicQuote({
  payload,
  organizationId = null,
  files = [],
  upload,
  turnstileToken,
  idempotencyKey,
}: {
  payload: Record<string, unknown>;
  organizationId?: string | null;
  files?: File[];
  upload?: UploadControl;
  turnstileToken?: string;
  idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  const key = clean(idempotencyKey, 36) || globalThis.crypto?.randomUUID?.();
  if (!key) throw new Error('idempotency_unavailable');
  const prepared = await prepareArtwork(files);
  const artwork = await Promise.all(
    prepared.map(async (f, index) => {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('artwork_read_error'));
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.readAsDataURL(f);
      });
      return { name: f.name, mime: f.type, originalName: files[index]?.name, base64 };
    }),
  );
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(await authorizationHeader()),
  };
  const body = JSON.stringify({
    payload,
    artwork,
    organizationId,
    turnstileToken,
    idempotencyKey: key,
  });
  const response = upload
    ? await postWithProgress('/api/public-quote-request', headers, body, upload)
    : await fetch('/api/public-quote-request', {
        method: 'POST',
        headers,
        body,
        credentials: 'same-origin',
        cache: 'no-store',
      });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
    quote?: { id?: string; quote_number?: string; status?: string };
    error?: string;
    persisted?: boolean;
  };

  // The API owns persistence + notification fallback. A 202 email-only result
  // is intentionally returned as persisted:false rather than being disguised
  // as a stored quote by another browser-side provider call.
  if (response.ok && data?.quote?.id) return { ...data, idempotencyKey: key };

  const error = new Error(
    clean(data?.error || `quote_request_failed:${response.status}`, 180),
  ) as Error & {
    status?: number;
  };
  error.status = response.status;
  throw error;
}
