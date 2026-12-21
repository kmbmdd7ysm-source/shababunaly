import { createHash, createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import sign from '../api/contract-sign.ts';
import envelope from '../api/signature-envelope.ts';
import webhook from '../api/signature-webhook.ts';
import {
  downloadEvidence,
  verifiedIdentity,
  verifyAndStoreSignatureEvidence,
} from '../api/signatures/evidence.ts';
import { createSignatureEnvelope } from '../api/signatures/provider.ts';
import { invoke, isolate, isolatedDb, requestId } from './isolated-api.mjs';

const signer = { id: 'sample-member', email: 'member@example.invalid' };
const signingBody = {
  contractId: requestId,
  signerName: 'Unit Member',
  signatureValue: 'Sample signature',
};
const headers = { authorization: 'Bearer sample' };
const contractRpc = '/rest/v1/rpc/customer_sign_contract';
const provider = {
  ...isolatedDb,
  SIGNATURE_PROVIDER: 'isolated-provider',
  SIGNATURE_API_URL: 'https://provider.invalid/envelopes',
  SIGNATURE_API_KEY: 'sample',
  SIGNATURE_WEBHOOK_SECRET: 'sample-webhook',
  SIGNATURE_PROVIDER_SCHEMA_VERSION: 'v1',
  SIGNATURE_PROVIDER_DOCS_URL: 'https://provider.invalid/docs',
  SIGNATURE_PROVIDER_SANDBOX_URL: 'https://provider.invalid/sandbox',
  SIGNATURE_EVIDENCE_ALLOWED_HOSTS: 'artifacts.invalid',
};
const pdf = Buffer.from('%PDF-1.4\nsample\n%%EOF');
const receipt = Buffer.from('{"provider":"isolated-provider"}');
const digest = (value) => createHash('sha256').update(value).digest('hex');
const signedDocumentUrl = 'https://artifacts.invalid/signed';
const auditCertificateUrl = 'https://artifacts.invalid/receipt';
const evidence = {
  signedDocumentUrl,
  signedDocumentSha256: digest(pdf),
  auditCertificateUrl,
  auditCertificateSha256: digest(receipt),
};
const kind = { maxBytes: 64, kind: 'signed_document' };
const proof = {
  envelopeId: 'envelope-1',
  eventId: 'event-1',
  identityVerification: { status: 'passed' },
  ...evidence,
};
function getEvidence({ path, host }) {
  if (host === 'artifacts.invalid' && path === '/signed') return new Response(pdf);
  if (host === 'artifacts.invalid' && path === '/receipt') return new Response(receipt);
}

test('contract signing enforces method, request limits, origin and authenticated signer details', async (t) => {
  const calls = isolate(t, isolatedDb, ({ path }) =>
    path === '/auth/v1/user' ? Response.json(signer) : undefined,
  );
  const wrong = await invoke(sign, { method: 'GET' });
  assert.equal(wrong.code, 405);
  assert.equal(wrong.headers.allow, 'POST');
  assert.equal((await invoke(sign, { headers: { 'content-length': '24001' } })).code, 413);
  assert.equal(
    (await invoke(sign, { headers: { origin: 'not-an-origin', host: 'app.invalid' } })).code,
    403,
  );
  assert.equal(calls.length, 0);
  assert.equal((await invoke(sign, { body: signingBody })).code, 401);
  for (const body of [
    null,
    { ...signingBody, signerName: 'x' },
    { ...signingBody, signerEmail: 'invalid' },
    { ...signingBody, signatureValue: '' },
  ]) {
    const invalid = await invoke(sign, { body, headers });
    assert.equal(invalid.code, 400);
    assert.deepEqual(invalid.data, { ok: false, error: 'invalid_signature_details' });
  }
  assert.ok(!calls.some((c) => c.path === contractRpc));
});

test('the customer contract RPC uses the authenticated email and excludes raw signature and request metadata', async (t) => {
  const result = { id: requestId, status: 'signed' };
  const calls = isolate(t, isolatedDb, ({ path }) => {
    if (path === '/auth/v1/user') return Response.json(signer);
    if (path === contractRpc) return Response.json(result);
  });
  const response = await invoke(sign, {
    headers: { ...headers, 'user-agent': 'Unit/Agent', 'x-forwarded-for': '192.0.2.1' },
    body: signingBody,
  });
  assert.equal(response.code, 200);
  assert.deepEqual(response.data, { ok: true, contract: result });
  const rpc = calls.find((c) => c.path === contractRpc);
  assert.equal(rpc.init.headers.Authorization, headers.authorization);
  assert.equal(rpc.init.redirect, 'error');
  assert.doesNotMatch(rpc.init.body, /Sample signature|192\.0\.2\.1|Unit\/Agent/);
  const sent = JSON.parse(rpc.init.body);
  assert.equal(sent.p_signer_email, signer.email);
  assert.equal(sent.p_contract_id, requestId);
  assert.equal(sent.p_consent_text_version, '1.0');
  assert.equal(sent.p_signature_type, 'typed');
  assert.equal(sent.p_ip_hash, digest('192.0.2.1'));
  assert.equal(sent.p_user_agent_hash, digest('Unit/Agent'));
});

test('contract signing separates expired contracts, permission errors and transport failures', async (t) => {
  const replies = [
    () => new Response('contract_expired', { status: 400 }),
    () => new Response('internal access diagnostics', { status: 403 }),
    () => Promise.reject(new TypeError('offline')),
    () => Promise.reject(null),
  ];
  isolate(t, isolatedDb, ({ path }) => {
    if (path === '/auth/v1/user') return Response.json(signer);
    if (path === contractRpc) return replies.shift()();
  });
  for (const expected of [400, 403, 503, 503]) {
    const response = await invoke(sign, { headers, body: signingBody });
    assert.equal(response.code, expected);
    assert.deepEqual(response.data, {
      ok: false,
      error: expected === 400 ? 'contract_expired' : 'contract_sign_unavailable',
    });
  }
});

test('the customer envelope handler handles empty provider exceptions without leaking context', async (t) => {
  const failures = [null, { status: 0, message: 'internal provider context' }];
  isolate(t, provider, ({ path }) => {
    if (path === '/auth/v1/user') return Response.json(signer);
    if (path === '/rest/v1/organization_contracts') return Promise.reject(failures.shift());
  });
  for (let i = 0; i < 2; i++) {
    const response = await invoke(envelope, { body: signingBody, headers });
    assert.equal(response.code, 503);
    assert.deepEqual(response.data, { ok: false, error: 'signature_provider_unavailable' });
  }
});

test('a missing provider idempotency key is never sent as the string undefined', async (t) => {
  const calls = isolate(t, provider, ({ host }) =>
    host === 'provider.invalid'
      ? Response.json({ envelope_id: 'unit', signing_url: 'https://provider.invalid/sign' })
      : undefined,
  );
  const result = await createSignatureEnvelope({ reference: 'unit' });
  assert.equal(result.envelopeId, 'unit');
  assert.equal(calls[0].init.headers['Idempotency-Key'], '');
  assert.equal(calls[0].init.headers['X-SHABABUNA-Signature-Schema'], 'v1');
});

test('evidence needs both verified identity and an explicitly allowed provider host', async (t) => {
  const calls = isolate(t);
  assert.equal(verifiedIdentity(null), false);
  await assert.rejects(verifyAndStoreSignatureEvidence({ ...proof, identityVerification: null }), {
    status: 422,
    message: 'signature_identity_not_verified',
  });
  await assert.rejects(downloadEvidence(signedDocumentUrl, digest(pdf), kind), {
    status: 503,
    message: 'signature_evidence_hosts_not_configured',
  });
  process.env.SIGNATURE_EVIDENCE_ALLOWED_HOSTS = 'other.invalid';
  await assert.rejects(downloadEvidence(signedDocumentUrl, digest(pdf), kind), {
    status: 422,
    message: 'unapproved_signed_document_host',
  });
  assert.equal(calls.length, 0);
});

test('provider failures, empty evidence, excessive sizes, type mismatch and absent digests are rejected', async (t) => {
  const cases = [
    [new Response('not found', { status: 404 }), 502, 'signed_document_download_failed:404'],
    [new Response(pdf, { headers: { 'content-length': '65' } }), 413, 'signed_document_too_large'],
    [new Response(null), 413, 'signed_document_too_large'],
    [new Response(Buffer.alloc(65)), 413, 'signed_document_too_large'],
    [new Response(receipt), 422, 'signed_document_not_pdf'],
    [new Response(pdf), 422, 'signed_document_hash_mismatch', ''],
  ];
  let response;
  const calls = isolate(t, provider, () => response);
  for (const [reply, status, message, hash = digest(pdf)] of cases) {
    response = reply;
    await assert.rejects(downloadEvidence(signedDocumentUrl, hash, kind), { status, message });
  }
  assert.ok(calls.every((c) => c.init.redirect === 'error' && c.init.cache === 'no-store'));
  assert.equal(calls.length, cases.length);
});

test('a timed-out evidence download is cancelled with a gateway timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = isolate(
    t,
    provider,
    ({ init }) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener(
          'abort',
          () => reject(new DOMException('cancelled', 'AbortError')),
          { once: true },
        );
      }),
  );
  const pending = assert.rejects(downloadEvidence(signedDocumentUrl, digest(pdf), kind), {
    status: 504,
    message: 'signed_document_download_timeout',
  });
  t.mock.timers.tick(15000);
  await pending;
  assert.equal(calls[0].init.signal.aborted, true);
});

