// Decode locally. A browser without native HEIC support must not send the original
// document or its metadata as a fallback.
const supported = /^image\/(png|jpeg|webp|heic|heif)$/i;
const extension = /\.(png|jpe?g|webp|heic|heif)$/i;

async function decodePhoto(file: File) {
  if (typeof createImageBitmap === 'function') {
    try {
      const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { image, width: image.width, height: image.height, release: () => image.close() };
    } catch {
      // Safari can support HEIC in <img> before it supports ImageBitmap.
      if (!/^image\/hei[cf]$/i.test(file.type) && !/\.hei[cf]$/i.test(file.name))
        throw new Error('invalid_photo');
    }
  }
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    image.src = url;
    await image.decode();
    return {
      image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

// The customer previews the exact raster being reviewed. Only dimensions and
// bounded RGB samples leave the browser, without original name or EXIF data.
export async function receiptPixels(
  file: File,
  preview?: HTMLCanvasElement | null,
  signal?: AbortSignal,
): Promise<string> {
  if (
    !(file.type ? supported.test(file.type) : extension.test(file.name)) ||
    file.size < 1 ||
    file.size > 25 * 1024 * 1024
  )
    throw new Error('invalid_photo');
  const { image, width: w, height: h, release } = await decodePhoto(file);
  try {
    signal?.throwIfAborted();
    if (!w || !h || w * h > 90000000) throw new Error('invalid_photo');
    const scale = Math.min(1, 1800 / Math.max(w, h), Math.sqrt(885000 / (w * h)));
    const canvas = preview ?? document.createElement('canvas');
    const width = (canvas.width = Math.max(1, Math.floor(w * scale)));
    const height = (canvas.height = Math.max(1, Math.floor(h * scale)));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('invalid_photo');
    context.fillStyle = 'white';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const raw = context.getImageData(0, 0, width, height).data;
    const data = new Uint8Array(4 + width * height * 3);
    const header = new DataView(data.buffer);
    header.setUint16(0, width);
    header.setUint16(2, height);
    for (let i = 0, j = 4; i < raw.length; i += 4) {
      data.set(raw.subarray(i, i + 3), j);
      j += 3;
    }
    let bytes = '';
    for (let i = 0; i < data.length; i += 8192)
      bytes += String.fromCharCode(...data.subarray(i, i + 8192));
    return btoa(bytes);
  } finally {
    release();
  }
}
