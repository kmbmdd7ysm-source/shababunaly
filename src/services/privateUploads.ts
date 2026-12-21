export const photoTypes =
  '.jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif';
export const artworkTypes = photoTypes + ',.pdf,.svg,.xlsx,.csv';

export type PhotoPreview = { url: string; width: number; height: number };
const previews = new WeakMap<File, Promise<PhotoPreview>>();
const image = /\.(?:jpe?g|png|webp|heic|heif)$/i;
const doc = /\.(?:svg|pdf|xlsx|csv)$/i;
const isHeic = (f: File) => /\.hei[cf]$/i.test(f.name);
const perFile = 2097152;
const batchLimit = 2900000;

function isPhoto(f: File) {
  return image.test(f.name);
}
export function validateSelection(files: File[], documents: boolean) {
  if (files.length > 5) throw new Error('too_many_files');
  for (const f of files) {
    if (!f.size || f.size > (isPhoto(f) ? 24 * 1024 * 1024 : perFile))
      throw new Error('invalid_file_size');
    if (f.name.length > 180 || (!isPhoto(f) && !(documents && doc.test(f.name))))
      throw new Error('unsupported_file_type');
  }
  if (files.reduce((n, f) => n + (isPhoto(f) ? Math.min(f.size, 160000) : f.size), 0) > batchLimit)
    throw new Error('files_too_large');
}

async function decode(f: File) {
  const url = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight || img.naturalWidth * img.naturalHeight > 64000000)
      throw new Error('invalid_file_size');
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function draw(img: HTMLImageElement, side: number) {
  const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = canvas.getContext('2d');
  if (!c) throw new Error('invalid_artwork');
  c.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function previewImage(file: File) {
  let promise = previews.get(file);
  if (!promise) {
    promise = decode(file).then((img) => ({
      url: draw(img, 480).toDataURL('image/webp', 0.88),
      width: img.naturalWidth,
      height: img.naturalHeight,
    }));
    previews.set(file, promise);
  }
  return promise;
}

async function resize(file: File, budget: number): Promise<File> {
  const img = await decode(file);
  for (const [side, quality] of [
    [3600, 0.94],
    [2400, 0.91],
    [1800, 0.87],
    [1280, 0.84],
    [900, 0.81],
    [640, 0.76],
  ] as const) {
    const canvas = draw(img, side);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', quality),
    );
    canvas.width = 0;
    if (blob && blob.size <= budget) {
      const ext = blob.type === 'image/png' ? 'png' : 'webp';
      return new File([blob], file.name.replace(/\.[^.]+$/, '.' + ext), {
        type: blob.type,
        lastModified: file.lastModified,
      });
    }
  }
  throw new Error('files_too_large');
}

export async function prepareArtwork(files: File[], allowQuarantine = true) {
  validateSelection(files, true);
  const photos = files.filter(isPhoto);
  let remaining = batchLimit - files.filter((f) => !isPhoto(f)).reduce((n, f) => n + f.size, 0);
  let count = photos.length;
  const prepared: File[] = [];
  // Work sequentially on phone images, keeping one full-size canvas alive at most.
  for (const f of files) {
    if (!isPhoto(f)) {
      prepared.push(f);
      continue;
    }
    const budget = Math.min(perFile, Math.floor(remaining / count));
    let file = f;
    if (f.size > budget || isHeic(f)) {
      try {
        file = await resize(f, budget);
      } catch (error) {
        if (!allowQuarantine || !isHeic(f) || f.size > budget) throw error;
      }
    }
    remaining -= file.size;
    count--;
    prepared.push(file);
  }
  return prepared;
}

export type UploadControl = { signal: AbortSignal; report: (value: number) => void };
export function postWithProgress(
  url:
    '/api/public-quote-request' | '/api/special-request' | '/api/bank-receipt' | '/api/gift-card',
  headers: Record<string, string>,
  body: string,
  control?: UploadControl,
) {
  if (!control || typeof XMLHttpRequest === 'undefined')
    return fetch(url, {
      method: 'POST',
      headers,
      body,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(control && { signal: control.signal }),
    });
  return new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const stop = () => xhr.abort();
    const cancelled = () => reject(new Error('artwork_cancelled'));
    if (control.signal.aborted) {
      cancelled();
      return;
    }
    xhr.open('POST', url);
    xhr.timeout = 90000;
    Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) control.report(Math.round((100 * e.loaded) / e.total));
    };
    xhr.onerror = xhr.ontimeout = () => reject(new Error('artwork_interrupted'));
    xhr.onabort = cancelled;
    xhr.onload = () => {
      let response: Response;
      try {
        response = new Response(xhr.responseText || null, { status: xhr.status });
      } catch (error) {
        reject(error);
        return;
      }
      resolve(response);
    };
    xhr.onloadend = () => control.signal.removeEventListener('abort', stop);
    control.signal.addEventListener('abort', stop, { once: true });
    xhr.send(body);
  });
}
