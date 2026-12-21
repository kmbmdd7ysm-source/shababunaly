import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import privacy from '../api/privacy-worker.ts';
import retention from '../api/retention-worker.ts';
import download from '../api/private-file.ts';

const owner = randomUUID();
const request = { id: randomUUID(), user_id: owner };
const asset = {
  id: randomUUID(),
  owner_user_id: owner,
  entity_id: request.id,
  entity_type: 'privacy_export',
  scan_status: 'clean',
  bucket: 'privacy-exports',
  storage_path: owner + '/' + request.id + '.json',
};

function setup(t, provider) {
  const env = { ...process.env },
    original = globalThis.fetch;
  t.after(() => {
    process.env = env;
    globalThis.fetch = original;
  });
  process.env.CRON_SECRET = randomUUID();
  process.env.SUPABASE_URL = 'https://database.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-fixture';
  globalThis.fetch = async (input, { method = 'GET', body } = {}) => {
    const url = new URL(input);
    const data = body && JSON.parse(Buffer.from(body).toString('utf8'));
    return provider(url.pathname.split('/').pop(), method, data, url.searchParams);
  };
  return async (handler) => {
    const req = {
      method: 'GET',
      query: { id: asset.id },
      headers: { authorization: 'Bearer ' + process.env.CRON_SECRET },
    };
    return handler(req, {
      setHeader() {},
      status: (status) => ({ json: (body) => ({ status, body }) }),
    });
  };
}

for (const scenario of ['race', 'source', 'asset', 'ready']) {
  test(
    'private export verifies the claim, every source and the inserted asset — ' + scenario,
    async (t) => {
      const updates = [];
      let uploaded,
        orders = 0;
      const run = setup(t, (table, method, data, query) => {
        if (table === 'privacy_export_requests' && method === 'PATCH') {
          updates.push([query.get('status'), data.status]);
          return Response.json(scenario === 'race' ? [] : [{ id: request.id }]);
        }
        if (query.get('status') === 'eq.requested') return Response.json([request]);
        if (table === 'orders') {
          if (scenario === 'source') return new Response('fixture error', { status: 503 });
          orders++;
          return Response.json(
            query.get('offset') === '0'
              ? Array.from({ length: 1000 }, (_, id) => ({ id }))
              : [{ id: 1000 }],
          );
        }
        if (table.endsWith('.json')) uploaded = data;
        if (table === 'media_assets') return Response.json(scenario === 'asset' ? [] : [data]);
        return Response.json([]);
      });
      const { status, body } = await run(privacy);
      assert.equal(status, 200);
      assert.equal(body.ready, Number(scenario === 'ready'));
      assert.equal(body.processed, Number(scenario !== 'race'));
      assert.deepEqual(updates[0], ['eq.requested', 'processing']);
      if (scenario === 'race') assert.equal(orders, 0);
      else
        assert.deepEqual(updates[1], ['eq.processing', scenario === 'ready' ? 'ready' : 'failed']);
      if (scenario === 'race' || scenario === 'source') assert.equal(uploaded, undefined);
      else assert.equal(uploaded.orders[1000].id, 1000);
    },
  );
}

test('a private export must still belong to the requesting user and be valid for the signed lifetime', async (t) => {
  let user = owner,
    expires = Date.now() - 1000,
    linked = asset.id;
  const signed = [];
  const run = setup(t, (table, method, data) => {
    if (table === 'user') return Response.json({ id: user, app_metadata: { role: 'admin' } });
    if (table === 'special_request_files') return Response.json([]);
    if (table === 'media_assets') return Response.json([asset]);
    if (table === 'privacy_export_requests')
      return Response.json([
        {
          ...request,
          export_asset_id: linked,
          status: 'ready',
          expires_at: new Date(expires).toISOString(),
        },
      ]);
    signed.push(data.expiresIn);
    return Response.json({ signedURL: '/object/fixture' });
  });
  assert.equal((await run(download)).status, 410);
  expires = Date.now() + 30000;
  linked = randomUUID();
  assert.equal((await run(download)).status, 410);
  linked = asset.id;
  user = randomUUID();
  assert.equal((await run(download)).status, 403);
  assert.deepEqual(signed, []);
  user = owner;
  const { status, body } = await run(download);
  assert.equal(status, 200);
  assert.deepEqual(signed, [body.expiresIn]);
  assert.ok(signed[0] > 0 && signed[0] <= 30);
});

test('invalid retention periods cannot trigger a deletion and partial failures are visible', async (t) => {
  let attempts = 0;
  const run = setup(t, () => new Response(null, { status: ++attempts === 1 ? 500 : 204 }));
  for (const value of ['0', '-1', '0.5', 'oops', ' ']) {
    process.env.TELEMETRY_RETENTION_DAYS = value;
    assert.equal((await run(retention)).status, 503);
  }
  assert.equal(attempts, 0);
  process.env.TELEMETRY_RETENTION_DAYS = '90';
  const { status, body } = await run(retention);
  assert.equal(status, 503);
  assert.deepEqual(body, { ok: false, completed: 3, failed: 1 });
});
