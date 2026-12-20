import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { savePrivateSession, readPrivateSession } from '../src/services/privateSession.ts';
import {
  pendingCheckout,
  rememberCheckout,
  snapshotCart,
} from '../src/services/checkoutRecovery.ts';
import { profileImageSource, validateProfileImage } from '../src/utils/profileImage.ts';
import { readTestAsset } from '../scripts/read-test-asset.mjs';

test('the tab stores encrypted checkout data and rejects modified records and cross-account copies', async () => {
  const snapshot = snapshotCart(
    [{ lineId: 'L', key: 'test', sku: 'private-sku-1234', quantity: 2 }],
    'guest',
    crypto.randomUUID(),
  );
  const number = 'SHB-20261219-0000123';
  const key = 'shababuna-return:guest';
  await rememberCheckout(snapshot, number);
  const sealed = sessionStorage.getItem(key);
  assert.ok(
    sealed &&
      !sealed.includes(number) &&
      !sealed.includes('private-sku-1234') &&
      !sealed.includes(snapshot.requestId),
  );
  assert.equal((await pendingCheckout('guest')).number, number);
  sessionStorage.setItem('shababuna-return:user:other', sealed);
  assert.equal(await readPrivateSession('shababuna-return:user:other'), null);
  const modified = JSON.parse(sealed);
  modified.data[0] ^= 1;
  sessionStorage.setItem(key, JSON.stringify(modified));
  assert.equal(await pendingCheckout('guest'), null);
  sessionStorage.removeItem(key);
  sessionStorage.removeItem('shababuna-return:user:other');
});

test('guest credentials use fresh nonces and reject unprotected session data', async () => {
  const key = 'guest-tab';
  sessionStorage.setItem(key, 'old plaintext');
  assert.equal(await readPrivateSession(key), null);
  await savePrivateSession(key, 'private proof');
  const first = sessionStorage.getItem(key);
  await savePrivateSession(key, 'private proof');
  assert.notEqual(sessionStorage.getItem(key), first);
  assert.equal(await readPrivateSession(key), 'private proof');
  sessionStorage.removeItem(key);
});

test('profile previews accept approved raster signatures and reject document content', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
  assert.equal(profileImageSource(png), png);
  for (const v of [
    'data:image/svg+xml;base64,AAAA',
    'data:image/jpeg;base64,QUJD',
    'blob:untrusted',
    'https://user@example.com/x',
    '//example.com/x',
    'data:text/html,hello',
  ])
    assert.equal(profileImageSource(v), '');
  assert.equal(
    profileImageSource('https://example.com/avatar.png'),
    'https://example.com/avatar.png',
  );
  assert.equal(
    (await validateProfileImage(new File([bytes], 'photo.png', { type: 'image/png' }))).valid,
    true,
  );
  assert.equal(
    (await validateProfileImage(new File([bytes], 'photo.svg', { type: 'image/svg+xml' }))).valid,
    false,
  );
});

test('local servers support nested directories, redirects and the SPA without masking missing assets', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shb-pages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'basketball', 'shoe-finder'), { recursive: true });
  await writeFile(join(root, 'basketball', 'shoe-finder', 'index.html'), 'finder');
  await writeFile(join(root, 'index.html'), 'shell');
  assert.equal((await readTestAsset(root, '/basketball/shoe-finder')).body.toString(), 'finder');
  assert.equal((await readTestAsset(root, '/basketball')).body.toString(), 'shell');
  assert.equal((await readTestAsset(root, '/checkout')).body.toString(), 'shell');
  assert.equal(await readTestAsset(root, '/missing.js'), null);
  await assert.rejects(() => readTestAsset(root, '/../invalid'), /invalid_static_path/);
});
