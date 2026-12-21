import { afterEach, expect, test, vi } from 'vitest';
import { receiptPixels } from '../../src/services/receiptPixels';
import { prepareArtwork, previewImage, validateSelection } from '../../src/services/privateUploads';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function browserPhoto(width = 1, height = 1) {
  const image = { naturalWidth: width, naturalHeight: height, decode: vi.fn(async () => {}) };
  vi.stubGlobal(
    'Image',
    class {
      constructor() {
        return image;
      }
    },
  );
  const release = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:local-preview';
      }
      static revokeObjectURL = release;
    },
  );
  const context = {
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    getImageData: () => ({ data: new Uint8ClampedArray([17, 32, 50, 255]) }),
  };
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  return { image, context, getContext, release };
}

test.each([
  ['camera.HEIC', 'image/heic'],
  ['phone.heif', ''],
  ['camera', 'image/heif'],
])(
  'HEIC-compatible browsers may fall back to native decoding for %s and always revoke the preview URL',
  async (name, type) => {
    const { image, release, context } = browserPhoto();
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('unavailable')));
    const file = new File(['private original'], name, { type });
    const pixels = await receiptPixels(file);
    expect(createImageBitmap).toHaveBeenCalledWith(file, { imageOrientation: 'from-image' });
    expect(atob(pixels)).toBe(String.fromCharCode(0, 1, 0, 1, 17, 32, 50));
    expect(context.fillStyle).toBe('white');
    expect(image.src).toBe('blob:local-preview');
    expect(release).toHaveBeenCalledWith(image.src);
    image.decode.mockRejectedValue(new Error('unsupported'));
    await expect(receiptPixels(file)).rejects.toThrow('unsupported');
    expect(release).toHaveBeenCalledTimes(2);
  },
);

test('empty, oversized and unsupported files stop before decode and corrupt raster files are never forwarded', async () => {
  const { image, release, getContext } = browserPhoto();
  vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('corrupt')));
  for (const file of [
    new File([], 'empty.png', { type: 'image/png' }),
    new File(['pdf'], 'plain.pdf'),
    new File(['x'], 'spoof.jpg', { type: 'application/pdf' }),
    { name: 'huge.jpg', type: 'image/jpeg', size: 25 * 1024 * 1024 + 1 },
  ])
    await expect(receiptPixels(file)).rejects.toThrow('invalid_photo');
  expect(createImageBitmap).not.toHaveBeenCalled();
  const jpeg = new File(['broken'], 'photo.jpg');
  await expect(receiptPixels(jpeg)).rejects.toThrow('invalid_photo');
  expect(image.decode).not.toHaveBeenCalled();
  vi.stubGlobal('createImageBitmap', undefined);
  getContext.mockReturnValueOnce(null);
  await expect(receiptPixels(jpeg)).rejects.toThrow('invalid_photo');
  expect(release).toHaveBeenCalledOnce();
  expect(await receiptPixels(jpeg)).toBe(btoa(String.fromCharCode(0, 1, 0, 1, 17, 32, 50)));
  expect(release).toHaveBeenCalledTimes(2);
});

test('a 48 MP phone photo stays below the store limit, preserves aspect and releases its bitmap', async () => {
  const bitmap = { width: 6000, height: 8000, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
  const { context } = browserPhoto();
  context.getImageData = (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
  const canvas = document.createElement('canvas');
  const file = new File(['private capture'], 'photo.jpg', { type: 'image/jpeg' });
  const frame = await receiptPixels(file, canvas);
  expect(frame.length).toBeLessThan(3900000);
  expect(canvas.width * canvas.height).toBeLessThanOrEqual(885000);
  expect(canvas.width / canvas.height).toBeCloseTo(0.75, 2);
  expect(canvas.height).toBeGreaterThan(1000);
  expect(context.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, canvas.width, canvas.height);
  expect(bitmap.close).toHaveBeenCalledOnce();
});

test('private artwork preview uses one browser decode per file with bounded dimensions and no persistent source URL', async () => {
  const { image, context, getContext, release } = browserPhoto(4800, 3200);
  const url = vi
    .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
    .mockReturnValue('data:image/webp;base64,test');
  const file = new File(['image'], 'shirt.jpeg');
  const previews = await Promise.all([previewImage(file), previewImage(file)]);
  expect(previews[0]).toEqual({ url: 'data:image/webp;base64,test', width: 4800, height: 3200 });
  expect(previews[0]).toBe(previews[1]);
  expect(url).toHaveBeenCalledWith('image/webp', 0.88);
  expect(context.drawImage).toHaveBeenCalledWith(image, 0, 0, 480, 320);
  expect(image.decode).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  getContext.mockReturnValueOnce(null);
  await expect(previewImage(new File(['bad'], 'bad.png'))).rejects.toThrow('invalid_artwork');
  for (const [w, h] of [
    [0, 1],
    [1, 0],
    [8192, 8192],
  ]) {
    image.naturalWidth = w;
    image.naturalHeight = h;
    await expect(previewImage(new File(['x'], 'huge.png'))).rejects.toThrow('invalid_file_size');
  }
  expect(release).toHaveBeenCalledTimes(5);
});

test('multiple phone photos share the remaining private upload budget with documents and use browser PNG fallback', async () => {
  const { context, release } = browserPhoto(6000, 4000);
  const frames = [
    null,
    new Blob([new Uint8Array(1200000)]),
    new Blob(['compressed'], { type: 'image/webp' }),
    new Blob(['fallback'], { type: 'image/png' }),
  ];
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation((callback) => callback(frames.shift()));
  const sizes = new File([new Uint8Array(900000)], 'order.csv');
  const jpg = new File([new Uint8Array(1500000)], 'one.jpg', { lastModified: 12 });
  const heic = new File(['x'], 'two.heic', { lastModified: 34 });
  const files = await prepareArtwork([sizes, jpg, heic]);
  expect(files[0]).toBe(sizes);
  expect(files[1]).toMatchObject({ name: 'one.webp', lastModified: 12, type: 'image/webp' });
  expect(files[2]).toMatchObject({ name: 'two.png', lastModified: 34, type: 'image/png' });
  expect(encode).toHaveBeenCalledTimes(4);
  expect(context.drawImage.mock.calls.map((call) => call[3])).toEqual([3600, 2400, 1800, 3600]);
  expect(release).toHaveBeenCalledTimes(2);
});

test('a browser that cannot convert an artwork photo can quarantine only an eligible small HEIC, never a receipt', async () => {
  const { image } = browserPhoto();
  const small = new File(['unsupported'], 'phone.HEIC', { type: 'image/heic' });
  image.decode.mockRejectedValue(new Error('no codec'));
  expect((await prepareArtwork([small]))[0]).toBe(small);
  await expect(prepareArtwork([small], false)).rejects.toThrow('no codec');
  vi.stubGlobal('createImageBitmap', undefined);
  await expect(receiptPixels(small)).rejects.toThrow('no codec');
  const huge = new File([new Uint8Array(2200000)], 'big.heif');
  await expect(prepareArtwork([huge])).rejects.toThrow('no codec');
  image.decode.mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(null));
  await expect(prepareArtwork([new File([huge], 'bad.jpg')])).rejects.toThrow('files_too_large');
  const csv = new File([new Uint8Array(1500000)], 'order.csv');
  expect(() => validateSelection([csv, csv], true)).toThrow('files_too_large');
});
