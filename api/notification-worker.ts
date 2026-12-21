import { resolveFormspreeEndpoint } from './_formspree-endpoint.js';
import { buildNotificationTemplate } from './_notification-templates.js';

type ApiReq = {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
};
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};

const clean = (value: unknown, max = 12000): string =>
  String(value ?? '')
    .replace(/\0/g, '')
    .slice(0, max);

const formspreeEndpoint = (): string => resolveFormspreeEndpoint();

const json = (res: ApiRes, status: number, body: unknown) => {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(status).json(body);
};

function authorized(req: ApiReq): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers?.authorization;
  return header === `Bearer ${secret}`;
}

async function supabaseRequest(path: string, options: RequestInit = {}) {
  const base = clean(process.env.SUPABASE_URL, 1000).replace(/\/$/, '');
  const key = clean(process.env.SUPABASE_SERVICE_ROLE_KEY, 5000);
  if (!base || !key) throw new Error('supabase_not_configured');
  if (new URL(base).protocol !== 'https:') throw new Error('invalid_database');
  const response = await fetch(`${base}/rest/v1/${path}`, {
    ...options,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...((options.headers as Record<string, string>) || {}),
    },
  });
  if (!response.ok) throw new Error('notification_store_unavailable');
  if (response.status === 204) return null;
  return response.json() as Promise<unknown>;
}

type Claim = Record<string, unknown> & { id: number; attempts: number };
function validClaims(rows: unknown): rows is Claim[] {
  if (!Array.isArray(rows) || rows.length > 25) return false;
  const seen = new Set<number>();
  for (const row of rows) {
    if (
      !row ||
      !Number.isSafeInteger(row.id) ||
      row.id <= 0 ||
      seen.has(row.id) ||
      row.delivery_status !== 'sending' ||
      !Number.isSafeInteger(row.attempts) ||
      row.attempts < 1 ||
      !['event_type', 'entity_type', 'entity_id'].every(
        (field) => typeof row[field] === 'string' && row[field].trim(),
      ) ||
      !row.payload ||
      typeof row.payload !== 'object' ||
      Array.isArray(row.payload)
    )
      return false;
    seen.add(row.id);
  }
  return true;
}

async function persist(
  row: Claim,
  expected: 'sending' | 'dead_letter',
  change: Record<string, unknown>,
) {
  const saved = await supabaseRequest(
    `commerce_notifications?id=eq.${row.id}&attempts=eq.${row.attempts}&delivery_status=eq.${expected}&select=id,attempts,delivery_status`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ ...change, updated_at: new Date().toISOString() }),
    },
  );
  if (
    !Array.isArray(saved) ||
    saved.length !== 1 ||
    saved[0]?.id !== row.id ||
    saved[0].attempts !== row.attempts ||
    saved[0].delivery_status !== change.delivery_status
  )
    throw new Error('notification_update_unconfirmed');
}

async function deliver(row: Record<string, unknown>) {
  const endpoint = formspreeEndpoint();
  if (!/^https:\/\/formspree\.io\/f\/[A-Za-z0-9_-]+$/u.test(endpoint))
    throw new Error('formspree_not_configured');
  const payload =
    row.payload && typeof row.payload === 'object' ? (row.payload as Record<string, unknown>) : {};
  const template = buildNotificationTemplate(row) as Record<string, string>;
  const params = new URLSearchParams({
    _subject: clean(row.subject || template.title, 240),
    template_version: clean(template.templateVersion, 80),
    locale: clean(template.locale, 10),
    customer_message: clean(template.customerMessage, 5000),
    admin_summary: clean(template.adminSummary, 5000),
    _template: 'table',
    request_type: clean(row.event_type, 80),
    reference_id: clean(
      payload.orderNumber || payload.quoteNumber || payload.requestNumber || row.entity_id,
      160,
    ),
    customer_name: clean(payload.customerName || payload.name, 240),
    customer_email: clean(payload.customerEmail || row.recipient_email, 320),
    phone: clean(payload.phone || payload.customerPhone, 80),
    whatsapp: clean(payload.whatsapp, 80),
    country: clean(payload.country || payload.countryCode, 80),
    details: clean(
      payload.description || payload.details || payload.note || payload.staffNotes,
      5000,
    ),
    amount: clean(payload.amount ?? payload.total ?? payload.totalUsd, 80),
    currency: clean(payload.currency || 'USD', 12),
    payment_method: clean(payload.paymentMethod, 80),
    admin_order_url: clean(payload.adminOrderUrl, 1000),
    event_type: clean(row.event_type, 80),
    entity_type: clean(row.entity_type, 80),
    entity_id: clean(row.entity_id, 160),
    email: clean(payload.customerEmail || row.recipient_email, 320),
    _replyto: clean(payload.customerEmail || row.recipient_email, 320),
  });
  for (const [key, value] of Object.entries(payload).slice(0, 50)) {
    const field = clean(key, 80).replace(/[^A-Za-z0-9_.:-]/g, '_');
    if (field && !params.has(field))
      params.set(field, clean(typeof value === 'object' ? JSON.stringify(value) : value, 5000));
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    },
    body: params.toString(),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  return response.ok;
}

