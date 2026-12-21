import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { artworkReady, saveArtwork } from '../api/_store-artwork.ts';
import {
  prepareArtwork,
  validateSelection,
  postWithProgress,
} from '../src/services/privateUploads.ts';
import { saveInquiry } from '../api/_store-inquiry.ts';

const file = (name, mime, content) => ({
  name,
  mime,
  base64: Buffer.from(content).toString('base64'),
});
const photo = async (format) => {
  const data = await sharp({ create: { width: 50, height: 36, channels: 4, background: 'red' } })
    .withExif({ IFD0: { Artist: 'Confidential Artist' } })
    .toFormat(format)
    .toBuffer();
  return file('بدلة.' + format, 'image/' + format, data);
};
const key = randomUUID();
const enable = (t) => {
  const original = { ...process.env };
  process.env.NODE_ENV = 'test';
  process.env.SHABABUNA_STORE_SECRET = randomUUID();
  process.env.CENTER_VISION_API_BASE_URL = 'http://127.0.0.1:19472/api';
  delete process.env.MALWARE_SCAN_API_URL;
  delete process.env.MALWARE_SCAN_TEST_MODE;
  delete process.env.SHABABUNA_ARTWORK_ENABLED;
  t.after(() => {
    for (const name of [
      'NODE_ENV',
      'SHABABUNA_STORE_SECRET',
      'CENTER_VISION_API_BASE_URL',
      'MALWARE_SCAN_API_URL',
      'MALWARE_SCAN_API_KEY',
      'MALWARE_SCAN_TEST_MODE',
      'SHABABUNA_ARTWORK_ENABLED',
    ]) {
      if (original[name] == null) delete process.env[name];
      else process.env[name] = original[name];
    }
  });
};
test('private files require the scoped integration but not a scanning provider for photos', async (t) => {
  enable(t);
  assert.ok(artworkReady());
  assert.equal(await saveArtwork([], key), undefined);
  process.env.SHABABUNA_ARTWORK_ENABLED = 'false';
  assert.equal(artworkReady(), false);
  await assert.rejects(saveArtwork([await photo('png')], key), /artwork_unavailable/);
  delete process.env.SHABABUNA_ARTWORK_ENABLED;
  delete process.env.SHABABUNA_STORE_SECRET;
  assert.equal(artworkReady(), false);
});
test('real JPEG, PNG and WebP are decoded, normalized and stripped of private metadata on retry', async (t) => {
  enable(t);
  const images = await Promise.all(['jpeg', 'png', 'webp'].map(photo));
  const processed = await saveArtwork(images, key);
  assert.equal(processed.length, 3);
  assert.deepEqual(await saveArtwork(images, key), processed);
  assert.notEqual((await saveArtwork(images, randomUUID()))[0].id, processed[0].id);
  for (const [index, record] of processed.entries()) {
    assert.equal(record.originalName, images[index].name);
    assert.equal(record.state, 'RASTERIZED');
    assert.equal(record.mime, 'image/webp');
    assert.equal(record.source, images[index].base64);
    const meta = await sharp(Buffer.from(record.base64, 'base64')).metadata();
    assert.equal(meta.width, 50);
    assert.equal(meta.height, 36);
    assert.equal(meta.exif, undefined);
    assert.equal(meta.format, 'webp');
  }
});
test('restricted artwork must remain quarantined while scanning is unavailable', async (t) => {
  enable(t);
  const docs = [
    file('sizes.csv', 'text/csv', 'Player,Size\nTest,L'),
    file('print.pdf', 'application/pdf', '%PDF-1.4\n%%EOF'),
    file('logo.svg', 'image/svg+xml', '<svg><path d="M0 0"/></svg>'),
    file('photo.heic', 'image/heic', 'ABCDftypheic'),
  ];
  const held = await saveArtwork(docs, key);
  assert.ok(held.every((f) => f.state === 'QUARANTINED'));
  process.env.MALWARE_SCAN_TEST_MODE = 'true';
  const passed = await saveArtwork(docs, key);
  assert.deepEqual(
    passed.map((f) => f.state),
    ['SCANNED', 'SCANNED', 'QUARANTINED', 'QUARANTINED'],
  );
  await assert.rejects(
    saveArtwork([file('ask.csv', 'text/csv', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE')], key),
    /invalid_artwork/,
  );
});
test('unavailable scanner never reclassifies a document as safe or blocks re-encoding images', async (t) => {
  enable(t);
  process.env.MALWARE_SCAN_API_URL = 'https://example.invalid/scan';
  process.env.MALWARE_SCAN_API_KEY = randomUUID();
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Offline');
  });
  const batch = await saveArtwork(
    [await photo('png'), file('sizes.csv', 'text/csv', 'Size,Name')],
    key,
  );
  assert.deepEqual(
    batch.map((f) => f.state),
    ['RASTERIZED', 'QUARANTINED'],
  );
});
test('false signatures, unsafe vectors, mismatched types, duplicate files and excessive batches are rejected', async (t) => {
  enable(t);
  const valid = await photo('png');
  for (const bad of [
    [file('fake.jpg', 'image/jpeg', [255, 216, 255, 0, 0])],
    [file('logo.svg', 'image/svg+xml', '<svg><script>bad</script></svg>')],
    [{ ...valid, name: 'a.pdf' }],
    [{ ...valid, originalName: '../test' }],
    [file('a.heic', 'image/heic', 'fake')],
    [file('lib.exe', 'application/octet-stream', 'MZabc')],
    [valid, valid],
    Array(6).fill(valid),
    [
      file('one.csv', 'text/csv', 'A'.repeat(1500000)),
      file('two.csv', 'text/csv', 'B'.repeat(1500000)),
    ],
  ])
    await assert.rejects(saveArtwork(bad, key), /invalid_artwork/);
});
test('customer-controlled metadata cannot attach a file from another request', async (t) => {
  enable(t);
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.privateFiles, undefined);
    assert.equal(body.details.attachments, undefined);
    return Response.json({
      version: 1,
      publicId: 'SH-INQ-' + body.key,
      createdAt: new Date().toISOString(),
    });
  });
  const result = await saveInquiry({
    name: 'Test',
    email: 'client@example.test',
    attachments: 'forged',
    privateFiles: [{ id: 'forged' }],
  });
  assert.ok(result.persisted);
});
test('small source files survive unchanged and an aborted transfer emits no request', async (t) => {
  const logo = new File(['image'], 'logo.jpg', { type: 'image/jpeg' });
  const sizes = new File(['A,B'], 'sizes.csv', { type: 'text/csv' });
  assert.deepEqual(await prepareArtwork([logo, sizes]), [logo, sizes]);
  assert.throws(() => validateSelection([sizes], false), /unsupported/);
  assert.throws(() => validateSelection(Array(6).fill(logo), true), /too_many/);
  assert.throws(() => validateSelection([new File([], 'test.png')], false), /invalid_file_size/);
  const original = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = class {
    open() {
      throw new Error('unexpected');
    }
  };
  t.after(() => {
    globalThis.XMLHttpRequest = original;
  });
  await assert.rejects(
    postWithProgress('/api/special-request', {}, '{}', {
      signal: AbortSignal.abort(),
      report() {},
    }),
    /artwork_cancelled/,
  );
});

