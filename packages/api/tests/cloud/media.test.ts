import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import type { CallToolResult, ImageContent } from '@modelcontextprotocol/sdk/types.js';
import { collectCloudMedia } from '../../src/cloud/media';
import { cloudFetch } from '../../src/cloud/http';

jest.mock('../../src/cloud/http', () => ({
  ...jest.requireActual('../../src/cloud/http'),
  cloudFetch: jest.fn(),
}));
const fetchImage = jest.mocked(cloudFetch);
let png: Buffer;
const url = 'https://media.example.com/opaque-result';
const response = (bytes = png, headers: HeadersInit = { 'Content-Type': 'image/png' }) =>
  new Response(new Uint8Array(bytes), { status: 200, headers });
const image = (bytes = png): ImageContent => ({
  type: 'image',
  mimeType: 'image/png',
  data: bytes.toString('base64'),
});
const result = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] });

beforeAll(async () => {
  png = await sharp({ create: { width: 21, height: 13, channels: 3, background: '#518dd9' } })
    .png()
    .toBuffer();
});
beforeEach(() => fetchImage.mockReset());

test('real MCP raster bytes become attachments without base64 in model text', async () => {
  const upstream: CallToolResult = {
    content: [{ type: 'text', text: 'Generated chart.' }, image()],
  };
  const collected = await collectCloudMedia(upstream);
  expect(collected.images).toHaveLength(1);
  expect(collected.images[0].mimeType).toBe('image/png');
  expect(await sharp(Buffer.from(collected.images[0].data, 'base64')).metadata()).toMatchObject({
    width: 21,
    height: 13,
  });
  expect(JSON.stringify(collected.result)).not.toContain(png.toString('base64'));
  expect(collected.result.content).toContainEqual({ type: 'text', text: 'Generated chart.' });
  expect(JSON.stringify(collected.result)).toContain('native attachments are being processed');
  expect(collected.notices).toEqual([]);
  expect(fetchImage).not.toHaveBeenCalled();
  expect(upstream.content[1]).toEqual(image());
});

test('embedded blobs and same-MCP resource reads are validated and deduplicated', async () => {
  const readResource = jest.fn(async () => ({
    contents: [{ uri: 'chart://generated', mimeType: 'image/png', blob: png.toString('base64') }],
  }));
  const collected = await collectCloudMedia(
    {
      content: [
        {
          type: 'resource',
          resource: { uri: 'chart://inline', mimeType: 'image/png', blob: png.toString('base64') },
        },
        {
          type: 'resource_link',
          uri: 'chart://generated',
          name: 'chart.png',
          mimeType: 'image/png',
        },
      ],
    },
    { readResource },
  );
  expect(readResource).toHaveBeenCalledTimes(1);
  expect(readResource).toHaveBeenCalledWith('chart://generated', expect.any(AbortSignal));
  expect(fetchImage).not.toHaveBeenCalled();
  expect(collected.images).toHaveLength(1);
  expect(JSON.stringify(collected.result)).not.toContain(png.toString('base64'));
});

test.each([url, JSON.stringify(url), JSON.stringify([url])])(
  'bare URL without extension is collected: %s',
  async (text) => {
    fetchImage.mockResolvedValue(response());
    const collected = await collectCloudMedia(result(text));
    expect(collected.images).toHaveLength(1);
    expect(fetchImage).toHaveBeenCalledWith(url, {
      method: 'GET',
      headers: { Accept: expect.stringContaining('image/png') },
      signal: expect.any(AbortSignal),
    });
    expect(collected.result.content[0]).toEqual({ type: 'text', text });
  },
);

test('explicit image URLs in markdown and structured data share one download', async () => {
  fetchImage.mockResolvedValue(response());
  const collected = await collectCloudMedia({
    content: [{ type: 'text', text: `Chart: ![result](${url})` }],
    structuredContent: { imageUrl: url, image: { url, mimeType: 'image/png' }, rows: 7 },
  });
  expect(fetchImage).toHaveBeenCalledTimes(1);
  expect(collected.images).toHaveLength(1);
  expect(collected.result.structuredContent).toEqual({
    imageUrl: url,
    image: { url, mimeType: 'image/png' },
    rows: 7,
  });
});