// The claim RPC reclaims stale sending rows. Place a durable manual-review
// hold first, so a crash or lost acknowledgement cannot trigger another send.
const hold = {
  delivery_status: 'dead_letter',
  available_at: '9999-12-31T23:59:59.000Z',
  last_error: 'delivery_unconfirmed',
};
async function alert(row: Claim, error: string) {
  try {
    await supabaseRequest('security_events', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        event_type: 'notification_dead_letter',
        severity: 'error',
        message: 'Commerce notification requires manual delivery review.',
        source: 'notification-worker',
        context: {
          entityType: row.entity_type,
          entityId: row.entity_id,
          notificationId: row.id,
          eventType: row.event_type,
          attempts: row.attempts,
          error,
        },
      }),
    });
  } catch {
    // The durable hold remains visible if alert creation fails.
  }
}

export default async function handler(req: ApiReq, res: ApiRes) {
  if (!['GET', 'POST'].includes(String(req.method || ''))) {
    res.setHeader('Allow', 'GET, POST');
    return json(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  if (!authorized(req)) return json(res, 401, { ok: false, error: 'unauthorized' });
  try {
    let expiredOrders = 0;
    try {
      const expiredResult = await supabaseRequest('rpc/expire_stale_commerce_orders', {
        method: 'POST',
        body: '{}',
      });
      if (
        typeof expiredResult === 'number' &&
        Number.isSafeInteger(expiredResult) &&
        expiredResult >= 0
      )
        expiredOrders = expiredResult;
    } catch {
      // Notification delivery must continue even if the optional expiry RPC is not deployed yet.
    }
    const rows = await supabaseRequest('rpc/claim_commerce_notifications', {
      method: 'POST',
      body: JSON.stringify({ p_limit: 25 }),
    });
    if (!validClaims(rows))
      return json(res, 503, { ok: false, error: 'invalid_notification_claim' });
    let sent = 0,
      failed = 0,
      unconfirmed = 0;
    for (const row of rows) {
      try {
        await persist(row, 'sending', { ...hold, dead_letter_at: new Date().toISOString() });
        let accepted: boolean;
        try {
          accepted = await deliver(row);
        } catch {
          await alert(row, hold.last_error);
          unconfirmed++;
          continue;
        }
        if (accepted) {
          await persist(row, 'dead_letter', {
            delivery_status: 'sent',
            sent_at: new Date().toISOString(),
            dead_letter_at: null,
            last_error: null,
          });
          sent++;
        } else {
          const exhausted = row.attempts >= 8;
          await persist(
            row,
            'dead_letter',
            exhausted
              ? { ...hold, last_error: 'formspree_rejected' }
              : {
                  delivery_status: 'failed',
                  last_error: 'formspree_rejected',
                  dead_letter_at: null,
                  available_at: new Date(Date.now() + 60000 * 2 ** row.attempts).toISOString(),
                },
          );
          if (exhausted) await alert(row, 'formspree_rejected');
          failed++;
        }
      } catch {
        // A failed state change never authorizes delivery or an automatic retry.
        unconfirmed++;
      }
    }
    const counts = { expiredOrders, processed: rows.length, sent, failed };
    if (unconfirmed)
      return json(res, 503, {
        ok: false,
        error: 'notification_unconfirmed',
        ...counts,
        unconfirmed,
      });
    return json(res, 200, { ok: true, ...counts });
  } catch {
    return json(res, 503, { ok: false, error: 'notification_store_unavailable' });
  }
}
