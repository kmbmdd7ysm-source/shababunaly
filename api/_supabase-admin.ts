const clean = (value: unknown, max = 5000): string =>
  String(value ?? '')
    .trim()
    .slice(0, max);

type FetchOptions = RequestInit & { body?: BodyInit | null; headers?: HeadersInit };

// Credentials may travel over HTTP only to a local development/test instance.
export function isSecureDatabaseBase(base: string): boolean {
  try {
    const url = new URL(base);
    if (url.username || url.password || url.search || url.hash) return false;
    return (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development') &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    );
  } catch {
    return false;
  }
}

export function getSupabaseAdminConfig(): { base: string; serviceKey: string } {
  const base = clean(process.env.SUPABASE_URL, 1000).replace(/\/$/, '');
  const serviceKey = clean(process.env.SUPABASE_SERVICE_ROLE_KEY, 5000);
  if (!base || !serviceKey || !isSecureDatabaseBase(base))
    throw new Error('supabase_not_configured');
  return { base, serviceKey };
}

export async function supabaseAdminRequest(
  path: string,
  options: FetchOptions = {},
): Promise<unknown> {
  const { base, serviceKey } = getSupabaseAdminConfig();
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      Accept: 'application/json',
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      ...(options.body != null && !(options.body instanceof Uint8Array)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(options.headers || {}),
    },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`supabase:${response.status}:${text.slice(0, 500)}`) as Error & {
      status?: number;
    };
    error.status = response.status;
    throw error;
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

export async function resolveSupabaseUser(authorization: unknown): Promise<{
  id?: string;
  email?: string;
  app_metadata?: { role?: string; [key: string]: unknown };
  [key: string]: unknown;
} | null> {
  const token = clean(authorization, 6000).replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { base, serviceKey } = getSupabaseAdminConfig();
  const response = await fetch(`${base}/auth/v1/user`, {
    headers: { Accept: 'application/json', apikey: serviceKey, Authorization: `Bearer ${token}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error(`supabase_auth:${response.status}`);
  const user = (await response.json()) as { id?: string; [key: string]: unknown };
  return user?.id ? user : null;
}

export async function supabaseUserRequest(
  path: string,
  authorization: unknown,
  options: FetchOptions = {},
): Promise<unknown> {
  const token = clean(authorization, 6000).replace(/^Bearer\s+/i, '');
  if (!token) throw Object.assign(new Error('authentication_required'), { status: 401 });
  const { base, serviceKey } = getSupabaseAdminConfig();
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      Accept: 'application/json',
      apikey: serviceKey,
      Authorization: `Bearer ${token}`,
      ...(options.body != null && !(options.body instanceof Uint8Array)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(options.headers || {}),
    },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`supabase_user:${response.status}:${text.slice(0, 500)}`) as Error & {
      status?: number;
    };
    error.status = response.status;
    throw error;
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}