test('ordinary links and documentation objects do not trigger image downloads', async () => {
  const upstream = {
    content: [
      {
        type: 'text' as const,
        text: `See [documentation](${url}) or https://docs.example.com/manual.`,
      },
    ],
    structuredContent: {
      title: 'Documentation',
      url: 'https://docs.example.com/manual',
      rows: [1, 2],
    },
  };
  const collected = await collectCloudMedia(upstream);
  expect(collected.result).toEqual(upstream);
  expect(fetchImage).not.toHaveBeenCalled();
  expect(collected.images).toEqual([]);
});

test('an MCP error never starts a media download or resource read', async () => {
  const readResource = jest.fn();
  const collected = await collectCloudMedia({ ...result(url), isError: true }, { readResource });
  expect(collected.result).toEqual({ ...result(url), isError: true });
  expect(collected.images).toEqual([]);
  expect(fetchImage).not.toHaveBeenCalled();
  expect(readResource).not.toHaveBeenCalled();
});

test('remote filesystem paths remain text and never become local reads or guessed downloads', async () => {
  const upstream = result(JSON.stringify({ success: true, outputPath: '/code/wordcloud.png' }));
  const collected = await collectCloudMedia(upstream);
  expect(collected.images).toEqual([]);
  expect(collected.result.content[0]).toEqual(upstream.content[0]);
  expect(collected.notices).toEqual(['CLOUD_MEDIA_REMOTE_PATH_ONLY']);
  expect(fetchImage).not.toHaveBeenCalled();
});

test.each([
  'https://127.0.0.1/private.png',
  'https://169.254.169.254/result.png',
  'https://example.com:444/image.png',
  'https://user:password@example.com/image.png',
])('unsafe URL never reaches cloudFetch: %s', async (value) => {
  const collected = await collectCloudMedia(result(value));
  expect(collected.notices).toEqual(['CLOUD_MEDIA_UNAVAILABLE']);
  expect(collected.images).toEqual([]);
  expect(fetchImage).not.toHaveBeenCalled();
});

