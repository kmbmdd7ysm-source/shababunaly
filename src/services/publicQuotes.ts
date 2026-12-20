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
  turnstileToken,
  idempotencyKey,
}: {
  payload: Record<string, unknown>;
  organizationId?: string | null;
  files?: File[];
  turnstileToken?: string;
  idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  const key = clean(idempotencyKey, 36) || globalThis.crypto?.randomUUID?.();
  if (!key) throw new Error('idempotency_unavailable');
  if (
    files.length > 5 ||
    files.some((f) => f.size > 2 * 1024 * 1024) ||
    files.reduce((n, f) => n + f.size, 0) > 3000000
  )
    throw new Error('files_too_large');
  const artwork = await Promise.all(
    files.map(async (f) => {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('artwork_read_error'));
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.readAsDataURL(f);
      });
      return { name: f.name, mime: f.type, base64 };
    }),
  );
  const response = await fetch('/api/public-quote-request', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(await authorizationHeader()),
    },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify({ payload, artwork, organizationId, turnstileToken, idempotencyKey: key }),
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
