// Only fixed-width RGB samples are submitted. The server rejects malformed dimensions.
export async function receiptPixels(file: File): Promise<string> {
  if (
    !/^image\/(png|jpeg|webp|heic|heif)$/.test(file.type) ||
    file.size < 1 ||
    file.size > 25 * 1024 * 1024
  )
    throw new Error('invalid_photo');
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    if (!image.width || !image.height || image.width * image.height > 90000000)
      throw new Error('invalid_photo');
    const scale = Math.min(
      1,
      1800 / Math.max(image.width, image.height),
      Math.sqrt(885000 / (image.width * image.height)),
    );
    const canvas = document.createElement('canvas');
    const width = (canvas.width = Math.max(1, Math.floor(image.width * scale)));
    const height = (canvas.height = Math.max(1, Math.floor(image.height * scale)));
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
    image.close();
  }
}
