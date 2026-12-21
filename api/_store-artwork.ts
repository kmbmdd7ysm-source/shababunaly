import { createHash, createHmac } from 'node:crypto';
import { readBlobJson } from './_blob-store.js';
import { validateEncodedFiles } from './_file-security.js';
import { malwareWorkerInternals } from './malware-scan-worker.js';
import { configured, object } from './_store.js';

export function artworkReady() {
  return (
    configured() &&
    (process.env.SHABABUNA_STORE_SECRET?.trim().length ?? 0) >= 32 &&
    process.env.SHABABUNA_ARTWORK_ENABLED !== 'false'
  );
}
function scannerConfigured() {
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
export type PrivateFile = Asset & {
  state: 'RASTERIZED' | 'SCANNED' | 'QUARANTINED';
  originalName: string;
  source?: string;
  sourceSha256?: string;
};
const digest = (raw: Buffer) => createHash('sha256').update(raw).digest('hex');

// Older requests referenced private objects. New ones attach their content
// atomically to Center Vision and have no globally addressable object URL.
export async function readArtwork(id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) return null;
  const { value } = await readBlobJson<Asset>('store-artwork/' + id + '.json');
  if (!value || value.id !== id || digest(Buffer.from(value.base64, 'base64')) !== value.sha256)
    return null;
  return value;
}

function originalName(value: unknown) {
  const name = String(value ?? '')
    .normalize('NFC')
    .trim();
  if (!name || name.length > 180 || /[\\/\p{Cc}\p{Cf}]/u.test(name))
    throw new Error('invalid_artwork');
  return name;
}

// Never pass a document, vector, or opaque HEIC container to a raster decoder.
// Accept vector originals only in quarantine. The production team can request an
// exported PDF while the original remains restricted.
function restricted(raw: unknown, name: string) {
  const file = object(raw);
  const ext = name.split('.').at(-1)?.toLowerCase();
  if (ext !== 'svg' && ext !== 'heic' && ext !== 'heif') return null;
  const expected = ext === 'svg' ? 'image/svg+xml' : 'image/' + ext;
  const encoded = String(file.base64 ?? '');
  const buffer = Buffer.from(encoded, 'base64');
  if (
    !buffer.length ||
    buffer.length > 2097152 ||
    buffer.toString('base64') !== encoded ||
    (file.mime && file.mime !== expected)
  )
    throw new Error('invalid_artwork');
  if (ext === 'svg') {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer).trim();
    if (
      !/^(?:<\?xml[^>]{0,200}\?>\s*)?<svg[\s>]/i.test(text) ||
      !/<\/svg>$/.test(text) ||
      /<!|<\s*(?:script|foreignObject|image|iframe|use|style)\b|\bon[a-z]+\s*=|href\s*=|url\s*\(/i.test(
        text,
      )
    )
      throw new Error('invalid_artwork');
  } else if (
    !/^ftyp(?:heic|heix|hevc|hevx|mif1|msf1)$/.test(buffer.subarray(4, 12).toString('latin1'))
  ) {
    throw new Error('invalid_artwork');
  }
  return {
    name: name.replace(/[^A-Za-z0-9._ -]/g, '_'),
    detectedMime: expected,
    buffer,
    sha256: digest(buffer),
  };
}

async function raster(buffer: Buffer, mime: string, limit: number) {
  const { default: sharp } = await import('sharp');
  const decoder = sharp(buffer, {
    limitInputPixels: 32_000_000,
    failOn: 'warning',
    animated: false,
  });
  const meta = await decoder.metadata();
  if (
    'image/' + meta.format !== mime ||
    !meta.width ||
    !meta.height ||
    meta.width > 12000 ||
    meta.height > 12000 ||
    (meta.pages ?? 1) > 1
  )
    throw new Error('invalid_artwork');
  // Rebuild only decoded pixels. Never keep profiles, comments, GPS or appended bytes.
  for (const size of [4096, 2560, 1600, 960, 640]) {
    const image = decoder
      .clone()
      .rotate()
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true });
    const safe = await image
      .webp({ quality: size > 1600 ? 94 : 86, alphaQuality: 100, effort: 3 })
      .toBuffer();
    if (safe.length <= limit) return safe;
  }
  throw new Error('invalid_artwork');
}

export async function saveArtwork(input: unknown, key: string): Promise<PrivateFile[] | undefined> {
  if (input == null || (Array.isArray(input) && !input.length)) return undefined;
  const secret = process.env.SHABABUNA_STORE_SECRET?.trim();
  if (!secret || !artworkReady()) throw new Error('artwork_unavailable');
  if (!Array.isArray(input) || input.length > 5) throw new Error('invalid_artwork');
  const files: PrivateFile[] = [];
  const originals: { data: Buffer; file: PrivateFile }[] = [];
  let total = 0;
  try {
    const accepted = input.map((raw) => {
      const transport = originalName(object(raw).name);
      const original = originalName(object(raw).originalName ?? transport);
      const opaque = restricted(raw, transport);
      const f = opaque ?? validateEncodedFiles([raw])[0];
      if (!f || !f.name || f.name.includes('..')) throw new Error('invalid_artwork');
      total += f.buffer.length;
      if (total > 2_900_000) throw new Error('invalid_artwork');
      return { f, opaque, original };
    });
    let room = 2_900_000 - total;
    for (const { f, opaque, original } of accepted) {
      const image = !opaque && f.detectedMime.startsWith('image/');
      let state: PrivateFile['state'] = 'QUARANTINED';
      if (!opaque && scannerConfigured()) {
        const check = await malwareWorkerInternals
          .scanFile(
            { original_name: f.name, detected_mime: f.detectedMime, sha256: f.sha256 },
            f.buffer,
          )
          .catch(() => null);
        if (check?.verdict === 'infected') throw new Error('invalid_artwork');
        if (check?.verdict === 'clean') state = 'SCANNED';
      }
      const data = image
        ? await raster(f.buffer, f.detectedMime, Math.min(2097152, f.buffer.length + room))
        : f.buffer;
      room += f.buffer.length - data.length;
      const id = createHmac('sha256', secret)
        .update(JSON.stringify(['private-artwork-v2', key, original, f.sha256]))
        .digest('hex');
      if (files.some((file) => file.id === id)) throw new Error('invalid_artwork');
      const file: PrivateFile = {
        id,
        originalName: original,
        name: image ? f.name.replace(/\.[^.]+$/, '.webp').slice(-180) : f.name,
        mime: image ? 'image/webp' : f.detectedMime,
        state: image ? 'RASTERIZED' : state,
        sha256: digest(data),
        base64: data.toString('base64'),
      };
      files.push(file);
      if (image) originals.push({ file, data: f.buffer });
    }
    // Include source-quality originals when they fit the bounded private request.
    // They cannot be downloaded via the processed-image or staff retrieval routes.
    for (const { data, file } of originals) {
      if (room < data.length) continue;
      file.source = data.toString('base64');
      file.sourceSha256 = digest(data);
      room -= data.length;
    }
    return files;
  } catch {
    throw new Error('invalid_artwork');
  }
}
