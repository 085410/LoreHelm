jest.mock('../../src/cloud/http', () => ({
  ...jest.requireActual('../../src/cloud/http'),
  cloudFetch: jest.fn(),
}));
import sharp from 'sharp';
import { cloudFetch } from '../../src/cloud/http';
import {
  allowedDocumentImage,
  documentImage,
  markdownTables,
  prepareDocument,
} from '../../src/cloud/document';

test('HTML parameter tables become text-only GFM without changing fenced code examples', () => {
  const body =
    '## Parameters\n\n<table><tbody><tr><td>Input</td><td>city&nbsp;(optional)</td></tr><tr><td>Output</td><td><script>secret()</script>location<img src="x" onerror="bad()"></td></tr></tbody></table>\n\n```html\n<table><tr><td>literal code</td></tr></table>\n```';
  const markdown = markdownTables(body);
  expect(markdown).toContain('| Input | city (optional) |');
  expect(markdown).toContain('| Output | location |');
  expect(markdown).not.toContain('secret()');
  expect(markdown).not.toContain('onerror');
  expect(markdown).toContain('```html\n<table><tr><td>literal code</td></tr></table>\n```');
});
test('unknown text grants never expose a README or its image references', () => {
  const output = prepareDocument(
    '@amap/amap-maps',
    'https://modelscope.cn/mcp/servers/%40amap/amap-maps',
    'Full unlicensed text',
  );
  expect(output.document.status).toBe('RIGHTS_UNCONFIRMED');
  expect(output.document.markdown).toBeUndefined();
  expect(output.assets).toEqual({});
  expect(prepareDocument('missing', 'https://modelscope.cn/', '').document.status).toBe('MISSING');
});
test('relative images resolve only against a verified document asset source; arbitrary hosts, SVG, query tokens and traversal are excluded', () => {
  const base = 'https://a.amap.com/lbs/static/img/doc/readme.md';
  expect(allowedDocumentImage('./diagram.png', base)).toBe(
    'https://a.amap.com/lbs/static/img/doc/diagram.png',
  );
  for (const prefix of ['studio-cover-pre', 'studio-cover-prod', 'mcp-server-cover']) {
    const logo = `https://resources.modelscope.cn/${prefix}/logo.png`;
    expect(allowedDocumentImage(logo, base)).toBe(logo);
  }
  for (const value of [
    'https://evil.example.com/a.png',
    'https://127.0.0.1/a.png',
    'https://resources.modelscope.cn/other/logo.png',
    'diagram.svg',
    'diagram.png?key=secret',
    '../../private.png',
  ])
    expect(allowedDocumentImage(value, base)).toBeUndefined();
});
test('image body is bounded, decoded and re-encoded; failed MIME and disguised HTML never reach the browser', async () => {
  const url = 'https://a.amap.com/lbs/static/img/doc/diagram.png';
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } })
    .png()
    .toBuffer();
  (cloudFetch as jest.Mock).mockResolvedValueOnce(
    new Response(png, { headers: { 'content-type': 'application/octet-stream' } }),
  );
  expect((await documentImage(url)).subarray(0, 8)).toEqual(png.subarray(0, 8));
  (cloudFetch as jest.Mock).mockResolvedValueOnce(
    new Response('<html/>', { headers: { 'content-type': 'image/png' } }),
  );
  await expect(documentImage(url)).rejects.toThrow('CLOUD_IMAGE_BLOCKED');
  (cloudFetch as jest.Mock).mockResolvedValueOnce(
    new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
  );
  await expect(documentImage(url)).rejects.toThrow('CLOUD_IMAGE_UNAVAILABLE');
  (cloudFetch as jest.Mock).mockResolvedValueOnce(
    new Response(new Uint8Array(4 * 1024 * 1024 + 1), { headers: { 'content-type': 'image/png' } }),
  );
  await expect(documentImage(url)).rejects.toThrow('CLOUD_IMAGE_TOO_LARGE');
  await expect(documentImage('https://evil.example.com/a.png')).rejects.toThrow(
    'CLOUD_IMAGE_BLOCKED',
  );
});

test('a verified grant preserves Markdown, safely converts HTML tables and indexes only approved relative images', () => {
  const source = 'https://a.amap.com/lbs/static/img/doc/readme.md';
  const output = prepareDocument(
    'synthetic-document-fixture',
    source,
    '# Service\n\n![Diagram](./diagram.png)\n\n<table><tr><td>Input</td><td>city</td></tr><tr><td>Output</td><td>value</td></tr></table>\n\n```json\n{"example":true}\n```',
    { license: 'Synthetic fixture permission', licenseUrl: 'https://example.com/fixture-license' },
  );
  expect(output.document.status).toBe('AVAILABLE');
  expect(output.document.markdown).toContain('| Input | city |');
  expect(output.document.markdown).toContain('```json');
  expect(output.document.images['https://a.amap.com/lbs/static/img/doc/diagram.png']).toMatch(
    /^[a-f0-9]{24}$/,
  );
  expect(Object.values(output.assets)).toEqual([
    'https://a.amap.com/lbs/static/img/doc/diagram.png',
  ]);
});