test('an uploaded photo can only be linked to a saved design in the current account', async (t) => {
  enable(t);
  const { createSessionToken } = await import('../api/_customer-session.ts');
  const { default: send } = await import('../api/public-quote-request.ts');
  const previous = {
    auth: process.env.SHABABUNA_AUTH_SECRET,
    blob: process.env.BLOB_READ_WRITE_TOKEN,
  };
  t.after(() => {
    for (const [name, value] of [
      ['SHABABUNA_AUTH_SECRET', previous.auth],
      ['BLOB_READ_WRITE_TOKEN', previous.blob],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.SHABABUNA_AUTH_SECRET = randomUUID();
  process.env.BLOB_READ_WRITE_TOKEN = 'isolated_address_test_fixture';
  const user = randomUUID(),
    designId = 'native-' + randomUUID(),
    email = 'local@example.test';
  let stored = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'fixture.private.blob.vercel-storage.com') {
      return Response.json(
        url.pathname === '/users/' + user + '/designs.json'
          ? [{ id: designId, user_id: user }]
          : [],
      );
    }
    assert.equal(url.hostname, '127.0.0.1');
    const body = JSON.parse(init.body);
    assert.equal(body.details.designId, designId);
    assert.equal(body.privateFiles[0].state, 'RASTERIZED');
    stored++;
    return Response.json({
      version: 1,
      publicId: 'SH-INQ-' + body.key,
      createdAt: new Date().toISOString(),
    });
  });
  const artwork = [await photo('png')];
  const payload = {
    designId,
    formType: 'custom_design_quote',
    customerName: 'Test Customer',
    customerEmail: email,
    organization: 'Teams',
    productGroup: 'jersey',
    quantity: 12,
  };
  const submit = async (id) => {
    let code = 0;
    const res = {
      setHeader() {},
      status(n) {
        code = n;
        return this;
      },
      json() {
        return;
      },
    };
    const headers = id
      ? { cookie: 'shababuna_customer_session=' + createSessionToken({ id, email }) }
      : {};
    await send(
      { method: 'POST', headers, body: { payload, artwork, idempotencyKey: randomUUID() } },
      res,
    );
    return code;
  };
  assert.equal(await submit(randomUUID()), 403);
  assert.equal(await submit(null), 403);
  assert.equal(await submit(user), 201);
  assert.equal(stored, 1);
});
