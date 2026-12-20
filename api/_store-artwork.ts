import { createHash, createHmac } from 'node:crypto';
import { readBlobJson, writeBlobJson } from './_blob-store.js';
import { validateEncodedFiles } from './_file-security.js';
import { malwareWorkerInternals } from './malware-scan-worker.js';
import { configured } from './_store.js';

export function artworkReady() {
  if (
    !configured() ||
    !process.env.BLOB_READ_WRITE_TOKEN ||
    process.env.SHABABUNA_ARTWORK_ENABLED !== 'true'
  )
    return false;
  if (process.env.NODE_ENV === 'test' && process.env.MALWARE_SCAN_TEST_MODE === 'true') return true;
  try {
    const endpoint = new URL(process.env.MALWARE_SCAN_API_URL || '');
    return (
      endpoint.protocol === 'https:' &&
      !endpoint.username &&
      !endpoint.password &&
      (process.env.MALWARE_SCAN_API_KEY?.trim().length || 0) >= 16
    );
  } catch {
    return false;
  }
}
type Asset = { name: string; id: string; sha256: string; mime: string; base64: string };
const path = (id: string) => 'store-artwork/' + id + '.json';
export async function readArtwork(id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) return null;
  const { value } = await readBlobJson<Asset>(path(id));
  if (
    !value ||
    value.id !== id ||
    createHash('sha256').update(Buffer.from(value.base64, 'base64')).digest('hex') !== value.sha256
  )
    return null;
  return value;
}
// Keep the original bytes out of inquiry metadata, logs and public proof URLs.
// Only clean files get an immutable private object, with stable IDs on retries.
export async function saveArtwork(input: unknown, key: string) {
  if (input == null || (Array.isArray(input) && !input.length)) return undefined;
  const secret = process.env.SHABABUNA_STORE_SECRET?.trim();
  if (!secret || secret.length < 32 || !artworkReady()) throw new Error('artwork_unavailable');
  if (!Array.isArray(input)) throw new Error('invalid_artwork');
  const files = validateEncodedFiles(input);
  if (files.length !== input.length) throw new Error('invalid_artwork');
  for (const f of files) {
    const result = await malwareWorkerInternals.scanFile(
      { original_name: f.name, detected_mime: f.detectedMime, sha256: f.sha256 },
      f.buffer,
    );
    if (result.verdict !== 'clean') throw new Error('invalid_artwork');
  }
  const refs = [];
  for (const { name, detectedMime: mime, buffer, sha256 } of files) {
    const id = createHmac('sha256', secret)
      .update(JSON.stringify(['shababuna-artwork', key, name, sha256]))
      .digest('hex');
    const asset = { id, name, mime, sha256, base64: buffer.toString('base64') };
    try {
      await writeBlobJson(path(id), asset, { allowOverwrite: false });
    } catch (error) {
      const prior = await readArtwork(id);
      if (!prior || prior.sha256 !== sha256 || prior.name !== name || prior.mime !== mime)
        throw error;
    }
    refs.push({ id, name, mime, sha256 });
  }
  return JSON.stringify(refs);
}
