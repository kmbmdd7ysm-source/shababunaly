import assert from 'node:assert/strict';
import { beforeEach } from 'node:test';
import { createHash, createHmac } from 'node:crypto';
import { useIsolatedEnvironment } from './environment.mjs';
export const ref = 'SHB-20261221-1234567',
  quote = 'QT-20261221-ABCD',
  special = 'SR-20261221-7654321';
export const email = 'fixture@example.test',
  guest = '10cfa721-accb-47e3-82a2-27fe6b46ed9d',
  idempotencyKey = '14012ea7-2392-4b46-8663-2bcb14c0137f';
export const site = 'https://fixture-shop.invalid',
  gateway = 'https://fixture-provider.invalid',
  cv = 'https://fixture-cv.invalid/api',
  db = 'https://fixture-db.invalid';
export const endpoint = cv + '/v1/public/store/shababuna/';
export const intent = endpoint + 'provider-intent',
  event = endpoint + 'provider-event';
export const checkout = gateway + '/checkout',
  redirect = gateway + '/go/test',
  refund = gateway + '/refund',
  rest = db + '/rest/v1/',
  user = db + '/auth/v1/user';
export const service = 'synthetic-role',
  secret = 'synthetic-test-service-credential-32-bytes',
  apiKey = 'synthetic-adapter',
  hookSecret = 'synthetic-webhook';
export const sha = (x) => createHash('sha256').update(x).digest('hex');
export const hmac = (raw, secret = hookSecret, encoding = 'hex') =>
  createHmac('sha256', secret).update(raw).digest(encoding);
export const token = (aal = 'aal2') =>
  'Bearer fake.' + Buffer.from(JSON.stringify({ aal })).toString('base64url') + '.test-only';
export function enableCV() {
  Object.assign(process.env, {
    CENTER_VISION_API_BASE_URL: cv,
    SHABABUNA_STORE_SECRET: secret,
    SHABABUNA_PAYMENT_CALLBACKS_ENABLED: 'true',
    SHABABUNA_PROVIDER_READY: 'true',
  });
}
export function enableDB() {
  Object.assign(process.env, { SUPABASE_URL: db, SUPABASE_SERVICE_ROLE_KEY: service });
}
export function enableGateway(prefix = 'PAYMENTS') {
  for (const [suffix, value] of Object.entries({
    SESSION_URL: checkout,
    RETRIEVE_URL: gateway + '/lookup/{transactionId}',
    REFUND_URL: refund,
    SECRET_KEY: apiKey,
    WEBHOOK_SECRET: hookSecret,
  }))
    process.env[prefix + '_' + suffix] = value;
}
export function disableDB() {
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
}
export const query = (prefix) => (url) => url.startsWith(prefix + '?');
export const row = (url, data, status = 200, method = 'GET') => ({ url, data, status, method });
export const post = (url, data, status = 200) => row(url, data, status, 'POST');
export const admin = (role = 'operations', status = 200) =>
  row(user, { id: 'fixture-staff', app_metadata: { role } }, status);
export const blob = (eventName, id) =>
  row(
    'https://vercel.com/api/blob/?' +
      new URLSearchParams({ pathname: 'analytics/commerce/' + eventName + '/' + id + '.json' }),
    {},
    200,
    'PUT',
  );
export function enableAnalytics() {
  process.env.BLOB_READ_WRITE_TOKEN = 'fake_local_token_fixture';
}
export const json = (call) => JSON.parse(call.init.body);

export function useProviderFixtures() {
  useIsolatedEnvironment();
  beforeEach(() => {
    process.env.SITE_URL = site;
    enableGateway();
    enableDB();
  });
}
export async function execute(handler, req, code, expected, queue = [], limit = true) {
  const originalFetch = globalThis.fetch;
  const calls = [],
    errors = [],
    headers = {};
  let status, body;
  const res = {
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(s) {
      status = s;
      return {
        json(x) {
          body = x;
        },
      };
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    const method = init.method || 'GET';
    if (url === rest + 'rpc/consume_edge_rate_limit' && method === 'POST')
      return Response.json(limit);
    const index = calls.length;
    const plan = queue[index];
    calls.push({ url, method, init });
    if (
      !plan ||
      plan.method !== method ||
      !(typeof plan.url === 'function' ? plan.url(url) : plan.url === url)
    ) {
      errors.push('Unexpected ' + method + ' ' + url + ' at index ' + index);
      throw new Error('unexpected_fetch');
    }
    if (plan.error) throw plan.error;
    const data = typeof plan.data === 'function' ? plan.data({ url, method, init }) : plan.data;
    return typeof data === 'string' || data instanceof Uint8Array
      ? new Response(data, { status: plan.status })
      : Response.json(data, { status: plan.status });
  };
  try {
    await handler(req, res);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(errors, []);
  assert.equal(
    calls.length,
    queue.length,
    'unexpected number of upstream requests for ' + code + ' ' + JSON.stringify(body),
  );
  assert.equal(status, code, JSON.stringify(body));
  assert.ok(body && typeof body === 'object');
  if (typeof expected === 'string') assert.equal(body.error, expected);
  else if (expected) assert.deepEqual(body, expected);
  if (status !== 405) assert.match(headers['cache-control'], /no-store/);
  if (status !== 405) assert.equal(headers['x-content-type-options'], 'nosniff');
  if (status === 405) assert.ok(['GET', 'POST', 'GET, POST', undefined].includes(headers.allow));
  for (const marker of [service, secret, apiKey, hookSecret])
    assert(!JSON.stringify(body).includes(marker));
  return { body, calls, headers };
}
export const req = (body, headers = {}) => ({ body, headers, method: 'POST' });
export const invalidOrigin = { origin: 'https://untrusted.invalid', host: 'fixture-shop.invalid' };
export const staff = { authorization: token() };
export const customer = { authorization: token('aal1') };
export const file = {
  name: 'badge.webp',
  mime: 'image/webp',
  base64: 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA',
};
export const fileBuffer = Buffer.from(file.base64, 'base64');
export const pdf = {
  name: 'request.pdf',
  mime: 'application/pdf',
  base64: Buffer.from('%PDF-1.7\nSynthetic artwork').toString('base64'),
};
export const captcha = 'verification-not-configured';
export const logo = { idempotencyKey, turnstileToken: captcha, files: [file] };
export const logoPath =
  'custom-design/' + idempotencyKey + '/' + sha(fileBuffer).slice(0, 24) + '-' + file.name;
export const store = db + '/storage/v1/object/';
export const media = rest + 'media_assets';
export const assetRow = {
  id: guest,
  owner_user_id: 'fixture-staff',
  storage_path: logoPath,
  bucket: 'media-quarantine',
  scan_status: 'quarantined',
  entity_id: idempotencyKey,
  entity_type: 'custom_design_logo',
  original_name: file.name,
  mime_type: file.mime,
  sha256: sha(fileBuffer),
  byte_size: fileBuffer.length,
};
export const insert = (data, status) => post(query(media), data, status);
export const lookup = (data, status) => row(query(media), data, status);
export const adminBody = {
  entityType: 'design',
  entityId: idempotencyKey,
  assetRole: 'logo',
  files: [file],
};
export const mediaWrite = (status = 200, kind = 'design') =>
  post(
    (url) =>
      url.startsWith(store + 'media-quarantine/' + kind + '/' + idempotencyKey + '/') &&
      url.endsWith('.webp'),
    {},
    status,
  );
