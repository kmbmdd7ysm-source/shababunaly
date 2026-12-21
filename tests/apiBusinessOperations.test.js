import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useIsolatedEnvironment } from './api-fixtures/environment.mjs';
import { randomUUID } from 'node:crypto';
import * as db from '../src/services/supabase.ts';
import { browserServices } from './api-fixtures/browser-services.mjs';
import adminUsersHandler from '../api/admin-users.ts';
import adminMediaUploadHandler from '../api/admin-media-upload.ts';
import paymentProofHandler from '../api/payment-proof.ts';
import contractSignHandler from '../api/contract-sign.ts';
import signatureEnvelopeHandler from '../api/signature-envelope.ts';
import createQuoteSessionHandler from '../api/create-quote-session.ts';
import customerDesignsHandler from '../api/customer-designs.ts';
const endpoints = {
  '/api/admin-users': adminUsersHandler,
  '/api/admin-media-upload': adminMediaUploadHandler,
  '/api/payment-proof': paymentProofHandler,
  '/api/contract-sign': contractSignHandler,
  '/api/signature-envelope': signatureEnvelopeHandler,
  '/api/create-quote-session': createQuoteSessionHandler,
  '/api/customer-designs': customerDesignsHandler,
};
const [ops, b] = await browserServices('operations', 'b2b');

