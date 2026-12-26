import { applyApiHeaders, guardPublicPost } from './_request-security.js';
import { supabaseAdminRequest } from './_supabase-admin.js';

type ApiReq = { method?: string; body?: unknown };
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};

const clean = (value: unknown, max = 600): string =>
  (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(
      /((?:access|refresh|service|auth|password|secret|token|api[-_]?key|account|iban|card|receipt|cookie)[\w.-]*\s*[=:]\s*)[^\s,;&]+/gi,
      '$1[redacted]',
    )
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, '[phone]')
    .slice(0, max);

// The browser is not a trusted privacy boundary. Keep bounded diagnostic
// scalars and discard nested objects, including file and payment payloads.
function safeContext(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => /^[a-z][\w.-]{0,63}$/i.test(key))
      .slice(0, 24)
      .map(([key, entry]) => {
        if (
          /auth|password|token|secret|address|email|phone|whatsapp|account|iban|bank|card|receipt|cookie|name|file|api[-_]?key/i.test(
            key,
          )
        )
          return [key, '[redacted]'];
        if (typeof entry === 'number' || typeof entry === 'boolean') return [key, entry];
        return [key, typeof entry === 'string' ? clean(entry, 300) : '[redacted]'];
      }),
  );
}

async function deliver(row: Record<string, unknown>) {
  const endpoint = process.env.ERROR_MONITORING_INGEST_URL?.trim();
  if (!endpoint) return;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password) return;
  const token = process.env.ERROR_MONITORING_TOKEN?.trim();
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(row),
    signal: AbortSignal.timeout(4000),
  });
  return response.ok;
}

const json = (res: ApiRes, status: number, body: unknown) => {
  applyApiHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).json(body);
};

export default async function handler(req: ApiReq, res: ApiRes) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'method_not_allowed' });
  const guarded = await guardPublicPost(req, res, {
    maxBytes: 20_000,
    limit: 20,
    windowMs: 60_000,
    bucket: 'client-error',
  });
  if (!guarded) return;
  const body =
    req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const timestamp = typeof body.occurredAt === 'string' ? Date.parse(body.occurredAt) : NaN;
  const row = {
    severity: 'error',
    source: 'browser',
    event_name: clean(body.event, 100) || 'client_error',
    error_name: clean(body.name, 100) || 'Error',
    message: clean(body.message),
    error_code: clean(body.code, 100),
    path: clean(body.path, 250).split(/[?#]/, 1)[0],
    context: safeContext(body.context),
    occurred_at: new Date(Number.isFinite(timestamp) ? timestamp : Date.now()).toISOString(),
  };
  // A broken monitoring destination must not interrupt the customer's flow.
  const [storage, monitoring] = await Promise.allSettled([
    supabaseAdminRequest('/rest/v1/security_events', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(row),
    }),
    deliver(row),
  ]);
  if (
    process.env.NODE_ENV === 'production' &&
    storage.status === 'rejected' &&
    !(monitoring.status === 'fulfilled' && monitoring.value)
  ) {
    // Native deployments may have neither destination. Runtime logs receive
    // only fixed classifications, never messages, URLs or user identifiers.
    const kind = [
      'TypeError',
      'RangeError',
      'SyntaxError',
      'ReferenceError',
      'NetworkError',
    ].includes(row.error_name)
      ? row.error_name
      : 'Error';
    const area =
      /^\/(shop|products|search|cart|checkout)(?:\/|$)/.exec(String(row.path))?.[1] || 'other';
    console.warn('browser_diagnostic', { kind, area });
  }
  return json(res, 202, { ok: true });
}
