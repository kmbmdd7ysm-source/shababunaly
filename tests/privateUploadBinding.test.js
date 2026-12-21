import test from 'node:test';
import assert from 'node:assert/strict';
import { customDesignAssetInternals } from '../api/custom-design-asset.ts';
import { discardUnlinked } from '../api/_quarantine.ts';
import { guardPublicPost } from '../api/_request-security.ts';

test('private logo retries bind owner, request and content without disclosing paths', () => {
  const asset = {
    id: 'test-asset',
    owner_user_id: 'customer',
    entity_id: 'request',
    entity_type: 'custom_design_logo',
    visibility: 'private',
    storage_path: 'private-path',
    sha256: 'digest',
    bucket: 'media-quarantine',
    original_name: 'badge.png',
    scan_status: 'quarantined',
  };
  const read = (row, user = 'customer') =>
    customDesignAssetInternals.publicLogo(row, user, 'request', 'private-path', 'digest');
  const expected = { id: 'test-asset', original_name: 'badge.png', scan_status: 'quarantined' };
  assert.deepEqual(read(asset), expected);
  assert.deepEqual(read({ ...asset, owner_user_id: null }, null), expected);
  for (const [field, value] of Object.entries({
    id: '',
    entity_type: 'quote_logo',
    owner_user_id: 'another',
    entity_id: 'another',
    storage_path: 'another',
    sha256: 'another',
    visibility: 'public',
    bucket: 'public',
    scan_status: 'infected',
    original_name: null,
  }))
    assert.throws(() => read({ ...asset, [field]: value }), /invalid_logo_asset/);
  assert.throws(() => read(asset, null), /invalid_logo_asset/);
  assert.throws(() => read(null), /asset_create_failed/);
});
const setup = (t) => {
  const env = { ...process.env },
    original = globalThis.fetch;
  process.env.SUPABASE_URL = 'https://db.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-fixture';
  t.after(() => {
    globalThis.fetch = original;
    process.env = env;
  });
};
test('quarantine cleanup removes only the staged path after metadata deletion succeeds', async (t) => {
  setup(t);
  const upload = { id: 'test-media', bucket: 'media-quarantine', path: 'proof/test-media.png' };
  const called = [];
  for (const blocked of [false, true]) {
    called.length = 0;
    globalThis.fetch = async (url, options) => {
      called.push({ url, options });
      return new Response('', { status: blocked && options.method === 'DELETE' ? 409 : 200 });
    };
    await discardUnlinked(upload);
    assert.equal(called[0].url, 'https://db.invalid/rest/v1/media_assets?id=eq.test-media');
    assert.equal(called.length, 2);
    assert.equal(called[0].options.method, 'DELETE');
    for (const { options } of called) assert.equal(options.redirect, 'error');
    if (blocked) {
      assert.equal(called[1].options.method, 'POST');
      assert.equal(called[1].url, 'https://db.invalid/rest/v1/security_events');
      const event = JSON.parse(called[1].options.body);
      assert.equal(event.event_type, 'quarantine_cleanup_pending');
      assert.deepEqual(event.context, { assetId: upload.id });
      assert.equal(called[1].options.body.includes(upload.path), false);
    } else {
      assert.equal(called[1].options.method, 'DELETE');
      assert.equal(called[1].url, 'https://db.invalid/storage/v1/object/media-quarantine');
      assert.deepEqual(JSON.parse(called[1].options.body), { prefixes: [upload.path] });
    }
  }
});
test('a malformed rate limit response cannot grant upload access', async (t) => {
  setup(t);
  for (const decision of ['false', [], {}, null, 0]) {
    let status, body;
    globalThis.fetch = async (_url, init) => {
      assert.equal(init.redirect, 'error');
      return Response.json(decision);
    };
    const res = {
      setHeader() {},
      status(n) {
        status = n;
        return this;
      },
      json(v) {
        body = v;
      },
    };
    assert.equal(
      await guardPublicPost({ method: 'POST' }, res, {
        bucket: 'private-test',
        limit: 2,
        windowMs: 60000,
      }),
      false,
    );
    assert.equal(status, 503);
    assert.equal(body.error, 'security_service_unavailable');
  }
});