describe('Organization and staff operations', () => {
  useIsolatedEnvironment();
  const site = 'https://storefront.invalid',
    database = 'https://database.invalid',
    queryClient = 'http://127.0.0.1:53999';
  const apiKey = randomUUID(),
    publishable = randomUUID();
  const staff = {
    id: randomUUID(),
    email: 'manager@example.invalid',
    app_metadata: { role: 'super_admin' },
  };
  const otherId = randomUUID();
  const jwt = (aal = 'aal2') =>
    'fixture.' + Buffer.from(JSON.stringify({ aal })).toString('base64url') + '.fixture';
  const accessToken = jwt();
  const img = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/rpUiAAAAAElFTkSuQmCC',
    'base64',
  );
  const file = () => new File([img], 'plain.png', { type: 'image/png' });
  const calls = [],
    api = [],
    issues = [],
    redirects = [],
    alerts = [];
  const json = (body, status = 200) => Response.json(body, { status });
  const status = (code) => new Response(null, { status: code });
  let user, provider, allow, failedRead, cookie;
  function configure(enabled = true) {
    db.__resetSupabaseForTests();
    db.__setSupabaseBuildEnvForTests(
      enabled
        ? {
            VITE_ALLOW_LOCAL_SUPABASE: 'true',
            VITE_SUPABASE_URL: queryClient,
            VITE_SUPABASE_ANON_KEY: publishable,
          }
        : {},
    );
  }
  beforeEach(() => {
    globalThis.fetch = fetchFixture;
    Object.assign(process.env, {
      SUPABASE_URL: database,
      SUPABASE_SERVICE_ROLE_KEY: apiKey,
      SITE_URL: site,
    });
    globalThis.FileReader = class {
      async readAsDataURL(file) {
        if (failedRead) return this.onerror();
        this.result =
          'data:' +
          file.type +
          ';base64,' +
          Buffer.from(await file.arrayBuffer()).toString('base64');
        this.onload();
      }
    };
    globalThis.window = { location: { origin: site, assign: (v) => redirects.push(v) } };

    for (const a of [calls, api, issues, redirects, alerts]) a.length = 0;
    user = structuredClone(staff);
    provider = null;
    allow = true;
    failedRead = false;
    cookie = '';
    ops.invalidateOperationsCache();
    configure();
  });
  afterEach(() => {
    db.__resetSupabaseForTests();
    assert.deepEqual(issues, []);
  });
  async function dispatch(path, { method = 'GET', headers = {}, body, query = {} } = {}) {
    let value, code;
    const outgoing = new Headers();
    const res = {
      setHeader(k, v) {
        outgoing.set(k, v);
      },
      status(c) {
        code = c;
        return {
          json(x) {
            value = x;
          },
        };
      },
    };
    await endpoints[path](
      {
        headers: { origin: site, host: 'storefront.invalid', cookie, ...headers },
        query,
        body,
        method,
      },
      res,
    );
    assert.match(outgoing.get('cache-control'), /no-store/);
    api.push({ path, method, code, body });
    return json(value, code);
  }
  async function localRequest(input, init = {}) {
    const url = new URL(input instanceof Request ? input.url : input, site),
      path = url.pathname,
      headers = new Headers(init.headers),
      method = init.method || 'GET';
    const body = init.body
      ? typeof init.body === 'string'
        ? JSON.parse(init.body)
        : init.body
      : null;
    if (url.origin === site) {
      if (path === '/api/public-config') return json({});
      if (path === '/api/formspree') {
        alerts.push(body);
        return json({ ok: false, error: 'local_only' }, 503);
      }
      assert.equal(init.cache, 'no-store');
      return dispatch(path, {
        headers: Object.fromEntries(headers),
        method,
        body,
        query: Object.fromEntries(url.searchParams),
      });
    }
    if (url.origin === database) {
      assert.equal(headers.get('apikey'), apiKey);
      if (path === '/rest/v1/rpc/consume_edge_rate_limit') return json(allow);
      if (path === '/auth/v1/user') return user ? json(user) : status(401);
    } else if (url.origin === queryClient) {
      assert.equal(headers.get('apikey'), publishable);
    } else if (!['https://signature.invalid', 'https://checkout.invalid'].includes(url.origin)) {
      throw new Error('Unplanned request');
    }
    const request = {
      path,
      body,
      method,
      headers,
      query: Object.fromEntries(url.searchParams),
      origin: url.origin,
      table: path.split('/').at(-1),
    };
    calls.push(request);
    assert.ok(provider, 'unexpected local request to ' + path);
    return provider(request);
  }
  const fetchFixture = async (...args) => {
    try {
      return await localRequest(...args);
    } catch (e) {
      issues.push(e.message);
      throw e;
    }
  };
  const rpc = (name) => calls.find((c) => c.table === name)?.body;
  const success = () => json({ ok: true });
  test('staff permissions derive from app roles only', () => {
    for (const role of ['sales', 'operations', 'super_admin', 'admin'])
      assert.equal(
        ops.getStaffRole({ app_metadata: { role: ' ' + role.toUpperCase() + ' ' } }),
        role,
      );
    for (const u of [
      null,
      { user_metadata: { role: 'super_admin' } },
      { app_metadata: { role: 'customer' } },
    ])
      assert.equal(ops.isStaffUser(u), false);
    assert.equal(ops.isStaffUser(staff), true);
  });
  test('shipping quotes validate the amount and tolerate unavailable notification delivery', async () => {
    provider = () => json({ order_number: 'ORD', shipping_total: 13.2 });
    await assert.rejects(
      ops.setShippingQuote({ orderId: 'o1', amountUsd: -2 }),
      /invalid_shipping_amount/,
    );
    const row = await ops.setShippingQuote({
      orderId: 'o1',
      amountUsd: '13.20',
      note: 'z'.repeat(510),
    });
    assert.equal(row.shipping_total, 13.2);
    assert.equal(rpc('staff_set_shipping_quote').p_note.length, 500);
    assert.equal(alerts.length, 1);
  });

  test('real role-management handlers deny unavailable sessions, MFA shortfalls, and non-super-admin users', async () => {
    await assert.rejects(ops.loadAdminUsers(), /staff_session_required/);
    await assert.rejects(ops.loadAdminUsers('bad'), /invalid_access_token/);
    await assert.rejects(ops.loadAdminUsers(jwt('aal1')), /mfa_required/);
    user.app_metadata.role = 'operations';
    await assert.rejects(ops.loadAdminUsers(accessToken), /staff_required/);
    user = null;
    await assert.rejects(ops.loadAdminUsers(accessToken), /unauthorized/);
    assert.equal(calls.length, 0);
  });
  test('admin listing limits page sizes, sanitizes metadata and keeps internal fields out of the client', async () => {
    provider = ({ headers }) => {
      assert.equal(headers.get('authorization'), 'Bearer ' + apiKey);
      return json({
        users: [
          {
            id: otherId,
            email: 'synthetic@example.invalid',
            privateField: 'private',
            app_metadata: { role: 'Sales', admin_note: 'private' },
            user_metadata: { fullName: 'Sample person', account_type: 'organization' },
          },
          { id: 'other' },
        ],
        total: 2,
      });
    };
    const rows = await ops.loadAdminUsers(accessToken);
    assert.equal(rows[0].displayName, 'Sample person');
    assert.equal(rows[0].role, 'sales');
    assert.equal(rows[1].role, 'customer');
    assert.equal(JSON.stringify(rows).includes('private'), false);
    const response = await dispatch('/api/admin-users', {
      headers: { authorization: 'Bearer ' + accessToken },
      query: { page: ['123456'], perPage: ['9999'] },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(calls.at(-1).query, { page: '1000', per_page: '100' });
    assert.equal((await dispatch('/api/admin-users', { method: 'POST' })).status, 405);
    assert.equal(
      (await dispatch('/api/admin-users', { headers: { 'content-length': ['20000'] } })).status,
      413,
    );
  });
  test('admin changes preserve unrelated metadata, remove customer role, and deny self-demotion', async () => {
    provider = ({ method, path, body }) => {
      assert.equal(path, '/auth/v1/admin/users/' + otherId);
      return json(
        method === 'GET'
          ? { id: otherId, app_metadata: { role: 'sales', provider: 'example' } }
          : { id: otherId, ...body },
      );
    };
    await assert.rejects(
      ops.updateAdminUserRole(accessToken, staff.id, 'admin'),
      /cannot_remove_own/,
    );
    await assert.rejects(
      ops.updateAdminUserRole(accessToken, 'bad-id', 'admin'),
      /invalid_role_update/,
    );
    await assert.rejects(
      ops.updateAdminUserRole(accessToken, otherId, 'owner'),
      /invalid_role_update/,
    );
    assert.equal(calls.length, 0);
    const r = await ops.updateAdminUserRole(accessToken, otherId, 'Operations');
    assert.equal(r.user.role, 'operations');
    assert.deepEqual(calls[1].body, { app_metadata: { provider: 'example', role: 'operations' } });
    await ops.updateAdminUserRole(accessToken, otherId, 'customer');
    assert.deepEqual(calls[3].body, { app_metadata: { provider: 'example' } });
    provider = () => status(502);
    await assert.rejects(ops.loadAdminUsers(accessToken), /supabase_auth/);
    assert.equal(api.at(-1).code, 502);
  });
  test('staff media and customer payment proof uploads require authentication, readable files and limits', async () => {
    for (const fn of [ops.uploadDesignProofFiles, ops.uploadOperationalMedia]) {
      await assert.rejects(fn({}), /staff_session_required/);
      await assert.rejects(fn({ accessToken }), /file_required/);
    }
    await assert.rejects(b.submitPaymentProof({}), /authentication_required/);
    for (const bad of [
      null,
      new File([], 'blank.png'),
      new File([Buffer.alloc(2097153)], 'large.png'),
    ])
      await assert.rejects(b.submitPaymentProof({ accessToken, file: bad }), /invalid_file_size/);
    await assert.rejects(
      b.submitPaymentProof({ accessToken, file: new File(['x'], 'a.txt', { type: 'text/plain' }) }),
      /unsupported_file_type/,
    );
    failedRead = true;
    await assert.rejects(b.submitPaymentProof({ accessToken, file: file() }), /file_read_failed/);
    await assert.rejects(
      ops.uploadOperationalMedia({ accessToken, files: [file()] }),
      /file_read_failed/,
    );
    assert.equal(api.length, 0);
  });
  function mediaStore({ path, method, headers, body, table }) {
    if (path.startsWith('/storage/v1/object/media-quarantine/')) {
      assert.equal(method, 'POST');
      assert.equal(headers.get('x-upsert'), 'false');
      assert.equal(headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(body), img);
      return success();
    }
    if (table === 'media_assets' && method === 'POST') {
      assert.equal(body.owner_user_id, staff.id);
      assert.equal(body.visibility, 'private');
      assert.equal(body.scan_status, 'quarantined');
      assert.equal(body.byte_size, img.length);
      return json([body]);
    }
    if (table === 'design_assets' || method === 'DELETE') return status(204);
    if (table === 'customer_register_payment_proof') {
      assert.equal(headers.get('authorization'), 'Bearer ' + accessToken);
      return json({ status: 'pending', id: otherId });
    }
    throw new Error('unexpected media object');
  }
  test('design uploads are limited to five quarantined private assets and linked to a design only after creation', async () => {
    provider = mediaStore;
    const files = Array.from({ length: 6 }, file);
    const assets = await ops.uploadDesignProofFiles({ accessToken, files, designId: otherId });
    assert.equal(assets.length, 5);
    assert.equal(calls.filter((c) => c.table === 'design_assets').length, 1);
    assert.equal(rpc('design_assets').length, 5);
    for (const row of assets) {
      assert.equal(row.metadata.assetRole, 'proof');
      assert.equal(row.metadata.uploadedByRole, 'super_admin');
      assert.equal(row.entity_id, otherId);
      assert.ok(
        rpc('design_assets').some(
          (c) => c.media_asset_id === row.id && c.design_id === otherId && c.asset_role === 'proof',
        ),
      );
    }
    const other = await ops.uploadOperationalMedia({
      accessToken,
      entityType: 'order',
      entityId: 'order1',
      files: { 0: file(), length: 1 },
    });
    assert.equal(other[0].metadata.assetRole, 'reference');
    await assert.rejects(
      ops.uploadOperationalMedia({
        accessToken,
        entityType: 'order',
        entityId: 'order1',
        assetRole: 'unsafe',
        files,
      }),
      /invalid_media_target/,
    );
    await assert.rejects(
      ops.uploadDesignProofFiles({ accessToken: jwt('aal1'), files, designId: 'test' }),
      /mfa_required/,
    );
  });
  const proofArgs = () => ({
    accessToken,
    entityType: 'invoice',
    entityId: otherId,
    file: file(),
    amount: '12.50',
    currency: 'lyd',
    note: 'x'.repeat(2100),
  });
  test('customer proof validation checks bytes, amount and ownership before exposing a pending record', async () => {
    provider = mediaStore;
    await assert.rejects(
      b.submitPaymentProof({ ...proofArgs(), amount: -1 }),
      /invalid_payment_proof_details/,
    );
    await assert.rejects(
      b.submitPaymentProof({
        ...proofArgs(),
        file: new File(['text'], 'file.png', { type: 'image/png' }),
      }),
      /file_signature_mismatch/,
    );
    assert.equal(calls.length, 0);
    const proof = await b.submitPaymentProof(proofArgs());
    assert.equal(proof.status, 'pending');
    const row = rpc('customer_register_payment_proof');
    assert.equal(row.p_media_asset_id, rpc('media_assets').id);
    assert.equal(row.p_amount, 12.5);
    assert.equal(row.p_currency, 'LYD');
    assert.equal(row.p_note.length, 2000);
    assert.equal(row.p_payment_method, 'bank_transfer');
    assert.equal(api.at(-1).code, 201);
  });
  test('failed registration cleans the payment asset row and its exact quarantine object in order', async () => {
    provider = (req) =>
      req.table === 'customer_register_payment_proof' ? status(503) : mediaStore(req);
    await assert.rejects(b.submitPaymentProof(proofArgs()), /payment_proof_unavailable/);
    const deletion = calls.find((c) => c.method === 'DELETE');
    assert.equal(deletion.table, 'media_assets');
    assert.equal(deletion.query.id, 'eq.' + rpc('media_assets').id);
    const cleanup = calls.filter((c) => c.method === 'DELETE');
    assert.equal(cleanup.length, 2);
    assert.equal(cleanup[1].path, '/storage/v1/object/media-quarantine');
    assert.deepEqual(cleanup[1].body.prefixes, [rpc('media_assets').storage_path]);
  });
  const signer = {
    accessToken,
    contractId: otherId,
    signerName: '  Example Customer  ',
    signerEmail: 'Alice@Example.invalid',
    signatureValue: 'SYNTHETIC SIGNATURE',
  };
  test('contract signing requires the confirmed customer and records consent and hashes instead of raw signatures', async () => {
    await assert.rejects(b.signOrganizationContract({}), /authentication_required/);
    await assert.rejects(
      b.signOrganizationContract({ ...signer, signatureValue: ' ' }),
      /invalid_signature_details/,
    );
    provider = ({ headers, table }) => {
      assert.equal(table, 'customer_sign_contract');
      assert.equal(headers.get('authorization'), 'Bearer ' + accessToken);
      return json({ id: otherId, status: 'signed' });
    };
    const signed = await b.signOrganizationContract(signer);
    assert.equal(signed.status, 'signed');
    const row = rpc('customer_sign_contract');
    assert.equal(row.p_signer_email, 'alice@example.invalid');
    assert.equal(row.p_signer_name, 'Example Customer');
    assert.equal(row.p_consent_text_version, '1.0');
    assert.match(row.p_signature_hash, /^[a-f0-9]{64}$/);
    assert.match(row.p_signed_payload_hash, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(row).includes(signer.signatureValue), false);
    provider = () => new Response('contract_expired', { status: 400 });
    await assert.rejects(b.signOrganizationContract(signer), /contract_expired/);
    user = null;
    await assert.rejects(b.signOrganizationContract(signer), /authentication_required/);
  });
  test('external signature redirect requires an eligible contract, HTTPS provider response and persisted envelope', async () => {
    await assert.rejects(b.startExternalContractSignature({}), /authentication_required/);
    await assert.rejects(
      b.startExternalContractSignature({ ...signer, contractId: 'invalid' }),
      /invalid_signature_details/,
    );
    provider = () => json([]);
    await assert.rejects(b.startExternalContractSignature(signer), /contract_not_found/);
    provider = () => json([{ status: 'signed' }]);
    await assert.rejects(b.startExternalContractSignature(signer), /contract_not_signable/);
    Object.assign(process.env, {
      SIGNATURE_PROVIDER: 'LocalSigningFixture',
      SIGNATURE_API_URL: 'https://signature.invalid/create',
      SIGNATURE_API_KEY: randomUUID(),
      SIGNATURE_WEBHOOK_SECRET: randomUUID(),
      SIGNATURE_PROVIDER_SCHEMA_VERSION: '1.0',
      SIGNATURE_PROVIDER_DOCS_URL: 'https://signature.invalid/docs',
      SIGNATURE_PROVIDER_SANDBOX_URL: 'https://signature.invalid/sandbox',
    });
    let url = 'http://signature.invalid/unsigned';
    provider = ({ table, body }) => {
      if (table === 'organization_contracts')
        return json([{ id: otherId, contract_number: 'C-1', terms_version: '1', status: 'sent' }]);
      if (table === 'create') {
        assert.equal(body.requireIdentityVerification, true);
        assert.equal(body.requireAuditCertificate, true);
        assert.equal(body.signer.clientUserId, staff.id);
        return json({ envelopeId: 'env1', signingUrl: url });
      }
      assert.equal(table, 'customer_prepare_external_signature');
      return json({ status: 'sent' });
    };
    await assert.rejects(
      b.startExternalContractSignature(signer),
      /invalid_signature|signature_provider_unavailable/,
    );
    assert.deepEqual(redirects, []);
    url = 'https://signature.invalid/envelope';
    await b.startExternalContractSignature(signer);
    assert.deepEqual(redirects, [url]);
    assert.equal(rpc('customer_prepare_external_signature').p_provider_envelope_id, 'env1');
  });
  const quote = {
    quoteNumber: 'QT-20261221-12345',
    customerEmail: 'q@example.invalid',
    paymentMethod: 'online_card',
  };
  test('quote checkout checks trusted owner, currency, due, expiry and status before providing a session', async () => {
    await assert.rejects(
      b.startQuotePayment({ ...quote, paymentMethod: 'unsupported' }),
      /invalid_quote_payment/,
    );
    await assert.rejects(b.startQuotePayment(quote), /payment_provider_not_connected/);
    process.env.PAYMENTS_SESSION_URL = 'https://checkout.invalid/session';
    process.env.PAYMENTS_SECRET_KEY = randomUUID();
    const valid = {
      id: otherId,
      status: 'deposit_required',
      quote_number: quote.quoteNumber,
      currency: 'USD',
      amount_due_now: '12.45',
      request_data: { customerEmail: quote.customerEmail },
    };
    for (const bad of [
      { status: 'cancelled' },
      { currency: 'LYD' },
      { amount_due_now: 0 },
      { expires_at: '2020-01-01' },
    ]) {
      provider = () => json([{ ...valid, ...bad }]);
      await assert.rejects(b.startQuotePayment(quote), /quote_not_payable/);
    }
    provider = () => json([valid]);
    await assert.rejects(
      b.startQuotePayment({ ...quote, customerEmail: 'other@example.invalid' }),
      /quote_customer_mismatch/,
    );
    assert.deepEqual(redirects, []);
    provider = ({ table }) =>
      table === 'quote_requests' ? json([valid]) : json({ url: 'https://checkout.invalid/pay' });
    await b.startQuotePayment(quote);
    assert.equal(rpc('session').trustedOrder.amountMinor, 1245);
    assert.equal(rpc('session').trustedOrder.entityType, 'quote');
    assert.deepEqual(redirects, ['https://checkout.invalid/pay']);
  });

  test('dashboard produces bounded, ordered app queries and fails rather than displaying incomplete financial data', async () => {
    provider = ({ table }) =>
      json(table === 'commerce_settings' ? [{ numeric_value: '8.25' }] : [{ table }]);
    const report = await ops.loadOperationsDashboard();
    assert.equal(report.exchangeRate, 8.25);
    assert.equal(report.orders[0].table, 'orders');
    assert.equal(report.warehouseInventory[0].table, 'warehouse_inventory');
    assert.equal(report.auditLog[0].table, 'operations_audit_log');
    assert.equal(calls.length, 36);
    assert.equal(calls.find((c) => c.table === 'orders').query.limit, '300');
    assert.equal(
      calls.find((c) => c.table === 'quote_requests').query.status,
      'not.in.(completed,cancelled)',
    );
    provider = ({ table }) =>
      table === 'payment_proofs' ? json({ message: 'denied' }, 403) : json([]);
    await assert.rejects(ops.loadOperationsDashboard(), { message: 'denied' });
    provider = () => status(204);
    const empty = await ops.loadOperationsDashboard();
    assert.equal(empty.exchangeRate, 9);
    for (const [key, value] of Object.entries(empty))
      if (key !== 'exchangeRate') assert.deepEqual(value, []);
  });
  test('section cache serves warm entries, honors force refresh and invalidation, and never caches failures', async () => {
    await assert.rejects(ops.loadOperationsSection('x'), /unknown_operations_section/);
    provider = ({ table }) => json([{ table }]);
    const report = await ops.loadOperationsSection('Shipping');
    assert.equal(report.shipmentItems[0].table, 'shipment_items');
    assert.equal(calls.length, 4);
    assert.equal(calls.find((c) => c.table === 'shipment_items').query.limit, '1000');
    assert.deepEqual(await ops.loadOperationsSection('shipping'), report);
    assert.equal(calls.length, 4);
    await ops.loadOperationsSection('shipping', { force: true });
    assert.equal(calls.length, 8);
    ops.invalidateOperationsCache('shipping');
    provider = () => json({ message: 'no access' }, 403);
    await assert.rejects(ops.loadOperationsSection('shipping'), { message: 'no access' });
    provider = () => status(204);
    assert.deepEqual((await ops.loadOperationsSection('shipping')).shipments, []);
  });
  test('operations services refuse reads and writes when no cloud configuration is present', async () => {
    configure(false);
    const methods = [
      'loadOperationsDashboard',
      'updateSpecialRequest',
      'setShippingQuote',
      'updateOrderWorkflow',
      'recordManualPayment',
      'updateQuoteWorkflow',
      'setExchangeRate',
      'publishDesignProof',
      'recordQuotePayment',
      'updateReturnRequest',
      'recordRefund',
      'updateCatalogVariant',
      'updateCatalogProduct',
      'setCountryShippingRate',
      'updateSiteContent',
      'recordStockMovement',
      'reviewPaymentProof',
      'previewInventoryImport',
      'applyInventoryImport',
      'rollbackInventoryImport',
      'retryCommerceNotification',
      'resolveSecurityEvent',
      'updateMediaAsset',
      'upsertShipment',
      'createCatalogProductDraft',
      'addCatalogVariantDraft',
      'archiveCatalogProduct',
    ];
    for (const name of methods) await assert.rejects(ops[name]({}), /cloud_not_configured/, name);
    await assert.rejects(ops.loadOperationsSection('payments'), /cloud_not_configured/);
    await assert.rejects(ops.upsertOperationalEntity('warehouses', {}), /cloud_not_configured/);
    await assert.rejects(ops.deleteOperationalEntity('warehouses', 'id'), /cloud_not_configured/);
    assert.equal(calls.length, 0);
    assert.equal(alerts.length, 0);
  });
  test('invalid totals, amounts, delays and currency rates are rejected before any provider call', async () => {
    for (const [method, input, error] of [
      ['recordManualPayment', { amountUsd: '0' }, 'invalid_payment_amount'],
      ['recordQuotePayment', { amountUsd: 'invalid' }, 'invalid_payment_amount'],
      ['recordRefund', { amountUsd: -1 }, 'invalid_refund_amount'],
      ['updateReturnRequest', { refundAmount: 'NaN' }, 'invalid_refund_amount'],
      ['setExchangeRate', 0, 'invalid_exchange_rate'],
      ['updateSpecialRequest', { taxTotal: -1 }, 'invalid_quote_amount'],
      ['updateSpecialRequest', { estimatedArrivalDays: '366' }, 'invalid_arrival_days'],
      ['updateSpecialRequest', { estimatedArrivalDays: 0 }, 'invalid_arrival_days'],
      ['updateSpecialRequest', { estimatedArrivalDays: 1.5 }, 'invalid_arrival_days'],
      ['updateQuoteWorkflow', { subtotal: 'bad' }, 'invalid_quote_subtotal'],
      ['updateQuoteWorkflow', { taxTotal: -1 }, 'invalid_quote_tax'],
      ['updateQuoteWorkflow', { discountTotal: Infinity }, 'invalid_quote_discount'],
      ['updateQuoteWorkflow', { shippingTotal: -1 }, 'invalid_quote_shipping'],
      ['setCountryShippingRate', { countryCode: 'ly' }, 'invalid_country_code'],
      ['setCountryShippingRate', { countryCode: 'X' }, 'invalid_country_code'],
      ['setCountryShippingRate', { countryCode: 'FR' }, 'active_shipping_rate_required'],
      [
        'setCountryShippingRate',
        { countryCode: 'US', rateUsd: -1 },
        'active_shipping_rate_required',
      ],
    ])
      await assert.rejects(ops[method](input), { message: error }, method);
    assert.equal(calls.length, 0);
  });
  test('special requests and quotes normalize dates, numeric fields, missing costs and discount floors', async () => {
    provider = success;
    await ops.updateSpecialRequest({
      requestId: 'request',
      status: 'quoted',
      productCost: '10.20',
      shippingCost: '',
      estimatedArrivalDays: '365',
      taxTotal: null,
      discountTotal: null,
      quoteExpiresAt: '2031-01-01',
    });
    const args = rpc('staff_update_special_request');
    assert.equal(args.p_product_cost, 10.2);
    assert.equal(args.p_shipping_cost, null);
    assert.equal(args.p_estimated_arrival_days, 365);
    assert.equal(args.p_quote_expires_at, '2031-01-01T00:00:00.000Z');
    await ops.updateSpecialRequest({ requestId: 'request', status: 'new' });
    assert.equal(calls.at(-1).body.p_quote_expires_at, null);
    await ops.updateQuoteWorkflow({
      quoteId: 'q',
      status: 'sent',
      subtotal: '12.20',
      shippingTotal: '2.40',
      taxTotal: '0.55',
      discountTotal: 1.2,
    });
    assert.equal(rpc('staff_update_quote').p_total, 13.95);
    await ops.updateQuoteWorkflow({
      quoteId: 'q',
      status: 'draft',
      subtotal: '',
      shippingTotal: '',
      discountTotal: null,
      taxTotal: null,
    });
    assert.equal(calls.at(-1).body.p_total, null);
    await ops.updateQuoteWorkflow({
      quoteId: 'q',
      status: 'sent',
      subtotal: 100,
      shippingTotal: 0,
      discountTotal: 120,
    });
    assert.equal(calls.at(-1).body.p_total, 0);
  });
  test('manual payments, review, returns, and refunds are linked to the right entities and use bounded notes', async () => {
    provider = () =>
      json({
        order_number: 'O',
        quote_number: 'Q',
        proof_number: 'P',
        return_number: 'R',
        status: 'received',
        request_data: { customerEmail: 'q@example.invalid' },
      });
    const long = 'test'.repeat(850);
    await ops.recordManualPayment({
      orderId: 'O',
      amountUsd: '19.90',
      note: long,
      reference: long,
    });
    assert.deepEqual(rpc('staff_record_payment'), {
      p_order_id: 'O',
      p_amount: 19.9,
      p_method: 'cash',
      p_reference: long.slice(0, 240),
      p_note: long.slice(0, 1000),
    });
    await ops.recordQuotePayment({ quoteId: 'Q', amountUsd: 15.01 });
    assert.equal(rpc('staff_record_quote_payment').p_method, 'bank_transfer');
    await ops.reviewPaymentProof({ proofId: 'P', status: 'rejected', note: long });
    assert.equal(rpc('staff_review_payment_proof').p_review_note.length, 2000);
    await ops.updateReturnRequest({
      returnId: 'R',
      status: 'approved',
      restock: true,
      refundAmount: '6',
      staffNote: long,
    });
    assert.equal(rpc('staff_update_return_request').p_restock, true);
    assert.equal(rpc('staff_update_return_request').p_staff_note.length, 3000);
    await ops.recordRefund({ orderId: 'O', amountUsd: 6, returnRequestId: 'R' });
    assert.equal(rpc('staff_record_refund').p_return_request_id, 'R');
    await ops.updateOrderWorkflow({ orderId: 'O', paymentStatus: 'refunded' });
    assert.deepEqual(rpc('staff_update_order_workflow'), {
      p_order_id: 'O',
      p_payment_status: 'refunded',
      p_order_status: null,
      p_fulfillment_status: null,
    });
    assert.equal(alerts.length, 6);
  });
  test('rejected payment writes cannot enqueue a success notification', async () => {
    provider = () => json({ message: 'already refunded', code: 'P0001' }, 409);
    await assert.rejects(ops.recordRefund({ amountUsd: 10, orderId: 'O' }), {
      message: 'already refunded',
    });
    await assert.rejects(ops.recordManualPayment({ amountUsd: 10, orderId: 'O' }), {
      message: 'already refunded',
    });
    assert.equal(alerts.length, 0);
  });
  test('country pricing, exchange rate and shipping exclude ambiguous parent records', async () => {
    provider = success;
    await ops.setCountryShippingRate({ countryCode: ' us ', rateUsd: '5', note: 'priority' });
    assert.equal(rpc('staff_set_country_shipping_rate').p_country_code, 'US');
    await ops.setCountryShippingRate({ countryCode: 'ae', active: false, rateUsd: '' });
    assert.equal(calls.at(-1).body.p_rate_usd, null);
    await ops.setExchangeRate('9.5');
    assert.equal(rpc('staff_set_exchange_rate').p_rate, 9.5);
    await assert.rejects(ops.upsertShipment(), /shipment_requires_one_parent/);
    await assert.rejects(
      ops.upsertShipment({ quoteId: 'Q', orderId: 'O' }),
      /shipment_requires_one_parent/,
    );
    await ops.upsertShipment({ orderId: 'O', carrierId: 'C', trackingNumber: 'TRACK' });
    assert.equal(rpc('staff_upsert_shipment').p_tracking_number, 'TRACK');
    await ops.upsertShipment({ quoteId: 'Q' });
    assert.equal(calls.at(-1).body.p_order_id, null);
  });
  test('proof URLs are HTTPS-only, deduplicated and capped, and catalog images require a local path', async () => {
    provider = success;
    await assert.rejects(
      ops.publishDesignProof({ proofUrls: ['http://insecure.invalid'] }),
      /proof_url_required/,
    );
    const urls = Array.from({ length: 10 }, (_, i) => 'https://fixture.invalid/' + i);
    await ops.publishDesignProof({ designId: 'design', proofUrls: ['', null, urls[0], ...urls] });
    assert.deepEqual(rpc('staff_publish_design_proof').p_proof_data.urls, urls.slice(0, 8));
    for (const imageUrl of ['https://fixture.invalid/file.jpg', '/images/../a.jpg', 'other'])
      await assert.rejects(ops.updateCatalogProduct({ imageUrl }), /product_image_must_be_local/);
    await ops.updateCatalogProduct({
      productId: '  item ',
      imageUrl: '/media/local.jpg',
      nameEn: ' Shirt ',
      nameAr: ' قميص ',
      descriptionEn: ' A ',
      descriptionAr: ' B ',
      brand: ' brand ',
      category: ' shirt ',
      subcategory: ' youth ',
      productType: ' jersey ',
      featured: true,
      newArrival: false,
      bestSeller: false,
      comingSoon: true,
      quoteOnly: false,
    });
    const item = rpc('staff_update_catalog_product');
    assert.equal(item.p_product_id, 'item');
    assert.equal(item.p_name_ar, 'قميص');
    assert.equal(item.p_new_arrival, false);
    await ops.updateCatalogProduct({ productId: 'item' });
    assert.equal(calls.at(-1).body.p_name_en, null);
    await ops.updateCatalogVariant({
      variantId: 'v1',
      unitPrice: '12.50',
      wholesalePrice: '11',
      inventoryQuantity: '8',
      active: true,
      readyToShip: false,
    });
    assert.equal(rpc('staff_update_catalog_variant').p_inventory_quantity, 8);
    await ops.updateCatalogVariant({
      variantId: 'v1',
      unitPrice: '',
      wholesalePrice: '',
      inventoryQuantity: '',
    });
    assert.equal(calls.at(-1).body.p_unit_price, null);
  });
  test('draft creation, variant and archiving refer to one product and preserve catalog defaults', async () => {
    provider = success;
    await ops.createCatalogProductDraft({
      productId: 'product',
      slug: 'shoe',
      sku: 's1',
      nameAr: 'حذاء',
    });
    assert.equal(rpc('staff_create_catalog_product_draft').p_currency, 'USD');
    await ops.addCatalogVariantDraft({ productId: 'product', sku: 's2' });
    assert.equal(rpc('staff_add_catalog_variant_draft').p_size, 'OS');
    await ops.archiveCatalogProduct('product');
    assert.equal(rpc('staff_archive_catalog_product').p_product_id, 'product');
  });
  test('operational entity access enforces allowlist, limits deletion by ID and strips blank IDs on create', async () => {
    await assert.rejects(ops.upsertOperationalEntity('orders', {}), /invalid_operational_entity/);
    await assert.rejects(ops.deleteOperationalEntity('orders', 'o'), /invalid_operational_entity/);
    await assert.rejects(ops.deleteOperationalEntity('invoices', ''), /invalid_operational_entity/);
    provider = ({ body, method }) =>
      method === 'DELETE' ? status(204) : json({ ...body, id: 'w1' });
    const row = await ops.upsertOperationalEntity('warehouses', { id: '', name: 'Main' });
    assert.equal(row.id, 'w1');
    assert.deepEqual(calls[0].body, { name: 'Main' });
    await ops.upsertOperationalEntity('warehouses', row);
    assert.equal(calls[1].body.id, 'w1');
    assert.equal(await ops.deleteOperationalEntity('warehouses', 'w1'), true);
    assert.equal(calls[2].query.id, 'eq.w1');
  });
  test('inventory export round-trips commas and quotes, limits batch size and rejects broken CSV headers', () => {
    const csv = ops.createInventoryCsv([
      {
        warehouse: { code: 'WH,1' },
        variant: { sku: 'A"01' },
        on_hand: 2,
        reserved: 0,
        reorder_point: 1,
      },
      { warehouse: { code: 'WH2' }, variant_id: 'A2', on_hand: 0 },
    ]);
    const rows = ops.parseInventoryCsv('\uFEFF' + csv);
    assert.deepEqual(rows[0], {
      warehouse_code: 'WH,1',
      sku: 'A"01',
      on_hand: '2',
      reorder_point: '1',
      row_number: 2,
    });
    assert.equal(rows[1].reorder_point, '0');
    assert.equal(rows[1].sku, 'A2');
    assert.throws(() => ops.parseInventoryCsv(''), /invalid_inventory_csv_size/);
    assert.throws(
      () => ops.parseInventoryCsv('warehouse_code,sku,on_hand\n' + 'w,s,1\n'.repeat(1001)),
      /invalid_inventory_csv_size/,
    );
    assert.throws(
      () => ops.parseInventoryCsv('sku,warehouse_code\nx,y'),
      /missing_inventory_header:on_hand/,
    );
    assert.throws(
      () => ops.parseInventoryCsv('sku,warehouse_code,on_hand\nx,"y,1'),
      /invalid_inventory_csv_quotes/,
    );
  });
  test('inventory batch dry run, commit and reversal share the same batch identifier, with distinct movement keys', async () => {
    provider = success;
    const input = {
      sourceName: 'fixture.csv',
      rows: ops.parseInventoryCsv('Warehouse Code,sku,On Hand\nw1,item,1'),
    };
    await ops.previewInventoryImport(input);
    const preview = rpc('staff_apply_inventory_batch');
    assert.equal(preview.p_dry_run, true);
    await ops.applyInventoryImport({ ...input, batchId: preview.p_batch_id });
    assert.deepEqual(calls.at(-1).body, { ...preview, p_dry_run: false });
    await ops.rollbackInventoryImport(preview.p_batch_id);
    assert.equal(rpc('staff_rollback_inventory_batch').p_batch_id, preview.p_batch_id);
    const movement = { warehouseId: 'w1', variantId: 'item', movementType: 'adjustment' };
    for (const quantityDelta of [0, 1.1, 'invalid'])
      await assert.rejects(
        ops.recordStockMovement({ ...movement, quantityDelta }),
        /invalid_stock_movement/,
      );
    for (const quantityDelta of [-2, 3])
      await ops.recordStockMovement({ ...movement, quantityDelta });
    assert.notEqual(calls.at(-1).body.p_idempotency_key, calls.at(-2).body.p_idempotency_key);
  });
  test('configuration writes validate content keys, media sort order, event and notification IDs', async () => {
    provider = success;
    await assert.rejects(
      ops.updateSiteContent({ contentKey: 'invalid key', contentValue: {} }),
      /invalid_site_content/,
    );
    await ops.updateSiteContent({
      contentKey: ' Hero:EN ',
      contentValue: { title: 'Fixture' },
      publicRead: false,
    });
    assert.equal(rpc('staff_update_site_content').p_content_key, 'hero:en');
    await assert.rejects(ops.updateMediaAsset({ assetId: '' }), /invalid_media_asset/);
    await assert.rejects(
      ops.updateMediaAsset({ assetId: 'a', sortOrder: 0.2 }),
      /invalid_media_sort_order/,
    );
    await ops.updateMediaAsset({ assetId: 'a', sortOrder: '2', retryScan: true });
    assert.equal(rpc('staff_update_media_asset').p_retry_scan, true);
    await assert.rejects(ops.retryCommerceNotification('0'), /invalid_notification/);
    await ops.retryCommerceNotification('12');
    assert.equal(rpc('staff_retry_commerce_notification').p_notification_id, 12);
    await assert.rejects(ops.resolveSecurityEvent(''), /invalid_security_event/);
    await ops.resolveSecurityEvent('event', false);
    assert.deepEqual(rpc('staff_resolve_security_event'), {
      p_event_id: 'event',
      p_resolved: false,
    });
  });

  test('organization creation uses bounded fields and returns no entity on provider failure or missing owner', async () => {
    const input = { userId: staff.id, name: '  Example team ', countryCode: 'ly' };
    assert.equal(await b.ensureOrganization({ ...input, userId: 'guest' }), null);
    assert.equal(await b.ensureOrganization({ ...input, name: ' ' }), null);
    provider = () => json({ id: otherId });
    assert.equal((await b.ensureOrganization(input)).id, otherId);
    assert.deepEqual(rpc('create_or_get_my_organization'), {
      p_name: 'Example team',
      p_organization_type: 'club',
      p_country_code: 'LY',
    });
    provider = () => json({ message: 'denied' }, 403);
    assert.equal(await b.ensureOrganization(input), null);
  });
  test('organization membership deduplicates IDs and list filters contain only customer and permitted organizations', async () => {
    provider = ({ table }) =>
      table === 'organization_members'
        ? json([
            { organization_id: 'org1' },
            { organization_id: 'org1' },
            { organization_id: 'org2' },
            {},
          ])
        : json([{ id: table }]);
    for (const [method, table] of [
      ['listSavedDesigns', 'custom_designs'],
      ['listRosters', 'team_rosters'],
      ['listQuoteRequests', 'quote_requests'],
    ]) {
      assert.deepEqual(await b[method](staff.id), [{ id: table }]);
      const { query } = calls.find((c) => c.table === table);
      assert.equal(
        query.or,
        '(user_id.eq.' + staff.id + ',organization_id.eq.org1,organization_id.eq.org2)',
      );
      assert.equal(query.limit, '100');
      assert.equal(query.order, 'updated_at.desc');
    }
    provider = ({ table }) =>
      table === 'organization_members' ? json({ message: 'unavailable' }, 403) : json([]);
    assert.deepEqual(await b.listQuoteRequests(staff.id), []);
    assert.equal(calls.at(-1).query.user_id, 'eq.' + staff.id);
    assert.equal(calls.at(-1).query.or, undefined);
  });
  test('workspace scopes invoices and company views to memberships, preserving independent data when one query fails', async () => {
    provider = ({ table }) => {
      if (table === 'organization_members') return json([{ organization_id: 'org' }]);
      if (table === 'organization_contracts') return json({ message: 'denied' }, 403);
      return json([{ id: table }]);
    };
    const result = await b.loadEnterpriseWorkspace(staff.id);
    assert.deepEqual(result.organizations, ['org']);
    assert.deepEqual(result.contracts, []);
    assert.deepEqual(result.invoices, [{ id: 'invoices' }]);
    assert.deepEqual(result.shipments, [{ id: 'shipments' }]);
    assert.equal(calls.find((c) => c.table === 'invoices').query.organization_id, 'in.(org)');
    const shipping = calls.find((c) => c.table === 'shipments');
    assert.equal(shipping.query.or, '(order_id.in.(orders),quote_id.in.("quote_requests"))');
    assert.equal(shipping.query.limit, '200');
  });
  test('workspace skips scoped lookups without membership and hides rejected provider results', async () => {
    provider = ({ table }) =>
      table === 'organization_members' ? json([]) : json({ message: 'rejected' }, 403);
    const empty = await b.loadEnterpriseWorkspace(staff.id);
    for (const val of Object.values(empty)) assert.deepEqual(val, []);
    assert.equal(
      calls.some((c) => c.table === 'shipments' || c.table === 'invoices'),
      false,
    );
    provider = ({ table }) =>
      table === 'organization_members'
        ? json([{ organization_id: 'org' }])
        : json({ message: 'rejected' }, 403);
    const denied = await b.loadEnterpriseWorkspace(staff.id);
    assert.deepEqual(denied.lockers, []);
    assert.deepEqual(denied.messages, []);
    assert.deepEqual(denied.reorders, []);
    assert.deepEqual(denied.paymentProofs, []);
  });
  test('roster saves normalize player values, discard blank rows and count duplicate numbers', async () => {
    provider = ({ body }) => json(body);
    const saved = await b.saveRoster({
      userId: staff.id,
      organizationId: 'org',
      rows: [
        {},
        { name: '  Ali ', number: '07', size: 'm' },
        { name: 'B', number: '07', size: 's' },
        { name: 'C', number: '12' },
      ],
    });
    assert.equal(saved.player_count, 3);
    assert.equal(saved.validation_errors, 2);
    assert.equal(saved.players[0].jerseyName, 'ALI');
    assert.equal(saved.players[0].jerseySize, 'M');
    assert.deepEqual(saved.players[1].errors, ['duplicateNumber']);
    assert.equal(saved.organization_id, 'org');
    assert.equal(calls[0].query.on_conflict, 'id');
    const second = await b.saveRoster({ userId: staff.id, name: 'New name', rosterId: saved.id });
    assert.equal(second.id, saved.id);
    assert.equal(second.player_count, 0);
  });
  test('design saves increment versions, separate private preview fields, and duplicate into independent drafts', async () => {
    provider = ({ body }) => json(body);
    const design = {
      id: 'old',
      teamName: 'Team',
      productType: 'jersey',
      version: 3,
      logoPreview: 'data:image/png;base64,AAAA',
      primary: '#cccccc',
    };
    const saved = await b.saveCustomDesign({ userId: staff.id, design, organizationId: 'org' });
    assert.equal(saved.id, 'old');
    assert.equal(saved.version, 4);
    assert.equal(saved.design_data.logoPreview, null);
    assert.equal(saved.design_data.id, undefined);
    assert.equal(saved.preview_data.primary, '#cccccc');
    const copy = await b.duplicateCustomDesign({ userId: staff.id, design });
    assert.notEqual(copy.id, design.id);
    assert.equal(copy.version, 1);
    assert.equal(copy.name, 'Team Copy');
    const revisions = [{ version: 3 }, { version: 2 }];
    provider = () => json(revisions);
    assert.deepEqual(await b.listDesignVersions('old'), revisions);
    assert.equal(calls.at(-1).query.design_id, 'eq.old');
    assert.equal(calls.at(-1).query.order, 'version.desc');
  });
  test('native account fallback reaches the customer-design handler and rejects unsigned edits', async () => {
    configure(false);
    await assert.rejects(b.listSavedDesigns(staff.id), /authentication_required/);
    await assert.rejects(
      b.saveCustomDesign({ userId: staff.id, design: { productType: 'jersey' } }),
      /authentication_required/,
    );
    assert.deepEqual(
      api.map((c) => [c.path, c.code]),
      [
        ['/api/customer-designs', 401],
        ['/api/customer-designs', 401],
      ],
    );
  });
  test('new quotes stay unpriced pending review and production updates are narrowed to reachable quote IDs', async () => {
    provider = ({ body }) => json(body);
    const quoteRecord = await b.createQuoteRequest({
      userId: staff.id,
      payload: { quantity: 14 },
      organizationId: 'org',
    });
    assert.equal(quoteRecord.status, 'under_review');
    assert.equal(quoteRecord.total, null);
    assert.equal(quoteRecord.currency, 'USD');
    assert.equal(quoteRecord.deposit_percent, 50);
    assert.equal(quoteRecord.request_data.quantity, 14);
    assert.match(quoteRecord.quote_number, /^QT-\d{8}-\d{6}$/);
    provider = () => json([]);
    assert.deepEqual(await b.listProductionUpdates(staff.id), []);
    assert.equal(
      calls.some((r) => r.table === 'production_updates'),
      false,
    );
    provider = ({ table }) =>
      json(
        table === 'quote_requests'
          ? [{ id: 'one' }, { id: 'two' }, {}]
          : table === 'production_updates'
            ? [{ quote_id: 'one' }]
            : [],
      );
    assert.deepEqual(await b.listProductionUpdates(staff.id), [{ quote_id: 'one' }]);
    assert.equal(calls.at(-1).query.quote_id, 'in.(one,two)');
  });
  test('project communication normalizes notes and attachments only after message validation', async () => {
    await assert.rejects(b.createProjectMessage({ body: '  ' }), /invalid_message/);
    await assert.rejects(b.createProjectMessage({ body: 'x'.repeat(5001) }), /invalid_message/);
    assert.equal(calls.length, 0);
    provider = success;
    await b.createProjectMessage({
      organizationId: 'org',
      quoteId: 'quote',
      body: '  Local fixture  ',
      attachmentIds: Array.from({ length: 10 }, (_, i) => i),
    });
    const message = rpc('customer_create_project_message');
    assert.equal(message.p_attachment_ids.length, 8);
    assert.equal(message.p_body, 'Local fixture');
    assert.equal(message.p_order_id, null);
    await b.createReorderRequest({
      organizationId: 'org',
      sourceOrderId: 'o',
      note: 'z'.repeat(4000),
      playerDetails: null,
      items: null,
    });
    const reorder = rpc('customer_create_reorder_request').p_payload;
    assert.equal(reorder.request_type, 'full_reorder');
    assert.equal(reorder.source_order_id, 'o');
    assert.equal(reorder.customer_note.length, 3000);
    assert.deepEqual(reorder.items, []);
    assert.deepEqual(reorder.player_details, {});
  });
  test('customer decisions use the correct design and quote identifiers', async () => {
    provider = success;
    await b.respondToDesign({ designId: 'd', decision: 'approved', note: 'a'.repeat(1050) });
    await b.respondToQuote({ quoteId: 'q', decision: 'changes_requested' });
    const design = rpc('customer_respond_to_design');
    assert.equal(design.p_design_id, 'd');
    assert.equal(design.p_note.length, 1000);
    assert.deepEqual(rpc('customer_respond_to_quote'), {
      p_quote_id: 'q',
      p_decision: 'changes_requested',
      p_note: '',
    });
  });
  test('team locker input rejects malformed and inactive stores and only queries active products for its owner', async () => {
    await assert.rejects(b.getTeamLocker(' '), /invalid_team_locker/);
    await assert.rejects(b.getTeamLocker('wrong slug'), /invalid_team_locker/);
    provider = () => json([{ status: 'draft' }]);
    await assert.rejects(b.getTeamLocker('my-club'), /team_locker_unavailable/);
    provider = ({ table }) =>
      json(table === 'team_locker_stores' ? [{ id: 'club1', status: 'active' }] : [{ id: 'sku1' }]);
    const result = await b.getTeamLocker(' My-Club ');
    assert.equal(result.store.id, 'club1');
    assert.equal(result.products[0].id, 'sku1');
    assert.equal(calls.at(-2).query.slug, 'eq.my-club');
    assert.equal(calls.at(-1).query.locker_store_id, 'eq.club1');
    assert.equal(calls.at(-1).query.status, 'eq.active');
  });
  test('production mode does not silently persist organization actions when the backend is absent', async () => {
    configure(false);
    const uid = staff.id;
    for (const name of ['listRosters', 'listQuoteRequests', 'loadEnterpriseWorkspace']) {
      await assert.rejects(b[name](uid), { code: 'CLOUD_REQUIRED' });
      await assert.rejects(b[name]('guest'), { code: 'AUTH_REQUIRED' });
    }
    for (const name of [
      'saveRoster',
      'createQuoteRequest',
      'respondToDesign',
      'respondToQuote',
      'createProjectMessage',
      'createReorderRequest',
      'getTeamLocker',
    ])
      await assert.rejects(b[name]({ userId: uid }), /cloud_not_configured/);
    await assert.rejects(
      b.saveCustomDesign({ userId: 'guest', design: {} }),
      /cloud_not_configured/,
    );
    assert.equal(await b.ensureOrganization({ userId: uid, name: 'Team' }), null);
    assert.deepEqual(await b.listProductionUpdates(uid), []);
    assert.deepEqual(await b.listDesignVersions('design'), []);
    assert.throws(() => b.saveLocalProductionUpdate(uid, {}), /cloud_required/);
    b.clearB2bLocalState(uid);
    assert.equal(calls.length, 0);
  });
  test('B2B writes and private reads propagate denied requests to the caller without claiming success', async () => {
    provider = () => json({ message: 'access denied' }, 403);
    for (const name of [
      'listSavedDesigns',
      'listRosters',
      'listQuoteRequests',
      'listProductionUpdates',
      'listDesignVersions',
      'getTeamLocker',
    ])
      await assert.rejects(b[name](staff.id), { message: 'access denied' });
    for (const [name, opts] of [
      ['saveCustomDesign', { design: {} }],
      ['saveRoster', {}],
      ['createQuoteRequest', { payload: {} }],
      ['respondToDesign', {}],
      ['respondToQuote', {}],
      ['createProjectMessage', { body: 'sample' }],
      ['createReorderRequest', {}],
    ])
      await assert.rejects(b[name]({ userId: staff.id, ...opts }), { message: 'access denied' });
    assert.equal(alerts.length, 0);
  });
});
