import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import proof from '../api/payment-proof.ts';
import signature from '../api/signature-webhook.ts';
import {
  useProviderFixtures,
  execute,
  req,
  row,
  post,
  ref,
  rest,
  db,
  json,
  sha,
  service,
  invalidOrigin,
  admin,
  token,
  hmac,
  hookSecret,
  gateway,
} from './api-fixtures/provider.mjs';

describe('Payment proofs and signature evidence', () => {
  useProviderFixtures();

  const attachment = {
    name: 'transfer.webp',
    mime: 'image/webp',
    base64: 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA',
  };
  const asset = Buffer.from(attachment.base64, 'base64');
  const fields = {
    entityType: 'order',
    entityId: ref,
    amount: 130.25,
    currency: 'lyd',
    files: [attachment],
    reference: ' TEST-102 ',
    note: '  For the order  ',
  };
  const auth = { authorization: token('aal1') };
  const current = () => admin('customer');
  const media = rest + 'media_assets';
  const storage = db + '/storage/v1/object/media-quarantine/payment-proofs/fixture-staff/';
  const write = (status = 200) =>
    post((url) => url.startsWith(storage) && url.endsWith('.webp'), {}, status);
  const save = (status = 200) => post(media + '?select=*', (call) => [json(call)], status);
  const rpc = (response, status) =>
    post(rest + 'rpc/customer_register_payment_proof', response, status);
  const cleanup = (status = 200) =>
    row((url) => url.startsWith(media + '?id=eq.'), {}, status, 'DELETE');
  const send = (input, status, reason, queue = [], headers = auth) =>
    execute(proof, req(input, headers), status, reason, queue);
  test('legacy proof endpoint denies unsupported methods, external origins, missing identity and excessive requests before storage', async () => {
    await execute(proof, { method: 'GET' }, 405, 'method_not_allowed');
    await send(fields, 403, 'origin_not_allowed', [], invalidOrigin);
    await send(fields, 413, 'request_too_large', [], { 'content-length': '3100001' });
    await send(fields, 401, 'authentication_required', [], {});
    await send(fields, 401, 'authentication_required', [admin('customer', 401)]);
  });
  test('proof requires a valid entity, positive amount and exactly one eligible correctly declared file', async () => {
    await send(undefined, 400, 'invalid_payment_proof_details', [current()]);
    for (const patch of [
      { entityType: 'unknown' },
      { entityId: '' },
      { amount: 'invalid' },
      { amount: -3 },
      { amount: 0 },
    ])
      await send({ ...fields, ...patch }, 400, 'invalid_payment_proof_details', [current()]);
    for (const files of [
      [],
      [attachment, attachment],
      [{ name: 'sizes.csv', base64: Buffer.from('a,b').toString('base64') }],
    ]) {
      await send({ ...fields, files }, 400, 'one_payment_proof_file_required', [current()]);
    }
    for (const [patch, msg] of [
      [{ name: 'bad.svg' }, 'unsupported_file_type'],
      [{ name: 'other.png' }, 'file_signature_mismatch'],
      [{ mime: 'image/jpeg' }, 'file_mime_mismatch'],
      [{ base64: '!' }, 'invalid_file_encoding'],
    ])
      await send({ ...fields, files: [{ ...attachment, ...patch }] }, 400, msg, [current()]);
  });
  test('verified user owns new private quarantined object and self-service registration uses user token with order-specific terms', async () => {
    for (const entityType of ['order', 'quote', 'invoice']) {
      const {
        body,
        calls: [identity, upload, insert, register],
      } = await send({ ...fields, entityType }, 201, undefined, [
        current(),
        write(),
        save(),
        rpc({ id: 'proof-record' }),
      ]);
      const item = json(insert);
      assert.match(item.id, /^[a-f0-9-]{36}$/);
      assert.equal(upload.url, storage + item.id + '.webp');
      assert.equal(upload.init.headers['x-upsert'], 'false');
      assert.equal(upload.init.headers.Authorization, 'Bearer ' + service);
      assert.deepEqual(upload.init.body, asset);
      assert.deepEqual(item, {
        id: item.id,
        entity_type: 'payment_proof',
        entity_id: ref,
        owner_user_id: 'fixture-staff',
        bucket: 'media-quarantine',
        storage_path: 'payment-proofs/fixture-staff/' + item.id + '.webp',
        original_name: attachment.name,
        mime_type: attachment.mime,
        byte_size: asset.length,
        sha256: sha(asset),
        scan_status: 'quarantined',
        visibility: 'private',
        metadata: { entityType },
      });
      assert.equal(identity.init.headers.Authorization, auth.authorization);
      assert.equal(register.init.headers.Authorization, auth.authorization);
      assert.deepEqual(json(register), {
        p_entity_type: entityType,
        p_entity_id: ref,
        p_media_asset_id: item.id,
        p_amount: 130.25,
        p_currency: 'LYD',
        p_payment_method: 'bank_transfer',
        p_reference: 'TEST-102',
        p_note: 'For the order',
      });
      assert.deepEqual(body, {
        ok: true,
        proof: { id: 'proof-record' },
        asset: { id: item.id, scanStatus: 'quarantined' },
      });
    }
  });
  const drop = (status = 200) =>
    row(db + '/storage/v1/object/media-quarantine', {}, status, 'DELETE');
  test('rejected uploads never trigger deletion. Failed metadata write compensates new object only, after the metadata delete succeeds', async () => {
    for (const status of [409, 500])
      await send(fields, 503, 'payment_proof_unavailable', [current(), write(status)]);
    for (const result of [
      {},
      [],
      (call) => [{ ...json(call), id: 'different' }],
      (call) => [{ ...json(call), storage_path: 'different' }],
      (call) => [{ ...json(call), owner_user_id: 'other' }],
      (call) => [{ ...json(call), scan_status: 'clean' }],
    ]) {
      const {
        calls: [, upload, insert, remove, object],
      } = await send(fields, 503, 'payment_proof_unavailable', [
        current(),
        write(),
        post(media + '?select=*', result),
        cleanup(),
        drop(),
      ]);
      assert.equal(remove.url, media + '?id=eq.' + json(insert).id);
      assert.deepEqual(json(object), { prefixes: [json(insert).storage_path] });
      for (const call of [upload, remove, object]) assert.equal(call.init.redirect, 'error');
    }
  });
  test('malformed proof registrations are never acknowledged and ambiguous metadata deletes preserve the original bytes', async () => {
    for (const result of [null, 'opaque', {}, { id: '' }, { id: 7 }]) {
      await send(fields, 503, 'payment_proof_unavailable', [
        current(),
        write(),
        save(),
        rpc(result),
        cleanup(),
        drop(),
      ]);
    }
    await send(fields, 403, 'payment_proof_unavailable', [
      current(),
      write(),
      save(),
      rpc('private ' + service, 403),
      cleanup(409),
      post(rest + 'security_events', {}),
    ]);
    await send(fields, 422, 'payment_proof_unavailable', [
      current(),
      write(),
      save(),
      rpc('invalid_payment', 422),
      cleanup(),
      drop(),
    ]);
  });
  const event = {
    eventId: 'evt1',
    envelopeId: 'env9',
    eventAt: '2026-12-21T00:00:00Z',
    status: 'delivered',
  };
  function configure() {
    Object.assign(process.env, {
      SIGNATURE_PROVIDER: 'fixture-signatures',
      SIGNATURE_API_URL: gateway + '/envelopes',
      SIGNATURE_API_KEY: 'fixture-key',
      SIGNATURE_WEBHOOK_SECRET: hookSecret,
      SIGNATURE_PROVIDER_SCHEMA_VERSION: '1',
      SIGNATURE_PROVIDER_DOCS_URL: gateway + '/docs',
      SIGNATURE_PROVIDER_SANDBOX_URL: gateway + '/sandbox',
      SIGNATURE_EVIDENCE_ALLOWED_HOSTS: new URL(gateway).hostname,
    });
  }
  function callback(data = event) {
    const raw = Buffer.from(typeof data === 'string' ? data : JSON.stringify(data));
    return {
      method: 'POST',
      headers: { 'x-signature': hmac(raw) },
      async *[Symbol.asyncIterator]() {
        yield raw.subarray(0, 4);
        yield new Uint8Array(raw.subarray(4));
      },
    };
  }
  const doc = '%PDF-1.7\nsynthetic signed document',
    certificate = '{"evidence":"synthetic"}';
  const signed = {
    ...event,
    status: 'completed',
    identityVerification: { verified: true },
    evidence: {
      signedDocumentUrl: gateway + '/doc',
      signedDocumentSha256: sha(doc),
      auditCertificateUrl: gateway + '/audit',
      auditCertificateSha256: sha(certificate),
    },
  };
  const signedBucket = db + '/storage/v1/object/contract-signature-evidence/env9/evt1/';
  const downloads = () => [row(gateway + '/doc', doc), row(gateway + '/audit', certificate)];
  test('signature webhook accepts only bounded signed requests from configured provider with envelope and event IDs', async () => {
    await execute(signature, { method: 'GET' }, 405, 'method_not_allowed');
    await execute(signature, callback(), 503, 'signature_provider_missing');
    configure();
    await execute(signature, callback('x'.repeat(256001)), 413, 'request_too_large');
    await execute(
      signature,
      { ...callback(), headers: undefined },
      401,
      'invalid_webhook_signature',
    );
    await execute(signature, callback('not-json'), 400, 'invalid_json');
    for (const patch of [{ eventId: '' }, { envelopeId: '' }])
      await execute(signature, callback({ ...event, ...patch }), 400, 'invalid_signature_event');
    await execute(
      signature,
      callback({ ...event, status: 'unknown' }),
      400,
      'unsupported_signature_event',
    );
    await execute(
      signature,
      {
        method: 'POST',
        async *[Symbol.asyncIterator]() {
          yield Buffer.from('{');
          throw 'interrupted';
        },
      },
      502,
      'signature_webhook_failed',
    );
  });
  test('non-completion callbacks exclude evidence URLs and support provider-state acknowledgement', async () => {
    configure();
    for (const record of [null, { provider_status: 'viewed' }]) {
      const {
        calls: [write],
      } = await execute(
        signature,
        callback({ ...event, evidence: signed.evidence }),
        200,
        { ok: true, status: record?.provider_status || 'sent' },
        [post(rest + 'rpc/apply_external_signature_event', record)],
      );
      const data = json(write);
      assert.equal(data.p_provider_status, 'sent');
      assert.equal(data.p_provider_envelope_id, 'env9');
      assert.equal(data.p_signed_document_url, null);
      assert.equal(data.p_audit_certificate_url, null);
    }
  });
  test('completion requires verified identity, approved sources, matching evidence digests and successful private storage', async () => {
    configure();
    await execute(
      signature,
      callback({ ...signed, identityVerification: {} }),
      422,
      'signature_identity_not_verified',
    );
    await execute(
      signature,
      callback({
        ...signed,
        evidence: { ...signed.evidence, signedDocumentUrl: 'https://untrusted.invalid/doc' },
      }),
      422,
      'unapproved_signed_document_host',
    );
    await execute(signature, callback(signed), 422, 'signed_document_hash_mismatch', [
      row(gateway + '/doc', doc + 'x'),
    ]);
    await execute(signature, callback(signed), 422, 'audit_certificate_hash_mismatch', [
      row(gateway + '/doc', doc),
      row(gateway + '/audit', certificate + 'x'),
    ]);
    await execute(signature, callback(signed), 502, 'signature_evidence_storage_failed:500', [
      ...downloads(),
      post(signedBucket + 'signed-document.pdf', {}, 500),
    ]);
    for (const record of [null, { provider_status: 'signed' }]) {
      const {
        calls: [downloadDoc, downloadAudit, storeDoc, storeCert, verified],
      } = await execute(signature, callback(signed), 200, { ok: true, status: 'signed' }, [
        ...downloads(),
        post(signedBucket + 'signed-document.pdf', {}),
        post(signedBucket + 'audit-certificate', {}),
        post(rest + 'rpc/apply_verified_external_signature_event', record),
      ]);
      for (const download of [downloadDoc, downloadAudit])
        assert.equal(download.init.redirect, 'error');
      assert.equal(Buffer.from(storeDoc.init.body).toString(), doc);
      assert.equal(Buffer.from(storeCert.init.body).toString(), certificate);
      const data = json(verified);
      assert.equal(data.p_signed_document_sha256, sha(doc));
      assert.equal(data.p_audit_certificate_sha256, sha(certificate));
      assert.equal(data.p_signed_document_storage_path, 'env9/evt1/signed-document.pdf');
      assert.equal(data.p_provider_event_id, 'evt1');
    }
  });
  test('unexpected transport errors cannot expose sensitive diagnostics in proof or signature response', async () => {
    await send(fields, 503, 'payment_proof_unavailable', [
      { ...current(), error: 'private ' + service },
    ]);
    await send(fields, 503, 'payment_proof_unavailable', [
      { ...current(), error: { status: 0, message: service } },
    ]);
    await execute(
      signature,
      {
        method: 'POST',
        async *[Symbol.asyncIterator]() {
          yield Buffer.from('{');
          throw { status: 0, message: '' };
        },
      },
      502,
      'signature_webhook_failed',
    );
  });
});