test.each([
  ['text/html', Buffer.from('<html>not an image</html>')],
  ['image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
  ['image/png', Buffer.from('<html>forged MIME</html>')],
])('untrusted %s body cannot become an attachment', async (mime, bytes) => {
  fetchImage.mockResolvedValue(response(bytes, { 'Content-Type': mime }));
  const collected = await collectCloudMedia(result(url));
  expect(collected.images).toEqual([]);
  expect(collected.notices).toEqual(['CLOUD_MEDIA_UNSUPPORTED']);
  expect(collected.result.content[0]).toEqual(result(url).content[0]);
});

test('oversized advertised and streamed images are stopped independently', async () => {
  fetchImage.mockResolvedValueOnce(
    response(png, { 'Content-Type': 'image/png', 'Content-Length': String(6 * 1024 * 1024) }),
  );
  expect((await collectCloudMedia(result(url))).notices).toEqual(['CLOUD_MEDIA_LIMIT_EXCEEDED']);
  fetchImage.mockResolvedValueOnce(
    response(Buffer.alloc(5 * 1024 * 1024 + 1), { 'Content-Type': 'image/png' }),
  );
  expect((await collectCloudMedia(result(url))).notices).toEqual(['CLOUD_MEDIA_LIMIT_EXCEEDED']);
});

test('invalid and oversized inline data is stripped while the successful tool response remains successful', async () => {
  for (const data of ['not-base64!', 'A'.repeat(7 * 1024 * 1024)]) {
    const collected = await collectCloudMedia({
      content: [
        { type: 'text', text: 'Done' },
        { type: 'image', mimeType: 'image/png', data },
      ],
    });
    expect(collected.images).toEqual([]);
    expect(JSON.stringify(collected.result)).not.toContain(data);
    expect(collected.result.isError).toBeUndefined();
    expect(collected.notices.length).toBe(1);
  }
});

test('deep and wide binary metadata is stripped without truncating ordinary business records', async () => {
  const secret = `data:image/png;base64,${png.toString('base64')}`;
  let nested: object = { image: secret };
  for (let i = 0; i < 12; i++) nested = { nested };
  const wide = Object.fromEntries(
    Array.from({ length: 520 }, (_, i) => [String(i), i === 519 ? secret : 'plain']),
  );
  const collected = await collectCloudMedia({ content: [], structuredContent: { nested, wide } });
  expect(JSON.stringify(collected.result)).not.toContain(png.toString('base64'));
  expect(collected.images).toHaveLength(1);
  const records = Array.from({ length: 1000 }, (_, id) => ({
    id,
    weather: 'sunny',
    value: id / 10,
  }));
  const ordinary = { data: records, total: records.length, message: 'success' };
  const upstream = result(JSON.stringify(ordinary, null, 2));
  upstream.structuredContent = ordinary;
  const untouched = await collectCloudMedia(upstream);
  expect(untouched.result).toEqual(upstream);
  expect(untouched.notices).toEqual([]);
});

test('ordinary non-image resource links are not automatically read', async () => {
  const readResource = jest.fn();
  const collected = await collectCloudMedia(
    {
      content: [
        {
          type: 'resource_link',
          uri: 'data://report',
          name: 'news.json',
          mimeType: 'application/json',
        },
      ],
    },
    { readResource },
  );
  expect(readResource).not.toHaveBeenCalled();
  expect(collected.images).toEqual([]);
  expect(collected.notices).toEqual([]);
});

test('four image limit is enforced and duplicate URL bodies are one image', async () => {
  const bytes = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      sharp({
        create: { width: 10, height: 10, channels: 3, background: { r: i * 40, g: 50, b: 70 } },
      })
        .png()
        .toBuffer(),
    ),
  );
  const collected = await collectCloudMedia({ content: bytes.map((value) => image(value)) });
  expect(collected.images).toHaveLength(4);
  expect(collected.notices).toEqual(['CLOUD_MEDIA_LIMIT_EXCEEDED']);
  fetchImage.mockImplementation(async () => response());
  const duplicates = await collectCloudMedia({
    content: [{ type: 'text', text: `![one](${url}) ![two](https://media.example.com/second)` }],
  });
  expect(fetchImage).toHaveBeenCalledTimes(2);
  expect(duplicates.images).toHaveLength(1);
});

test('aggregate decoded image bytes stay within 12 MiB', async () => {
  const bytes = await Promise.all(
    Array.from({ length: 3 }, () =>
      sharp(randomBytes(1300 * 1200 * 3), { raw: { width: 1300, height: 1200, channels: 3 } })
        .png()
        .toBuffer(),
    ),
  );
  expect(bytes.every((value) => value.length < 5 * 1024 * 1024)).toBe(true);
  const collected = await collectCloudMedia({ content: bytes.map((value) => image(value)) });
  expect(collected.images).toHaveLength(2);
  expect(collected.notices).toEqual(['CLOUD_MEDIA_LIMIT_EXCEEDED']);
});

test('caller cancellation bounds a resource reader that does not settle', async () => {
  const controller = new AbortController();
  const readResource = jest.fn(() => new Promise<never>(() => {}));
  const pending = collectCloudMedia(
    {
      content: [
        {
          type: 'resource_link',
          uri: 'chart://pending',
          name: 'pending.png',
          mimeType: 'image/png',
        },
      ],
    },
    { readResource, signal: controller.signal },
  );
  controller.abort();
  const collected = await pending;
  expect(collected.images).toEqual([]);
  expect(collected.notices).toEqual(['CLOUD_MEDIA_UNAVAILABLE']);
});
