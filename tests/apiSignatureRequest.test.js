import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import signature from '../api/signature-envelope.ts';
import {
  useProviderFixtures,
  execute,
  admin,
  customer,
  req,
  query,
  row,
  post,
  sha,
  user,
  rest,
  gateway,
  site,
  guest,
  email,
  secret,
  hookSecret,
  json,
  invalidOrigin,
} from './api-fixtures/provider.mjs';

describe('Contract signature requests', () => {
  useProviderFixtures();

  const payload = { contractId: guest, signerName: 'Synthetic Signer', signerEmail: email };
  const identity = () => row(user, { id: 'synthetic-owner', email });
  const contract = {
    id: guest,
    contract_number: 'LOCAL-2026',
    title: 'Agreement',
    status: 'sent',
    terms_version: '3.1',
    terms: { subject: 'synthetic' },
    document_asset_id: 'doc1',
  };
  const lookup = (data = [contract], status) =>
    row(query(rest + 'organization_contracts'), data, status);
  const provider = {
    envelopeId: 'env-1',
    signingUrl: gateway + '/start',
    documentSha256: sha('synthetic-document'),
  };
  const create = (data = provider, status) => post(gateway + '/envelopes', data, status);
  const save = (data = { id: 'saved' }, status) =>
    post(rest + 'rpc/customer_prepare_external_signature', data, status);
  function configure() {
    Object.assign(process.env, {
      SIGNATURE_PROVIDER: 'fixture-signatures',
      SIGNATURE_API_URL: gateway + '/envelopes',
      SIGNATURE_API_KEY: 'mock-api-key',
      SIGNATURE_WEBHOOK_SECRET: hookSecret,
      SIGNATURE_PROVIDER_SCHEMA_VERSION: '1',
      SIGNATURE_PROVIDER_DOCS_URL: gateway + '/docs',
      SIGNATURE_PROVIDER_SANDBOX_URL: gateway + '/sandbox',
    });
  }
  const apply = (body, status, reason, queue = [], headers = customer) =>
    execute(signature, req(body, headers), status, reason, queue);
  test('signature request validates caller, origin, ID, signer and contract access before dispatch', async () => {
    await execute(signature, { method: 'GET' }, 405, 'method_not_allowed');
    await apply(payload, 403, 'origin_not_allowed', [], invalidOrigin);
    await apply(payload, 413, 'request_too_large', [], { 'content-length': '24001' });
    await apply(payload, 401, 'authentication_required', [], {});
    await apply(payload, 401, 'authentication_required', [admin('customer', 401)]);
    await apply(undefined, 400, 'invalid_signature_details', [identity()]);
    for (const patch of [
      { contractId: 'invalid' },
      { signerName: 'X' },
      { signerEmail: 'invalid' },
    ])
      await apply({ ...payload, ...patch }, 400, 'invalid_signature_details', [identity()]);
    for (const data of [[], {}])
      await apply(payload, 404, 'contract_not_found', [identity(), lookup(data)]);
    for (const status of ['completed', 'cancelled', 'signed', 'expired'])
      await apply(payload, 409, 'contract_not_signable', [
        identity(),
        lookup([{ ...contract, status }]),
      ]);
  });
  test('signature setup requires HTTPS and configured provider. Transport and save failures withhold the signing link', async () => {
    const identityAndLookup = () => [identity(), lookup()];
    await apply(payload, 503, 'signature_provider_unavailable', identityAndLookup());
    configure();
    process.env.SITE_URL = 'http://unsafe.invalid';
    await apply(payload, 503, 'signature_provider_unavailable', identityAndLookup());
    process.env.SITE_URL = site;
    await apply(payload, 502, 'signature_provider_unavailable', [
      ...identityAndLookup(),
      create({ message: secret }, 500),
    ]);
    await apply(payload, 400, 'invalid_signature_provider_response', [
      ...identityAndLookup(),
      create({}),
    ]);
    await apply(payload, 400, 'contract_expired', [
      ...identityAndLookup(),
      create(),
      save('contract_expired', 409),
    ]);
    await apply(payload, 403, 'signature_provider_unavailable', [
      ...identityAndLookup(),
      create(),
      save('internal test detail', 403),
    ]);
    await apply(payload, 503, 'signature_provider_unavailable', [
      { ...identity(), error: 'transport' },
    ]);
  });
  test('contract lookup and persistence use authenticated user; provider idempotency is stable and terms-specific', async () => {
    configure();
    const keys = [];
    for (const patch of [
      {},
      { status: 'viewed' },
      { status: 'changes_requested', terms_version: '3.2' },
      { terms_version: null, terms: null, document_asset_id: null },
    ]) {
      const body = { ...payload, signerEmail: undefined };
      const {
        calls: [who, read, send, saveCall],
      } = await apply(
        body,
        200,
        { ok: true, signingUrl: provider.signingUrl, envelope: { id: 'saved' } },
        [identity(), lookup([{ ...contract, ...patch }]), create(), save()],
      );
      for (const call of [who, read, saveCall])
        assert.equal(call.init.headers.Authorization, customer.authorization);
      assert.equal(new URL(read.url).searchParams.get('id'), 'eq.' + guest);
      const sent = json(send),
        stored = json(saveCall);
      assert.equal(sent.signer.clientUserId, 'synthetic-owner');
      assert.equal(sent.signer.email, email);
      assert.equal(sent.requireIdentityVerification, true);
      assert.equal(sent.requireAuditCertificate, true);
      assert.equal(sent.webhookUrl, site + '/api/signature-webhook');
      assert.equal(stored.p_contract_id, guest);
      assert.equal(stored.p_document_sha256, provider.documentSha256);
      assert.equal(sent.idempotencyKey, send.init.headers['Idempotency-Key']);
      keys.push(sent.idempotencyKey);
    }
    assert.equal(keys[0], keys[1]);
    assert.notEqual(keys[1], keys[2]);
    assert.notEqual(keys[2], keys[3]);
  });
});
