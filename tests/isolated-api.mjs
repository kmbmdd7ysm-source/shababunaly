import assert from 'node:assert/strict';

// Isolated handler cases must never inherit a real destination or credential.
export const isolatedDb = {
  SUPABASE_URL: 'https://db.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'unit-only',
};
export const isolatedStore = {
  CENTER_VISION_API_BASE_URL: 'https://center.invalid/api',
  SHABABUNA_STORE_SECRET: 'isolated-store-fixture'.repeat(2),
};
export const requestId = '683a09e1-897e-4fe1-ab2a-fbb8a79fc63b';
export const guestContext = 'acb23add-fa2d-4d41-ab2d-fb8ed0ceebb4';
export const orderNumber = 'SHB-20261023-0000063';

export function isolate(t, env = {}, respond = () => undefined) {
  const original = process.env;
  process.env = { NODE_ENV: 'test', ...env };
  t.after(() => {
    process.env = original;
  });
  const requests = [];
  const unexpected = [];
  t.mock.method(globalThis, 'fetch', async (target, init = {}) => {
    const url = new URL(target);
    const call = {
      url,
      init,
      method: init.method || 'GET',
      path: url.pathname,
      host: url.hostname,
    };
    requests.push(call);
    if (call.path === '/rest/v1/rpc/consume_edge_rate_limit') return Response.json(true);
    const response = await respond(call);
    if (!(response instanceof Response)) {
      unexpected.push(call.method + ' ' + call.host + call.path);
      throw new Error('unexpected_request');
    }
    return response;
  });
  t.after(() => assert.deepEqual(unexpected, []));
  return requests;
}

export async function invoke(handler, { method = 'POST', body, headers = {}, query = {} } = {}) {
  const response = {
    code: null,
    headers: {},
    data: null,
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value;
    },
    status(code) {
      this.code = code;
      return this;
    },
    json(data) {
      this.data = data;
      return this;
    },
    end() {
      return this;
    },
  };
  await handler({ method, body, headers, query }, response);
  return response;
}

export function staffHeaders(payload) {
  return {
    authorization:
      'Bearer sample.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sample',
  };
}