test('incomplete signed events never write either evidence object', async (t) => {
  const calls = isolate(t, provider, getEvidence);
  for (const key of Object.keys(evidence)) {
    const event = { ...proof, [key]: null };
    await assert.rejects(
      verifyAndStoreSignatureEvidence(event),
      key.endsWith('Url') ? { code: 'ERR_INVALID_URL' } : { status: 422 },
    );
  }
  assert.ok(calls.every((c) => c.method === 'GET' && c.host === 'artifacts.invalid'));
});

test('a signed callback stores validated files privately before notifying the contract service', async (t) => {
  const prefix = '/storage/v1/object/contract-signature-evidence/envelope-1/event-1/';
  const rpc = '/rest/v1/rpc/apply_verified_external_signature_event';
  const calls = isolate(t, provider, (call) => {
    if (call.path.startsWith(prefix)) return Response.json({ ok: true });
    if (call.path === rpc) return Response.json({ provider_status: 'signed' });
    return getEvidence(call);
  });
  const raw = Buffer.from(
    JSON.stringify({
      event: {
        event_id: proof.eventId,
        envelope_id: proof.envelopeId,
        event_type: 'completed',
        identity_verification: proof.identityVerification,
        documents: evidence,
      },
    }),
  );
  const signature = createHmac('sha256', provider.SIGNATURE_WEBHOOK_SECRET)
    .update(raw)
    .digest('hex');
  const result = await invoke(
    (req, res) =>
      webhook(
        {
          ...req,
          async *[Symbol.asyncIterator]() {
            yield raw.subarray(0, 15);
            yield raw.subarray(15);
          },
        },
        res,
      ),
    { headers: { 'x-signature': ['sha256=' + signature] } },
  );
  assert.equal(result.code, 200);
  assert.deepEqual(result.data, { ok: true, status: 'signed' });
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/signed', '/receipt', prefix + 'signed-document.pdf', prefix + 'audit-certificate', rpc],
  );
  assert.equal(calls[2].init.headers['Content-Type'], 'application/pdf');
  assert.equal(calls[3].init.headers['Content-Type'], 'application/octet-stream');
  assert.deepEqual(Buffer.from(calls[2].init.body), pdf);
  assert.deepEqual(Buffer.from(calls[3].init.body), receipt);
  const stored = JSON.parse(calls[4].init.body);
  assert.equal(stored.p_signed_document_sha256, evidence.signedDocumentSha256);
  assert.equal(stored.p_audit_certificate_sha256, evidence.auditCertificateSha256);
  assert.equal(stored.p_provider_event_id, proof.eventId);
  assert.doesNotMatch(calls[4].init.body, /artifacts\.invalid/);
});
test('structured signing errors expose only exact public codes and no trailing diagnostics', async (t) => {
  let message;
  isolate(t, provider, ({ path }) => {
    if (path === '/auth/v1/user') return Response.json(signer);
    if (path === contractRpc || path === '/rest/v1/organization_contracts') {
      return Response.json(
        { message, details: 'private contract context', hint: 'member@example.invalid' },
        { status: 422 },
      );
    }
  });
  for (const handler of [sign, envelope]) {
    for (message of [
      'contract_not_found',
      'contract_expired',
      'contract_not_signable',
      'invalid_signature_type',
      'invalid_signature_hash',
      'signer_details_required',
    ]) {
      const response = await invoke(handler, { headers, body: signingBody });
      assert.equal(response.code, 400);
      assert.deepEqual(response.data, { ok: false, error: message });
    }
    message = 'unexpected_invalid_signature_detail';
    const unknown = await invoke(handler, { headers, body: signingBody });
    assert.equal(unknown.code, 422);
    assert.equal(
      unknown.data.error,
      handler === sign ? 'contract_sign_unavailable' : 'signature_provider_unavailable',
    );
  }
});
