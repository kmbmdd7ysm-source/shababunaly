import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import * as queue from '../src/services/sync/offlineQueue.ts';
import * as storage from '../src/services/sync/storage.ts';
import * as db from '../src/services/supabase.ts';
import { browserServices } from './api-fixtures/browser-services.mjs';
import { useIsolatedEnvironment } from './api-fixtures/environment.mjs';

const [ops, business] = await browserServices('operations', 'b2b');

// Keep the production module cached for other suites and load a second copy
// with Vite's development flag for the local-only workflows.
async function developmentBusiness() {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith('b2b.ts?development') && specifier.startsWith('.'))
        return next(specifier + '.ts', context);
      return next(specifier, context);
    },
    load(url, context, next) {
      const result = next(url, context);
      if (!url.endsWith('/src/services/b2b.ts?development')) return result;
      return {
        ...result,
        source:
          'import.meta.env = Object.freeze({ DEV: true });\n' +
          Buffer.from(result.source).toString(),
      };
    },
  });
  try {
    return await import('../src/services/b2b.ts?development');
  } finally {
    hook.deregister();
  }
}
const local = await developmentBusiness();

function replaceGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

function browserStorage(t) {
  const entries = new Map();
  replaceGlobal(t, 'localStorage', {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: (key) => entries.delete(key),
  });
  return entries;
}

