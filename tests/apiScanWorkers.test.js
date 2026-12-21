import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import special, {
  readQuarantinedBytes,
  malwareWorkerInternals,
} from '../api/malware-scan-worker.ts';
import media from '../api/media-scan-worker.ts';
import {
  useProviderFixtures,
  execute,
  req,
  row,
  post,
  assetRow,
  fileBuffer,
  file,
  sha,
  service,
  rest,
  store,
  gateway,
  json,
} from './api-fixtures/provider.mjs';

describe('Private media and request scanning', () => {
  useProviderFixtures();

  test('an oversized quarantine stream is rejected even if storage cannot acknowledge cancellation', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(fileBuffer);
      },
      cancel() {
        cancelled = true;
        throw new Error('storage disconnected');
      },
    });
    await assert.rejects(
      readQuarantinedBytes(new Response(body), { ...assetRow, byte_size: fileBuffer.length - 1 }),
      /stored_file_size_mismatch/,
    );
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
    assert.equal(
      malwareWorkerInternals.errorText(new Error('private diagnostic')),
      'scan_worker_unavailable',
    );
  });

  const scanner = gateway + '/local-scan';
  const key = 'synthetic-worker';
  const auth = { authorization: 'Bearer ' + key };
  function enable() {
    Object.assign(process.env, {
      CRON_SECRET: key,
      MALWARE_SCAN_API_URL: scanner,
      MALWARE_SCAN_API_KEY: 'mock-scanner-key',
    });
  }
  const scan = (data, status) => post(scanner, data, status);
  const audit = () => post(rest + 'security_events', {});
  const item = {
    ...assetRow,
    storage_bucket: 'media-quarantine',
    special_request_id: 'local-special',
    detected_mime: file.mime,
    metadata: { origin: 'fixture' },
  };
  for (const [name, worker, table, field, failed, rejected] of [
    [
      'special',
      special,
      rest + 'special_request_files',
      'quarantine_status',
      'scan_failed',
      'rejected',
    ],
    ['media', media, rest + 'media_assets', 'scan_status', 'failed', 'infected'],
  ]) {
    const storage = store + 'media-quarantine/' + item.storage_path;
    const patch = (status = 200) => row(table + '?id=eq.' + item.id, [], status, 'PATCH');
    const expired = (data = [], status = 200) =>
      row(
        (url) => url.startsWith(table + '?') && url.includes('quarantine_expires_at=lte.now()'),
        data,
        status,
      );
    const queued = (data = [item]) =>
      row(
        (url) =>
          url.startsWith(table + '?') &&
          url.includes('next_scan_at=lte.now()') &&
          url.includes('scan_attempts=lt.5'),
        data,
      );
    const file = (bytes = fileBuffer, status = 200) => row(storage, bytes, status);
    const remove = (status = 200) => row(storage, {}, status, 'DELETE');
    const run = async (queue, counts, method = 'POST') => {
      const expected = {
        ok: true,
        processed: 1,
        clean: 0,
        infected: 0,
        failed: 0,
        expired: 0,
        expiryFailed: 0,
        ...counts,
      };
      const { calls } = await execute(worker, { ...req({}, auth), method }, 200, expected, queue);
      for (const call of calls) assert.equal(call.init.redirect, 'error');
      return calls;
    };
    const reason = (data) =>
      name === 'media' ? data.metadata.lastScanError : data.last_scan_error;
    test(
      name +
        ' queue authorization precedes all storage access; upstream failures return bounded diagnostics',
      async () => {
        for (const method of ['DELETE', undefined])
          await execute(worker, { method }, 405, 'method_not_allowed');
        await execute(worker, req({}, auth), 401, 'unauthorized');
        enable();
        await execute(worker, req({}, {}), 401, 'unauthorized');
        await execute(worker, req({}, { authorization: 'Bearer unrelated' }), 401, 'unauthorized');
        await execute(worker, req({}, auth), 503, { ok: false, error: 'scan_worker_unavailable' }, [
          expired('private ' + service, 503),
        ]);
        await run([expired(null), queued(null)], { processed: 0 }, 'GET');
      },
    );
    test(
      name +
        ' expired objects tolerate already-absent bytes and record failure without claiming deletion on refusal',
      async () => {
        enable();
        for (const status of [200, 404, 500]) {
          const ok = status !== 500;
          const calls = await run([expired([item]), remove(status), patch(), queued([])], {
            processed: 0,
            expired: Number(ok),
            expiryFailed: Number(!ok),
          });
          const data = json(calls[2]);
          if (ok) {
            assert.equal(data[field], 'expired');
            assert.ok(data.storage_deleted_at);
          } else {
            assert.equal(data.storage_deleted_at, undefined);
            assert.equal(
              data.last_scan_error || data.metadata.expiryError,
              'storage_delete_failed:500',
            );
          }
        }
      },
    );
    test(
      name +
        ' wrong or missing digest, truncated stream and storage errors block forwarding and schedule bounded retries',
      async () => {
        enable();
        const changed = Buffer.from(fileBuffer);
        changed[changed.length - 1] ^= 1;
        for (const [response, patchRow, error] of [
          [file(changed), {}, 'stored_file_hash_mismatch'],
          [file(), { sha256: null }, 'stored_file_hash_mismatch'],
          [file(fileBuffer.subarray(1)), {}, 'stored_file_size_mismatch'],
          [file(Buffer.concat([fileBuffer, Buffer.alloc(1)])), {}, 'stored_file_size_mismatch'],
          [file('private ' + service, 500), {}, 'storage_download_failed:500'],
        ]) {
          const calls = await run(
            [expired(), queued([{ ...item, ...patchRow }]), patch(), response, patch()],
            { failed: 1 },
          );
          const start = json(calls[2]),
            finish = json(calls[4]);
          assert.equal(start[field], 'scanning');
          assert.equal(finish[field], failed);
          assert.equal(finish.scan_attempts, 1);
          assert.equal(reason(finish), error);
          assert.ok(Date.parse(finish.next_scan_at) > Date.now());
          assert.ok(Date.parse(finish.next_scan_at) <= Date.now() + 120000);
        }
      },
    );
    test(
      name +
        ' verified bytes go to configured scanner; approval preserves the file and only approved metadata',
      async () => {
        enable();
        for (const verdict of [
          { clean: true, scanId: 'scan1' },
          { verdict: 'CLEAN', reference: 'scan1', internal: service },
        ]) {
          const calls = await run([expired(), queued(), patch(), file(), scan(verdict), patch()], {
            clean: 1,
          });
          const sc = calls[4],
            done = json(calls[5]);
          assert.equal(sc.init.headers['X-File-SHA256'], sha(fileBuffer));
          assert.deepEqual(Buffer.from(sc.init.body), fileBuffer);
          assert.equal(done[field], 'clean');
          assert.equal(done.storage_deleted_at, null);
          assert.equal(done.antivirus_reference || done.metadata.antivirusReference, 'scan1');
          assert.ok(!JSON.stringify(done).includes(service));
        }
      },
    );
    test(
      name +
        ' last scanner failure remains blocked with a critical audit event and no content disclosure',
      async () => {
        enable();
        for (const response of [
          scan({ clean: true, infected: true }),
          scan({ verdict: ['clean'] }),
          scan({ verdict: 'unknown' }),
          scan('bad-json'),
          scan({}, 500),
          { ...scan(), error: new Error('private ' + service) },
          { ...scan(), error: Object.assign(new Error('aborted'), { name: 'AbortError' }) },
        ]) {
          const calls = await run(
            [
              expired(),
              queued([{ ...item, scan_attempts: 4 }]),
              patch(),
              file(),
              response,
              patch(),
              audit(),
            ],
            { failed: 1 },
          );
          const finish = json(calls[5]),
            log = json(calls[6]);
          assert.equal(finish[field], failed);
          assert.equal(finish.scan_attempts, 5);
          assert.equal(log.severity, 'critical');
          assert.equal(log.context.attempts, 5);
          assert.match(log.event_type, /retries_exhausted$/);
          assert.ok(!JSON.stringify([finish, log]).includes(service));
        }
      },
    );
    test(
      name +
        ' rejected files must be removed before quarantine is closed; delete failure remains blocked',
      async () => {
        enable();
        const list = [expired(), queued(), patch(), file(), scan({ infected: true })];
        const done = await run([...list, remove(), patch(), audit()], { infected: 1 });
        assert.equal(json(done[6])[field], rejected);
        assert.ok(json(done[6]).storage_deleted_at);
        assert.equal(json(done[7]).severity, 'critical');
        const retry = await run([...list, remove(500), patch()], { failed: 1 });
        assert.equal(json(retry[6])[field], failed);
        assert.equal(reason(json(retry[6])), 'storage_delete_failed:500');
      },
    );

    test(
      name + ' test mode is isolated and never substitutes for a scanner in production',
      async () => {
        enable();
        process.env.MALWARE_SCAN_TEST_MODE = 'true';
        const clean = await run([expired(), queued(), patch(), file(), patch()], { clean: 1 });
        assert.equal(json(clean[4])[field], 'clean');
        const marker = Buffer.from('EICAR-STANDARD-ANTIVIRUS-TEST-FILE');
        const changed = { ...item, byte_size: marker.length, sha256: sha(marker) };
        const refused = await run(
          [expired(), queued([changed]), patch(), file(marker), remove(), patch(), audit()],
          { infected: 1 },
        );
        assert.equal(json(refused[5])[field], rejected);
        process.env.NODE_ENV = 'production';
        delete process.env.MALWARE_SCAN_API_URL;
        const blocked = await run([expired(), queued(), patch(), file(), patch()], { failed: 1 });
        assert.equal(reason(json(blocked[4])), 'malware_scanner_not_configured');
      },
    );
    test(
      name +
        ' no body or oversized metadata prevents forwarding even when the provider is configured',
      async () => {
        enable();
        for (const byte_size of [0, 3145729]) {
          const calls = await run(
            [expired(), queued([{ ...item, byte_size }]), patch(), file(), patch()],
            { failed: 1 },
          );
          assert.equal(reason(json(calls[4])), 'stored_file_size_mismatch');
        }
      },
    );
  }
});
