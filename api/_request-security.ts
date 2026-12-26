import { createHash, timingSafeEqual } from 'node:crypto';
import { blobStoreConfigured, readBlobJson, writeBlobJson } from './_blob-store.js';
import { isSecureDatabaseBase } from './_supabase-admin.js';

export type ApiRequest = {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
  socket?: { remoteAddress?: string };
};

export type ApiResponse = {
  setHeader: (name: string, value: string) => void;
  status: (code: number) => { json: (body: unknown) => unknown };
  json?: (body: unknown) => unknown;
};

const developmentBuckets = new Map<string, { count: number; resetAt: number }>();
const clean = (value: unknown, max = 1000): string =>
  String(value ?? '')
    .trim()
    .slice(0, max);
const configuredSite = clean(process.env.SITE_URL || 'https://shababuna.ly', 1000).replace(
  /\/$/,
  '',
);
const allowedOrigins = new Set([
  configuredSite,
  'https://shababuna.ly',
  'https://www.shababuna.ly',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

function clientAddress(req: ApiRequest): string {
  const raw = clean(
    req.headers?.['x-forwarded-for'] ||
      req.headers?.['x-real-ip'] ||
      req.socket?.remoteAddress ||
      'unknown',
    200,
  );
  const first = raw.split(',')[0] || raw;
  return first.trim();
}

function secureEqual(left: unknown, right: unknown): boolean {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function applyApiHeaders(res: ApiResponse): void {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), usb=()');
  res.setHeader('X-Frame-Options', 'DENY');
}

// Native storefronts without a Supabase RPC use the existing private store.
// Keep the same fixed windows as consume_edge_rate_limit. Bound the number of
// keys, discard expired windows and never persist the address or user agent.
async function countDiagnostics(
  subjectHash: string,
  limit: number,
  windowMs: number,
  report: Record<string, unknown>,
) {
  const path = 'security/client-error/' + subjectHash.slice(0, 3) + '.json';
  const { value, etag } = await readBlobJson<{ window: number; counts: Record<string, number> }>(
    path,
  );
  const window = Math.floor(Date.now() / windowMs);
  if (
    value &&
    (!etag ||
      !Number.isSafeInteger(value.window) ||
      value.window > window ||
      !value.counts ||
      typeof value.counts !== 'object' ||
      Array.isArray(value.counts))
  )
    throw new Error('invalid_counter');
  const counts = value?.window === window ? value.counts : {};
  const count = counts[subjectHash] ?? 0;
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count >= limit ||
    (count === 0 && Object.keys(counts).length >= 256)
  )
    return false;
  counts[subjectHash] = count + 1;
  // Keep one anonymous signal per shard when no event sink is available.
  // The only possible values come from these two fixed lists.
  const kind =
    ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'NetworkError'].find(
      (name) => name === report.name,
    ) || 'Error';
  const route = typeof report.path === 'string' ? report.path : '';
  const area = /^\/(shop|products|search|cart|checkout)(?:\/|[?#]|$)/.exec(route)?.[1] || 'other';
  try {
    await writeBlobJson(
      path,
      { window, counts, lastSignal: { kind, area } },
      { ifMatch: etag, allowOverwrite: !!value },
    );
    return true;
  } catch (error) {
    // A competing conditional write owns this attempt. Never grant a report
    // that did not reserve its place in the durable counter.
    if ([409, 412].includes((error as { status: number }).status)) return false;
    throw error;
  }
}

async function consumeDurableLimit({
  bucket,
  subjectHash,
  limit,
  windowSeconds,
}: {
  bucket: string;
  subjectHash: string;
  limit: number;
  windowSeconds: number;
}): Promise<boolean | null> {
  const base = clean(process.env.SUPABASE_URL, 1000).replace(/\/$/, '');
  const key = clean(process.env.SUPABASE_SERVICE_ROLE_KEY, 5000);
  if (!base || !key) return null;
  if (!isSecureDatabaseBase(base)) throw new Error('invalid_database');
  const upstream = await fetch(`${base}/rest/v1/rpc/consume_edge_rate_limit`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      p_bucket: bucket,
      p_subject_hash: subjectHash,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!upstream.ok) throw new Error(`rate_limit_store:${upstream.status}`);
  const decision: unknown = await upstream.json();
  if (typeof decision !== 'boolean') throw new Error('invalid_rate_limit_response');
  return decision;
}

function consumeDevelopmentLimit(
  key: string,
  limit: number,
  windowMs: number,
): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  const current = developmentBuckets.get(key);
  const bucket =
    !current || current.resetAt <= now ? { count: 0, resetAt: now + windowMs } : current;
  bucket.count += 1;
  developmentBuckets.set(key, bucket);
  return {
    allowed: bucket.count <= limit,
    retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

export async function guardPublicRequest(
  req: ApiRequest,
  res: ApiResponse,
  {
    maxBytes = 64_000,
    limit = 12,
    windowMs = 60_000,
    bucket = 'public-request',
    honeypot = true,
    allowEphemeralFallback = false,
  }: {
    maxBytes?: number;
    limit?: number;
    windowMs?: number;
    bucket?: string;
    honeypot?: boolean;
    allowEphemeralFallback?: boolean;
  } = {},
): Promise<boolean> {
  applyApiHeaders(res);
  const origin = clean(req.headers?.origin, 1000);
  const requestHost = clean(req.headers?.['x-forwarded-host'] || req.headers?.host, 1000)
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  let sameOriginHost = false;
  if (origin && requestHost) {
    try {
      const parsed = new URL(origin);
      sameOriginHost =
        parsed.host.toLowerCase() === requestHost && ['https:', 'http:'].includes(parsed.protocol);
    } catch {
      sameOriginHost = false;
    }
  }
  // Static production origins plus the request's own host (including a Vercel
  // preview/custom domain) are allowed. Cross-site origins remain rejected.
  if (origin && !allowedOrigins.has(origin) && !sameOriginHost) {
    res.status(403).json({ ok: false, error: 'origin_not_allowed' });
    return false;
  }
  const size = Number(req.headers?.['content-length'] || 0);
  if (Number.isFinite(size) && size > maxBytes) {
    res.status(413).json({ ok: false, error: 'request_too_large' });
    return false;
  }
  const body =
    req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  if (honeypot && clean(body.website || body.company_website || body._gotcha, 500)) {
    res.status(200).json({ ok: true });
    return false;
  }

  const nativeDiagnostics =
    bucket === 'client-error' &&
    !process.env.SUPABASE_URL &&
    !process.env.SUPABASE_SERVICE_ROLE_KEY &&
    blobStoreConfigured();
  const storeSecret = process.env.SHABABUNA_STORE_SECRET?.trim() || '';
  const salt = clean(
    process.env.EDGE_RATE_LIMIT_SALT ||
      process.env.CRON_SECRET ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      (nativeDiagnostics && storeSecret.length >= 32 && storeSecret) ||
      (allowEphemeralFallback ? process.env.TURNSTILE_SECRET_KEY : ''),
    5000,
  );
  const subjectHash = createHash('sha256')
    .update(
      `${salt || 'development'}:${clientAddress(req)}:${clean(req.headers?.['user-agent'], 500)}`,
    )
    .digest('hex');
  if (!salt) {
    if (process.env.NODE_ENV === 'production' && !allowEphemeralFallback) {
      res.status(503).json({ ok: false, error: 'security_service_unavailable' });
      return false;
    }
    const fallback = consumeDevelopmentLimit(`${bucket}:${subjectHash}`, limit, windowMs);
    if (!fallback.allowed) {
      res.setHeader('Retry-After', String(fallback.retryAfter));
      res.status(429).json({ ok: false, error: 'rate_limited' });
      return false;
    }
    return true;
  }
  try {
    const allowed = nativeDiagnostics
      ? await countDiagnostics(subjectHash, limit, windowMs, body)
      : await consumeDurableLimit({
          bucket: clean(bucket, 80),
          subjectHash,
          limit,
          windowSeconds: Math.max(1, Math.ceil(windowMs / 1000)),
        });
    if (allowed === false) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(windowMs / 1000))));
      res.status(429).json({ ok: false, error: 'rate_limited' });
      return false;
    }
    if (allowed === null) {
      if (process.env.NODE_ENV === 'production' && !allowEphemeralFallback) {
        res.status(503).json({ ok: false, error: 'security_service_unavailable' });
        return false;
      }
      const fallback = consumeDevelopmentLimit(`${bucket}:${subjectHash}`, limit, windowMs);
      if (!fallback.allowed) {
        res.setHeader('Retry-After', String(fallback.retryAfter));
        res.status(429).json({ ok: false, error: 'rate_limited' });
        return false;
      }
    }
  } catch {
    if (!allowEphemeralFallback) {
      res.status(503).json({ ok: false, error: 'security_service_unavailable' });
      return false;
    }
    const fallback = consumeDevelopmentLimit(`${bucket}:${subjectHash}`, limit, windowMs);
    if (!fallback.allowed) {
      res.setHeader('Retry-After', String(fallback.retryAfter));
      res.status(429).json({ ok: false, error: 'rate_limited' });
      return false;
    }
  }
  return true;
}

export async function guardPublicPost(
  req: ApiRequest,
  res: ApiResponse,
  options: {
    maxBytes?: number;
    limit?: number;
    windowMs?: number;
    bucket?: string;
    honeypot?: boolean;
    allowEphemeralFallback?: boolean;
  } = {},
): Promise<boolean> {
  return guardPublicRequest(req, res, { ...options, honeypot: options.honeypot !== false });
}

export function verifyBearerSecret(header: unknown, expected: unknown): boolean {
  const provided = clean(header, 5000).replace(/^Bearer\s+/i, '');
  return Boolean(expected) && secureEqual(provided, expected);
}
