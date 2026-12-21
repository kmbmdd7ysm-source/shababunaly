import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import special, { readQuarantinedBytes, scanVerdict } from '../api/malware-scan-worker.ts';
import media from '../api/media-scan-worker.ts';

const bytes = Buffer.from('sample');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const record = {
  id: 'fixture',
  storage_path: 'uploads/fixture',
  byte_size: bytes.length,
  original_name: 'fixture.png',
  sha256,
};
const settings = {
  NODE_ENV: 'test',
  SUPABASE_URL: 'https://db.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'local-only',
  CRON_SECRET: 'local-worker',
  MALWARE_SCAN_TEST_MODE: 'false',
  MALWARE_SCAN_API_URL: 'https://scan.invalid/check',
  MALWARE_SCAN_API_KEY: 'local-scanner',
};

test('storage verifies bounded, complete bytes even when length is missing or a body is streamed', async () => {
  const split = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 2));
        controller.enqueue(bytes.subarray(2));
        controller.close();
      },
    }),
  );
  assert.deepEqual(Buffer.from(await readQuarantinedBytes(split, record)), bytes);
  for (const size of [0, -1, 1.5, 3145729, undefined, bytes.length + 1]) {
    await assert.rejects(
      readQuarantinedBytes(new Response(bytes), { ...record, byte_size: size }),
      /stored_file_size_mismatch/,
    );
  }
  await assert.rejects(
    readQuarantinedBytes(new Response(null), record),
    /stored_file_size_mismatch/,
  );
  await assert.rejects(
    readQuarantinedBytes(new Response(''), { ...record, byte_size: null }, true),
    /stored_file_size_mismatch/,
  );
  for (const sha256 of [undefined, null, 'bad', ['x']]) {
    await assert.rejects(
      readQuarantinedBytes(new Response(bytes), { ...record, sha256 }),
      /stored_file_hash_mismatch/,
    );
  }
});

test('ambiguous scanner evidence is never interpreted as clearance', () => {
  for (const verdict of [
    null,
    {},
    { verdict: ['clean'] },
    { verdict: 'clean', infected: true },
    { clean: true, infected: true },
    { verdict: 'infected', clean: true },
    { verdict: 'clean', clean: false },
    { verdict: 'infected', infected: false },
  ]) {
    assert.throws(() => scanVerdict(verdict), /malware_scanner_invalid_response/);
  }
});

for (const [name, handler, column, blocked] of [
  ['special request', special, 'quarantine_status', 'scan_failed'],
  ['media', media, 'scan_status', 'failed'],
]) {
  test(
    name + ' checks integrity before scanning and retries without leaking diagnostics',
    async (t) => {
      const original = globalThis.fetch;
      const initial = { ...process.env };
      Object.assign(process.env, settings);
      t.after(() => {
        globalThis.fetch = original;
        for (const key of Object.keys(settings)) {
          if (initial[key] === undefined) delete process.env[key];
          else process.env[key] = initial[key];
        }
      });
      let stored = Buffer.from('change');
      const calls = [],
        patches = [];
      globalThis.fetch = async (url, init = {}) => {
        calls.push({ url, init });
        if (url.includes('quarantine_expires_at')) return Response.json([]);
        if (url.includes('next_scan_at')) return Response.json([record]);
        if (init.method === 'PATCH') {
          patches.push(JSON.parse(init.body));
          return Response.json([]);
        }
        if (url.includes('/storage/')) return new Response(stored);
        if (url === settings.MALWARE_SCAN_API_URL)
          return Response.json({ verdict: 'clean', internal: 'private' });
        throw new Error('unexpected request');
      };
      const run = async () => {
        const response = {
          setHeader() {},
          status(code) {
            this.code = code;
            return this;
          },
          json(data) {
            this.body = data;
          },
        };
        await handler(
          { method: 'POST', headers: { authorization: 'Bearer ' + settings.CRON_SECRET } },
          response,
        );
        return response;
      };
      const failed = await run();
      assert.equal(failed.body.failed, 1);
      assert.equal(failed.body.clean, 0);
      assert.equal(patches.at(-1)[column], blocked);
      assert.equal(
        patches.at(-1).last_scan_error ?? patches.at(-1).metadata.lastScanError,
        'stored_file_hash_mismatch',
      );
      assert.ok(Date.parse(patches.at(-1).next_scan_at) > Date.now());
      assert.equal(calls.filter(({ url }) => url === settings.MALWARE_SCAN_API_URL).length, 0);
      stored = bytes;
      const completed = await run();
      assert.equal(completed.body.clean, 1);
      assert.equal(patches.at(-1)[column], 'clean');
      assert.ok(!JSON.stringify(patches).includes('private'));
      const sent = calls.filter(({ url }) => url === settings.MALWARE_SCAN_API_URL);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].init.headers['X-File-SHA256'], sha256);
      assert.deepEqual(Buffer.from(sent[0].init.body), bytes);
      for (const { init } of calls) assert.equal(init.redirect, 'error');
      globalThis.fetch = async () => {
        throw new Error('sensitive database detail');
      };
      const failure = await run();
      assert.equal(failure.code, 503);
      assert.deepEqual(failure.body, { ok: false, error: 'scan_worker_unavailable' });
    },
  );
}
