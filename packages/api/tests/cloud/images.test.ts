jest.mock('../../src/cloud/http', () => ({
  ...jest.requireActual('../../src/cloud/http'),
  cloudFetch: jest.fn(),
}));
import sharp from 'sharp';
import { CloudImages } from '../../src/cloud/images';
import { cloudFetch } from '../../src/cloud/http';
import { documentImage } from '../../src/cloud/document';
import { CloudError } from '../../src/cloud/errors';

let png: Buffer;
const url = (n: number) => `https://resources.modelscope.cn/studio-cover-pre/${n}.png`;
beforeAll(async () => {
  png = await sharp({ create: { width: 512, height: 256, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
});
beforeEach(() => {
  jest.restoreAllMocks();
  (cloudFetch as jest.Mock).mockReset();
  (cloudFetch as jest.Mock).mockImplementation(
    async () => new Response(png, { headers: { 'content-type': 'image/png' } }),
  );
});

test('five 20-card pages retain their icons on revisit, with one sanitized upstream read per source', async () => {
  const images = new CloudImages();
  for (let page = 0; page < 5; page++)
    await Promise.all(Array.from({ length: 20 }, (_, i) => images.get(url(page * 20 + i), true)));
  expect(cloudFetch).toHaveBeenCalledTimes(100);
  await Promise.all(Array.from({ length: 100 }, (_, i) => images.get(url(i), true)));
  expect(cloudFetch).toHaveBeenCalledTimes(100);
});

test('icons are downscaled while README images preserve their dimensions and separate cache representation', async () => {
  const images = new CloudImages();
  const icon = await images.get(url(1), true);
  const document = await images.get(url(1), false);
  expect(await sharp(icon).metadata()).toMatchObject({ width: 128, height: 64 });
  expect(await sharp(document).metadata()).toMatchObject({ width: 512, height: 256 });
  expect(icon.length).toBeLessThan(document.length);
  expect(cloudFetch).toHaveBeenCalledTimes(2);
});

test('concurrent readers share one fetch, and cancelling one reader never cancels another', async () => {
  const images = new CloudImages();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  (cloudFetch as jest.Mock).mockImplementation(async () => {
    await gate;
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  });
  const abort = new AbortController();
  const one = images.get(url(1), true, abort.signal);
  const two = images.get(url(1), true);
  const cancelled = expect(one).rejects.toMatchObject({ code: 'CLOUD_CANCELLED' });
  abort.abort();
  await cancelled;
  release();
  expect(await two).toBeInstanceOf(Buffer);
  expect(cloudFetch).toHaveBeenCalledTimes(1);
  await images.get(url(1), true);
  expect(cloudFetch).toHaveBeenCalledTimes(1);
});

test('six image downloads at most run concurrently; request overflow is bounded', async () => {
  const images = new CloudImages();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let active = 0;
  let peak = 0;
  (cloudFetch as jest.Mock).mockImplementation(async () => {
    active++;
    peak = Math.max(peak, active);
    await gate;
    active--;
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  });
  const pending = Array.from({ length: 128 }, (_, i) => images.get(url(i), true));
  expect(cloudFetch).toHaveBeenCalledTimes(6);
  await expect(images.get(url(129), true)).rejects.toMatchObject({ code: 'CLOUD_IMAGE_BUSY' });
  release();
  await Promise.all(pending);
  expect(peak).toBe(6);
});

test('recent failures are briefly cached and retried after expiry instead of repeated on every mount', async () => {
  const images = new CloudImages();
  const start = Date.now();
  const now = jest.spyOn(Date, 'now').mockReturnValue(start);
  (cloudFetch as jest.Mock).mockResolvedValueOnce(new Response('', { status: 404 }));
  await expect(images.get(url(1), true)).rejects.toMatchObject({ code: 'CLOUD_IMAGE_UNAVAILABLE' });
  await expect(images.get(url(1), true)).rejects.toMatchObject({ code: 'CLOUD_IMAGE_UNAVAILABLE' });
  expect(cloudFetch).toHaveBeenCalledTimes(1);
  now.mockReturnValue(start + 31_000);
  expect(await images.get(url(1), true)).toBeInstanceOf(Buffer);
  expect(cloudFetch).toHaveBeenCalledTimes(2);
  now.mockRestore();
});

test('an upstream image timeout is an unavailable image, not a cancellation by another viewer', async () => {
  (cloudFetch as jest.Mock).mockRejectedValueOnce(new CloudError('CLOUD_CANCELLED', 503));
  const images = new CloudImages();
  await expect(images.get(url(1), true)).rejects.toMatchObject({
    code: 'CLOUD_IMAGE_UNAVAILABLE',
    statusCode: 504,
  });
  await expect(images.get(url(1), true)).rejects.toMatchObject({ code: 'CLOUD_IMAGE_UNAVAILABLE' });
  expect(cloudFetch).toHaveBeenCalledTimes(1);
});

test('bounded LRU evicts old icons, retains recently viewed icons, and expires successful images', async () => {
  const images = new CloudImages();
  const start = Date.now();
  const now = jest.spyOn(Date, 'now').mockReturnValue(start);
  for (let i = 0; i < 256; i++) await images.get(url(i), true);
  await images.get(url(0), true);
  await images.get(url(256), true);
  expect(cloudFetch).toHaveBeenCalledTimes(257);
  await images.get(url(0), true);
  expect(cloudFetch).toHaveBeenCalledTimes(257);
  await images.get(url(1), true);
  expect(cloudFetch).toHaveBeenCalledTimes(258);
  now.mockReturnValue(start + 3600_001);
  await images.get(url(0), true);
  expect(cloudFetch).toHaveBeenCalledTimes(259);
  now.mockRestore();
});

test('cache optimization never permits arbitrary URLs or treats SVG and HTML as icons', async () => {
  const images = new CloudImages();
  await expect(images.get('https://evil.example.com/icon.png', true)).rejects.toThrow(
    'CLOUD_IMAGE_BLOCKED',
  );
  expect(cloudFetch).not.toHaveBeenCalled();
  (cloudFetch as jest.Mock).mockResolvedValueOnce(
    new Response('<html/>', { headers: { 'content-type': 'image/png' } }),
  );
  await expect(documentImage(url(1), undefined, true)).rejects.toThrow('CLOUD_IMAGE_BLOCKED');
});