describe('Isolated mutation replay and browser storage', () => {
  beforeEach(browserStorage);
  test('legacy guest edits stay separate from account edits with the same identifier', async () => {
    assert.deepEqual(queue.enqueueMutation(null), []);
    queue.enqueueMutation({ id: 'edit', value: 1 });
    queue.enqueueMutation('owner', { id: 'edit', value: 2 });
    queue.enqueueMutation('owner', { id: 'second', value: 3 });
    assert.equal(queue.enqueueMutation('owner', { id: 'edit', value: 4 })[0].value, 2);
    assert.equal(queue.queueRead(undefined)[0].value, 1);
    const result = await queue.replayQueue(null, async () =>
      assert.fail('unexpected guest replay'),
    );
    assert.deepEqual(result, { processed: 0, failed: 0, remaining: 0 });
    assert.deepEqual(queue.removeMutation('edit'), []);
    assert.deepEqual(
      queue.removeMutation('owner', 'second').map((row) => row.value),
      [2],
    );
    assert.equal(queue.queueClear('owner'), true);
    assert.deepEqual(queue.queueRead('owner'), []);
  });

  test('only due changes belonging to the active user run, cancellation preserves the tail', async () => {
    for (const row of [
      { id: 'foreign', userId: 'other' },
      { id: 'future', nextRetryAt: 200 },
      { id: 'exhausted', attempts: 8 },
      { id: 'ready', nextRetryAt: 0 },
      { id: 'tail' },
    ])
      queue.enqueueMutation('owner', { nextRetryAt: 100, ...row });
    const seen = [];
    const abort = new AbortController();
    const result = await queue.replayQueue(
      'owner',
      async (row) => {
        seen.push(row.id);
        abort.abort();
      },
      { signal: abort.signal, now: () => 100 },
    );
    assert.deepEqual(seen, ['ready']);
    assert.deepEqual(result, { processed: 1, failed: 0, remaining: 4 });
    assert.deepEqual(
      queue.queueRead('owner').map((r) => r.id),
      ['foreign', 'future', 'exhausted', 'tail'],
    );
  });

  test('transient failures wait until their precise retry time and do not starve later edits', async () => {
    for (const id of ['retry', 'pass']) queue.enqueueMutation('u', { id, nextRetryAt: 100 });
    const result = await queue.replayQueue(
      'u',
      async (row) => {
        if (row.id === 'retry') throw new Error('offline');
      },
      { now: () => 100 },
    );
    assert.deepEqual(result, { processed: 1, failed: 1, remaining: 1 });
    const [retry] = queue.queueRead('u');
    assert.deepEqual(retry, {
      id: 'retry',
      userId: 'u',
      attempts: 1,
      lastError: 'offline',
      lastAttemptAt: 100,
      nextRetryAt: 1100,
      createdAt: retry.createdAt,
      status: 'pending',
    });
    assert.deepEqual(
      await queue.replayQueue('u', async () => assert.fail('too early'), { now: () => 1099 }),
      { processed: 0, failed: 0, remaining: 1 },
    );
    const sent = [];
    assert.deepEqual(
      await queue.replayQueue('u', async (row) => sent.push(row.id), { now: () => 1100 }),
      { processed: 1, failed: 0, remaining: 0 },
    );
    assert.deepEqual(sent, ['retry']);
  });

  test('final failure is retained with bounded backoff and stopOnError leaves later work untouched', async () => {
    queue.enqueueMutation('u', { id: 'final', attempts: 7, nextRetryAt: 0 });
    queue.enqueueMutation('u', { id: 'next', nextRetryAt: 0 });
    const result = await queue.replayQueue('u', () => Promise.reject('denied'), {
      now: () => 10,
      stopOnError: true,
    });
    assert.deepEqual(result, { processed: 0, failed: 1, remaining: 2 });
    const [failed, next] = queue.queueRead('u');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.attempts, 8);
    assert.equal(failed.nextRetryAt, 30010);
    assert.equal(failed.lastError, 'denied');
    assert.equal(next.attempts, 0);
    assert.deepEqual(await queue.replayQueue('u', async () => {}), {
      processed: 1,
      failed: 0,
      remaining: 1,
    });
    assert.deepEqual(queue.queueRead('u'), [failed]);
    assert.deepEqual([null, 1, 2, 100].map(queue.backoffMs), [500, 1000, 2000, 30000]);
  });

  test('non-array queues and malformed entries cannot block valid work', async () => {
    const key = queue.queueKey('u');
    localStorage.setItem(key, '{}');
    assert.deepEqual(queue.queueRead('u'), []);
    const valid = { id: 'one', userId: 'u', payload: { version: 2 } };
    const invalid = [null, 3, {}, { id: 4 }, { id: ' ' }, { id: '' }];
    localStorage.setItem(key, JSON.stringify([...invalid, valid]));
    assert.deepEqual(queue.queueRead('u'), [valid]);
    for (const item of invalid) assert.deepEqual(queue.enqueueMutation('u', item), [valid]);
    const rows = queue.enqueueMutation('u', { id: 'two' });
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], valid);
    assert.deepEqual(JSON.parse(localStorage.getItem(key)), rows);
    const received = [];
    await queue.replayQueue('u', async (m) => received.push(m.id));
    assert.deepEqual(received, ['one', 'two']);
  });

  test('failed writes return the persisted queue without losing older work', () => {
    const before = queue.enqueueMutation('u', { id: 'existing' });
    localStorage.setItem = () => {
      throw new Error('quota');
    };
    assert.deepEqual(queue.enqueueMutation('u', { id: 'lost' }), before);
    assert.deepEqual(queue.removeMutation('u', 'existing'), before);
    assert.deepEqual(queue.updateMutation('u', 'existing', { attempts: 3 }), before);
    assert.deepEqual(queue.queueRead('u'), before);
    globalThis.localStorage = undefined;
    assert.deepEqual(queue.enqueueMutation('u', { id: 'lost' }), []);
    assert.equal(storage.safeWrite('x', {}), false);
    assert.equal(storage.safeRemove('x'), false);
  });

  test('invalid persisted data and denied browser storage are recoverable', () => {
    localStorage.setItem(queue.queueKey('owner'), 'null');
    assert.deepEqual(queue.queueRead('owner'), []);
    localStorage.setItem(queue.queueKey('owner'), '{');
    assert.deepEqual(queue.queueRead('owner'), []);
    storage.writeScoped('draft', null, 'legacy');
    storage.writeScoped('draft', 'owner', 'private');
    storage.clearUserScope(['draft'], 'owner');
    assert.equal(storage.readScoped('draft', 'owner', 'missing'), 'missing');
    storage.clearUserScope(['draft'], null);
    assert.equal(storage.readScoped('draft', null, ''), 'legacy');
    localStorage.removeItem = () => {
      throw new Error('blocked');
    };
    assert.equal(queue.queueClear('owner'), false);
  });

  test('a legacy event without an identifier does not prevent later valid storage events', (t) => {
    let listener;
    replaceGlobal(t, 'BroadcastChannel', undefined);
    replaceGlobal(t, 'addEventListener', (_, fn) => {
      listener = fn;
    });
    replaceGlobal(t, 'removeEventListener', () => {
      listener = null;
    });
    const seen = [];
    const channel = storage.createChannel('account', (m) => {
      seen.push(m.messageId);
    });
    const receive = (msg) =>
      listener({
        key: '__bc__:account',
        newValue: JSON.stringify({ originTabId: 'other', type: 'saved', payload: {}, ...msg }),
      });
    listener({ key: '__bc__:account', newValue: null });
    listener({ key: '__bc__:other', newValue: '{}' });
    receive({});
    receive({ messageId: 3 });
    receive({ messageId: ' ' });
    receive({ messageId: 'valid', originTabId: '' });
    assert.deepEqual(seen, []);
    const ids = Array.from({ length: 252 }, (_, i) => String(i));
    for (const messageId of ids) receive({ messageId });
    receive({ messageId: ids.at(-1) });
    assert.deepEqual(seen, ids);
    receive({ messageId: ids[0] });
    assert.deepEqual(seen, [...ids, ids[0]]);
    channel.close();
  });

  test('tab channels deliver once across both transports, bound replay memory and remove listeners', (t) => {
    let receiver, listener;
    replaceGlobal(t, 'crypto', {});
    replaceGlobal(
      t,
      'BroadcastChannel',
      class {
        constructor() {
          receiver = this;
        }
        postMessage(msg) {
          this.onmessage({ data: msg });
        }
        close() {
          this.closed = true;
        }
      },
    );
    replaceGlobal(t, 'addEventListener', (name, fn) => {
      assert.equal(name, 'storage');
      listener = fn;
    });
    replaceGlobal(t, 'removeEventListener', (name, fn) => {
      assert.equal(name, 'storage');
      assert.equal(fn, listener);
      listener = null;
    });
    const delivered = [];
    const channel = storage.createChannel('changes', (m) => delivered.push(m.messageId));
    assert.match(channel.tabId, /^tab-/);
    const localMessage = channel.post('update', 1);
    assert.ok(localMessage.messageId);
    const msg = { originTabId: 'other', messageId: 'first' };
    receiver.onmessage({ data: msg });
    listener({ key: '__bc__:changes', newValue: JSON.stringify(msg) });
    assert.deepEqual(delivered, ['first']);
    for (let i = 0; i < 250; i++) receiver.onmessage({ data: { ...msg, messageId: String(i) } });
    listener({ key: '__bc__:changes', newValue: JSON.stringify(msg) });
    assert.equal(delivered.length, 252);
    assert.equal(delivered.at(-1), 'first');
    channel.close();
    assert.equal(receiver.closed, true);
    assert.equal(listener, null);
    globalThis.BroadcastChannel = undefined;
    const client = storage.createChannel('other');
    assert.equal(client.post('refresh', {}).type, 'refresh');
    client.close();
  });
});

describe('Staff and organization transport boundaries', () => {
  useIsolatedEnvironment();
  let respond, calls, unexpected;
  const accessToken = 'synthetic',
    userId = 'sample-user';
  const localUrl = 'http://127.0.0.1:54322';
  const bad = () => Response.json({ code: '42501', message: 'denied by policy' }, { status: 403 });
  const noCloud = () => db.__setSupabaseBuildEnvForTests({});
  beforeEach((t) => {
    browserStorage(t);
    db.__resetSupabaseForTests();
    db.__setSupabaseBuildEnvForTests({
      VITE_ALLOW_LOCAL_SUPABASE: 'true',
      VITE_SUPABASE_URL: localUrl,
      VITE_SUPABASE_ANON_KEY: 'isolated-client-key-do-not-use',
    });
    calls = [];
    unexpected = [];
    respond = () => undefined;
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(input instanceof Request ? input.url : input, 'https://store.invalid');
      const path = url.pathname;
      if (path === '/api/public-config') return Response.json({});
      const request = {
        path,
        table: path.split('/').at(-1),
        method: init.method || 'GET',
        query: Object.fromEntries(url.searchParams),
        body: init.body ? JSON.parse(init.body) : null,
      };
      calls.push(request);
      const response = respond(request);
      if (!response) {
        unexpected.push(path);
        throw new Error('unexpected URL ' + path);
      }
      return response;
    };
  });
  afterEach(() => {
    db.__resetSupabaseForTests();
    ops.invalidateOperationsCache();
    assert.deepEqual(unexpected, []);
  });

  const item = { sku: 'A', warehouse_code: 'WH', on_hand: '2' };
  const batch = { sourceName: 'a.csv', rows: [item], batchId: 'local-batch' };
  const staffWrites = [
    [
      'updateSpecialRequest',
      { requestId: 'r', status: 'ready' },
      'staff_update_special_request',
      { p_request_id: 'r' },
    ],
    [
      'setShippingQuote',
      { orderId: 'o', amountUsd: 10, note: '' },
      'staff_set_shipping_quote',
      { p_note: '', p_shipping_total: 10 },
    ],
    [
      'updateOrderWorkflow',
      { orderId: 'o', orderStatus: 'shipped' },
      'staff_update_order_workflow',
      { p_order_status: 'shipped' },
    ],
    [
      'recordManualPayment',
      { orderId: 'o', amountUsd: 1, method: '' },
      'staff_record_payment',
      { p_method: 'cash' },
    ],
    [
      'updateQuoteWorkflow',
      { quoteId: 'q', status: 'sent', subtotal: 10, shippingTotal: 2 },
      'staff_update_quote',
      { p_total: 12 },
    ],
    [
      'publishDesignProof',
      { designId: 'd', proofUrls: ['https://image.invalid/proof'] },
      'staff_publish_design_proof',
      { p_design_id: 'd' },
    ],
    [
      'recordQuotePayment',
      { quoteId: 'q', amountUsd: 2, method: '' },
      'staff_record_quote_payment',
      { p_method: 'bank_transfer' },
    ],
    [
      'updateReturnRequest',
      { returnId: 'r', status: 'pending' },
      'staff_update_return_request',
      { p_refund_amount: null, p_staff_note: '' },
    ],
    [
      'recordRefund',
      { orderId: 'o', amountUsd: 1, method: '' },
      'staff_record_refund',
      { p_method: 'bank_transfer' },
    ],
    [
      'updateCatalogVariant',
      { variantId: 'v', inventoryQuantity: 0 },
      'staff_update_catalog_variant',
      { p_inventory_quantity: 0 },
    ],
    [
      'updateCatalogProduct',
      { productId: '' },
      'staff_update_catalog_product',
      { p_product_id: '' },
    ],
    [
      'setCountryShippingRate',
      { countryCode: 'tn', rateUsd: 12 },
      'staff_set_country_shipping_rate',
      { p_country_code: 'TN' },
    ],
    [
      'updateSiteContent',
      { contentKey: 'TITLE', contentValue: { en: 'Hello' } },
      'staff_update_site_content',
      { p_content_key: 'title' },
    ],
    [
      'recordStockMovement',
      { warehouseId: 'w', variantId: 'v', quantityDelta: -1, movementType: 'sale' },
      'staff_record_stock_movement',
      { p_quantity_delta: -1 },
    ],
    [
      'reviewPaymentProof',
      { proofId: 'p', status: 'rejected' },
      'staff_review_payment_proof',
      { p_proof_id: 'p', p_review_note: '' },
    ],
    [
      'previewInventoryImport',
      batch,
      'staff_apply_inventory_batch',
      { p_batch_id: 'local-batch', p_dry_run: true },
    ],
    [
      'applyInventoryImport',
      batch,
      'staff_apply_inventory_batch',
      { p_batch_id: 'local-batch', p_dry_run: false },
    ],
    [
      'rollbackInventoryImport',
      'local-batch',
      'staff_rollback_inventory_batch',
      { p_batch_id: 'local-batch' },
    ],
    [
      'retryCommerceNotification',
      '27',
      'staff_retry_commerce_notification',
      { p_notification_id: 27 },
    ],
    ['resolveSecurityEvent', 'ev', 'staff_resolve_security_event', { p_event_id: 'ev' }],
    [
      'updateMediaAsset',
      { assetId: 'a', retryScan: true },
      'staff_update_media_asset',
      { p_retry_scan: true },
    ],
    [
      'upsertShipment',
      { orderId: 'o', metadata: null },
      'staff_upsert_shipment',
      { p_order_id: 'o', p_metadata: {} },
    ],
    [
      'createCatalogProductDraft',
      { productId: 'p' },
      'staff_create_catalog_product_draft',
      { p_product_id: 'p' },
    ],
    [
      'addCatalogVariantDraft',
      { productId: 'p', sku: 'new' },
      'staff_add_catalog_variant_draft',
      { p_sku: 'new' },
    ],
    ['archiveCatalogProduct', 'p', 'staff_archive_catalog_product', { p_product_id: 'p' }],
  ];
  for (const [name, input, rpc, expected] of staffWrites) {
    test(name + ' propagates denied writes without sending a confirmation', async () => {
      respond = bad;
      await assert.rejects(ops[name](input), { code: '42501', message: 'denied by policy' });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].path, '/rest/v1/rpc/' + rpc);
      assert.equal(calls[0].method, 'POST');
      for (const [key, value] of Object.entries(expected))
        assert.deepEqual(calls[0].body[key], value);
    });
  }

  test('operational row permissions deny changes and deletions without reporting success', async () => {
    respond = bad;
    await assert.rejects(
      ops.upsertOperationalEntity('carriers', { id: 'carrier', name: 'Delivery' }),
      { code: '42501' },
    );
    await assert.rejects(ops.deleteOperationalEntity('carriers', 'carrier'), { code: '42501' });
    assert.deepEqual(
      calls.map((c) => [c.method, c.table]),
      [
        ['POST', 'carriers'],
        ['DELETE', 'carriers'],
      ],
    );
    assert.equal(calls[1].query.id, 'eq.carrier');
  });
  test('invalid staff forms do not reach the transport', async () => {
    await assert.rejects(
      ops.publishDesignProof({ designId: 'd', proofUrls: 'invalid' }),
      /proof_url_required/,
    );
    await assert.rejects(ops.setCountryShippingRate({ countryCode: '' }), /invalid_country_code/);
    await assert.rejects(
      ops.updateSiteContent({ contentKey: '', contentValue: {} }),
      /invalid_site_content/,
    );
    await assert.rejects(ops.loadOperationsSection(''), /unknown_operations_section/);
    assert.equal(calls.length, 0);
  });
  test('inventory uses empty cells for incomplete exports and imports without fabricating stock', () => {
    const header = 'warehouse_code,sku,on_hand,reserved,reorder_point,verified_at';
    assert.equal(ops.createInventoryCsv(null), header);
    assert.equal(ops.createInventoryCsv([{ variant_id: 'v' }]), header + '\n,v,,,,');
    assert.deepEqual(ops.parseInventoryCsv('warehouse_code,sku,on_hand,reorder_point\nWH,A'), [
      { warehouse_code: 'WH', sku: 'A', on_hand: '', reorder_point: '0', row_number: 2 },
    ]);
  });
  test('admin list supports a legacy array and an empty envelope, and reports malformed failures', async () => {
    const rows = [{ id: 'member' }];
    respond = () => Response.json(rows);
    assert.deepEqual(await ops.loadAdminUsers(accessToken), rows);
    respond = () => Response.json({ ok: true });
    assert.deepEqual(await ops.loadAdminUsers(accessToken), []);
    respond = () => new Response('maintenance', { status: 503 });
    await assert.rejects(ops.loadAdminUsers(accessToken), /admin_users_request_failed/);
    assert.deepEqual(
      calls.map((c) => c.path),
      Array(3).fill('/api/admin-users'),
    );
  });

  test('media and payment upload failures handle missing file data and non-JSON replies', async () => {
    globalThis.FileReader = class {
      readAsDataURL() {
        this.result = null;
        this.onload();
      }
    };
    const file = new File(['fixture'], 'proof.png', { type: 'image/png' });
    const input = {
      accessToken,
      files: [file],
      designId: 'd',
      entityId: 'ref',
      entityType: 'invoice',
      file,
      amount: 10,
    };
    respond = () => new Response('unavailable', { status: 503 });
    await assert.rejects(ops.uploadDesignProofFiles(input), /proof_upload_failed/);
    await assert.rejects(ops.uploadOperationalMedia(input), /media_upload_failed/);
    await assert.rejects(business.submitPaymentProof(input), /payment_proof_unavailable/);
    assert.deepEqual(
      calls.map((c) => c.body.files[0].base64),
      ['', '', ''],
    );
    respond = () => Response.json({ ok: true });
    assert.deepEqual(await ops.uploadDesignProofFiles(input), []);
    assert.deepEqual(await ops.uploadOperationalMedia(input), []);
  });
  test('unreadable payment or signature responses never navigate the browser', async () => {
    const redirects = [];
    globalThis.window = { location: { assign: (value) => redirects.push(value) } };
    const input = {
      accessToken,
      contractId: 'c',
      signerName: 'Sample',
      signerEmail: 'sample@example.invalid',
    };
    respond = () => new Response('unavailable', { status: 502 });
    await assert.rejects(
      business.signOrganizationContract({ ...input, signatureValue: 'Sample' }),
      /contract_sign_unavailable/,
    );
    await assert.rejects(
      business.startExternalContractSignature(input),
      /signature_provider_unavailable/,
    );
    respond = () => Response.json({ ok: true });
    await assert.rejects(
      business.startExternalContractSignature(input),
      /signature_provider_unavailable/,
    );
    respond = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('truncated'));
          },
        }),
      );
    await assert.rejects(
      business.startQuotePayment({
        quoteNumber: 'q',
        customerEmail: input.signerEmail,
        paymentMethod: 'card',
      }),
      /quote_payment_session_failed/,
    );
    assert.deepEqual(redirects, []);
  });

  test('development saves guest drafts and rosters without merging them into a customer account', async (t) => {
    noCloud();
    replaceGlobal(t, 'crypto', {});
    assert.equal(await local.ensureOrganization({ userId, name: 'Test club' }), null);
    const design = await local.duplicateCustomDesign({ userId: '', design: {} });
    assert.equal(design.user_id, null);
    assert.equal(design.name, 'Design Copy');
    assert.match(design.id, /^design-\d+-/);
    const roster = await local.saveRoster({
      userId: '',
      rows: [{ name: 'Sam', number: '7', size: 'm' }],
    });
    const quote = await local.createQuoteRequest({ userId: '', payload: { items: 1 } });
    assert.equal(roster.user_id, null);
    assert.equal(roster.players[0].jerseyName, 'SAM');
    assert.equal(roster.validation_errors, 0);
    assert.equal(quote.user_id, null);
    assert.equal(quote.status, 'under_review');
    assert.equal((await local.listSavedDesigns('guest'))[0].id, design.id);
    assert.equal((await local.listRosters('guest'))[0].id, roster.id);
    assert.equal((await local.listQuoteRequests('guest'))[0].id, quote.id);
    assert.deepEqual(await local.listRosters(userId), []);
    assert.deepEqual(await local.listQuoteRequests(userId), []);
    local.clearB2bLocalState('guest');
    assert.deepEqual(await local.listSavedDesigns('guest'), []);
    assert.deepEqual(await local.listRosters('guest'), []);
    assert.deepEqual(await local.listQuoteRequests('guest'), []);
    assert.equal(calls.length, 0);
  });
  test('local production updates sort by edit or creation, replace matching IDs and stay scoped', async () => {
    noCloud();
    const oldest = local.saveLocalProductionUpdate(userId, { id: 'a', created_at: '2020-01-01' });
    const newer = local.saveLocalProductionUpdate(userId, { id: 'b', created_at: '2020-03-01' });
    const instant = local.saveLocalProductionUpdate(userId, { status: 'started' });
    assert.match(instant.id, /^production-/);
    assert.ok(Date.parse(instant.created_at));
    assert.deepEqual(await local.listProductionUpdates(userId), [instant, newer, oldest]);
    const recent = local.saveLocalProductionUpdate(userId, { ...oldest, updated_at: '9999-01-01' });
    assert.deepEqual(await local.listProductionUpdates(userId), [recent, instant, newer]);
    local.saveLocalProductionUpdate('other', { id: 'keep' });
    local.clearB2bLocalState(userId);
    assert.deepEqual(await local.listProductionUpdates(userId), []);
    assert.equal((await local.listProductionUpdates('other'))[0].id, 'keep');
  });
  test('local cache ignores invalid JSON and wrong shapes and tolerates quota and deletion errors', async () => {
    noCloud();
    localStorage.setItem('shababuna-b2b-v2:production:' + userId, '{');
    localStorage.setItem('shababuna-b2b-v2:rosters:' + userId, '{"not":"an array"}');
    assert.deepEqual(await local.listProductionUpdates(userId), []);
    assert.deepEqual(await local.listRosters(userId), []);
    localStorage.setItem = () => {
      throw new Error('quota');
    };
    localStorage.removeItem = () => {
      throw new Error('disabled');
    };
    assert.equal((await local.saveRoster({ userId, name: 'Example' })).name, 'Example');
    assert.deepEqual(await local.listRosters(userId), []);
    assert.doesNotThrow(() => local.clearB2bLocalState(userId));
  });
  test('local cache retains at most 80 newest production entries per account', async () => {
    noCloud();
    for (let i = 0; i < 82; i++)
      local.saveLocalProductionUpdate(userId, {
        id: String(i),
        created_at: new Date(i * 1000).toISOString(),
      });
    const rows = await local.listProductionUpdates(userId);
    assert.equal(rows.length, 80);
    assert.equal(rows[0].id, '81');
    assert.equal(rows.at(-1).id, '2');
  });
  test('development keeps drafts available during a service outage while production propagates the failure', async () => {
    respond = bad;
    const design = await local.saveCustomDesign({ userId, design: { teamName: 'Local' } });
    const roster = await local.saveRoster({ userId, rows: [{ number: 7 }] });
    const quote = await local.createQuoteRequest({ userId, payload: { name: 'Q' } });
    const update = local.saveLocalProductionUpdate(userId, { id: 'u' });
    assert.equal((await local.listSavedDesigns(userId))[0].id, design.id);
    assert.equal((await local.listRosters(userId))[0].validation_errors, 2);
    assert.equal((await local.listQuoteRequests(userId))[0].id, quote.id);
    assert.deepEqual(await local.listProductionUpdates(userId), [update]);
    assert.deepEqual(await local.listDesignVersions(design.id), []);
    for (const run of [
      () => business.listSavedDesigns(userId),
      () => business.listRosters(userId),
      () => business.listQuoteRequests(userId),
      () => business.saveCustomDesign({ userId, design: { id: design.id } }),
      () => business.saveRoster({ userId, rosterId: roster.id }),
      () => business.createQuoteRequest({ userId, payload: { name: 'Q' } }),
    ])
      await assert.rejects(run(), { code: '42501' });
  });
  test('organization and project defaults preserve messages and normalize unexpected attachment data', async () => {
    respond = () => Response.json(null);
    assert.equal(await business.ensureOrganization({ userId, name: '' }), null);
    assert.equal(calls.length, 0);
    assert.equal(
      await business.ensureOrganization({ userId, name: ' Club ', type: '', countryCode: '' }),
      null,
    );
    assert.deepEqual(calls[0].body, {
      p_name: 'Club',
      p_organization_type: 'club',
      p_country_code: 'LY',
    });
    await assert.rejects(business.createProjectMessage({ body: '' }), /invalid_message/);
    await business.createProjectMessage({ body: ' Update ', attachmentIds: 'invalid' });
    assert.equal(calls.at(-1).body.p_body, 'Update');
    assert.deepEqual(calls.at(-1).body.p_attachment_ids, []);
    assert.deepEqual(await business.listDesignVersions('draft'), []);
    assert.deepEqual(await business.listRosters(userId), []);
  });
  test('production updates use only existing quote IDs and reject permission errors', async () => {
    respond = ({ table }) =>
      table === 'quote_requests' ? Response.json([{ id: 'quote-one' }, {}]) : Response.json(null);
    assert.deepEqual(await business.listProductionUpdates(userId), []);
    assert.equal(calls.at(-1).query.quote_id, 'in.(quote-one)');
    respond = ({ table }) =>
      table === 'production_updates'
        ? bad()
        : Response.json(table === 'quote_requests' ? [{ id: 'quote-two' }] : []);
    await assert.rejects(business.listProductionUpdates(userId), { code: '42501' });
    assert.equal(calls.at(-1).table, 'production_updates');
  });
  test('workspace ignores absent IDs, strips quote delimiters and loads partial data without widening filters', async () => {
    const data = {
      organization_members: [{ organization_id: 'team' }, { organization_id: 'team' }, {}],
      orders: [{}],
      quote_requests: [{ id: 'QT-"1"' }],
      invoices: [{ id: 'invoice' }],
    };
    respond = ({ table }) => Response.json(data[table] ?? null);
    const workspace = await business.loadEnterpriseWorkspace(userId);
    assert.deepEqual(workspace.organizations, ['team']);
    assert.deepEqual(workspace.invoices, data.invoices);
    assert.deepEqual(workspace.contracts, []);
    assert.deepEqual(workspace.shipments, []);
    assert.equal(calls.find((c) => c.table === 'shipments').query.or, '(quote_id.in.("QT-1"))');
    calls.length = 0;
    data.orders = [{ id: 'order' }];
    data.quote_requests = [{}];
    respond = ({ table }) => (table === 'shipments' ? bad() : Response.json(data[table] ?? []));
    assert.deepEqual((await business.loadEnterpriseWorkspace(userId)).shipments, []);
    assert.equal(calls.find((c) => c.table === 'shipments').query.or, '(order_id.in.(order))');
  });
  test('team lockers validate slugs, surface a product error, and treat empty results as an empty collection', async () => {
    const store = { id: 'team', status: 'active' };
    await assert.rejects(business.getTeamLocker(undefined), /invalid_team_locker/);
    assert.equal(calls.length, 0);
    respond = ({ table }) => (table === 'team_locker_stores' ? Response.json(store) : bad());
    await assert.rejects(business.getTeamLocker('team'), { code: '42501' });
    assert.equal(calls.at(-1).query.locker_store_id, 'eq.team');
    respond = ({ table }) => Response.json(table === 'team_locker_stores' ? store : null);
    assert.deepEqual(await business.getTeamLocker('team'), { store, products: [] });
  });
});
