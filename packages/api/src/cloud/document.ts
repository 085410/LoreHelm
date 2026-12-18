import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { fromMarkdown } from 'mdast-util-from-markdown';
import sharp from 'sharp';
import type { CloudDocument } from '@lorehelm/data-provider';
import { cloudFetch, publicCloudUrl } from './http';
import { CloudError } from './errors';

/** Explicitly verified publisher grants belong here; a package license is not a grant for another README. */
const documentGrants: Readonly<Record<string, { license: string; licenseUrl: string }>> = {};
export function documentGrant(
  upstreamId: string,
): { license: string; licenseUrl: string } | undefined {
  return documentGrants[upstreamId];
}

export function allowedDocumentImage(value: string, base: string): string | undefined {
  try {
    const url = publicCloudUrl(new URL(value, base).href);
    if (url.search || !/\.(?:png|jpe?g|webp)$/i.test(url.pathname)) return;
    if (
      (url.hostname === 'resources.modelscope.cn' &&
        ['/studio-cover-pre/', '/studio-cover-prod/', '/mcp-server-cover/'].some((prefix) =>
          url.pathname.startsWith(prefix),
        )) ||
      (url.hostname === 'a.amap.com' && url.pathname.startsWith('/lbs/static/img/doc/'))
    )
      return url.href;
  } catch {
    /* An image is optional. Never expand the outbound boundary for it. */
  }
}

/** Preserve table text without ever interpreting publisher HTML in a browser. */
export function markdownTables(body: string): string {
  const tables: { start: number; end: number; value: string }[] = [];
  for (const node of fromMarkdown(body).children) {
    if (
      node.type === 'html' &&
      /^<table\b/i.test(node.value) &&
      node.position?.start.offset != null &&
      node.position.end.offset != null
    )
      tables.push({
        start: node.position.start.offset,
        end: node.position.end.offset,
        value: node.value,
      });
  }
  for (const table of tables.reverse()) {
    const html = table.value;
    const converted = (() => {
      const $ = load(html);
      $('script,style,iframe,object,embed').remove();
      const rows: string[][] = [];
      $('tr')
        .slice(0, 200)
        .each((_index, row) => {
          const cells: string[] = [];
          $(row)
            .children('th,td')
            .slice(0, 20)
            .each((_cellIndex, cell) => {
              cells.push($(cell).text().replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim());
            });
          if (cells.length) rows.push(cells);
        });
      if (!rows.length) return '';
      const columns = Math.max(...rows.map((row) => row.length));
      const line = (row: string[]) =>
        '| ' + Array.from({ length: columns }, (_, i) => row[i] ?? '').join(' | ') + ' |';
      return (
        '\n\n' +
        [line(rows[0]), line(Array(columns).fill('---')), ...rows.slice(1).map(line)].join('\n') +
        '\n\n'
      );
    })();
    body = body.slice(0, table.start) + converted + body.slice(table.end);
  }
  return body;
}

export function prepareDocument(
  upstreamId: string,
  sourceUrl: string,
  body?: string,
  verifiedGrant = documentGrant(upstreamId),
): { document: CloudDocument; assets: Record<string, string> } {
  const document: CloudDocument = {
    status: body ? 'RIGHTS_UNCONFIRMED' : 'MISSING',
    sourceUrl,
    fetchedAt: new Date().toISOString(),
    method: 'MODELSCOPE_DETAIL_GET',
    images: {},
  };
  const grant = verifiedGrant;
  if (!body || !grant) return { document, assets: {} };
  if (Buffer.byteLength(body) > 256 * 1024) throw new CloudError('CLOUD_DOCUMENT_TOO_LARGE');
  const markdown = markdownTables(body);
  const assets: Record<string, string> = {};
  type Node = { type: string; url?: string; children?: Node[] };
  const visit = (node: Node) => {
    if (
      (node.type === 'image' || node.type === 'definition') &&
      node.url &&
      Object.keys(assets).length < 32
    ) {
      const url = allowedDocumentImage(node.url, sourceUrl);
      if (url) {
        const key = createHash('sha256').update(url).digest('hex').slice(0, 24);
        assets[key] = url;
        document.images[url] = key;
      }
    }
    node.children?.forEach(visit);
  };
  visit(fromMarkdown(markdown));
  return { document: { ...document, ...grant, status: 'AVAILABLE', markdown }, assets };
}

export async function documentImage(
  url: string,
  signal?: AbortSignal,
  icon = false,
): Promise<Buffer> {
  if (allowedDocumentImage(url, url) !== url) throw new CloudError('CLOUD_IMAGE_BLOCKED', 404);
  const response = await cloudFetch(url, {
    signal: AbortSignal.any([
      AbortSignal.timeout(icon ? 5_000 : 15_000),
      ...(signal ? [signal] : []),
    ]),
  });
  if (
    !response.ok ||
    !/^(?:image\/(?:png|jpeg|webp)|application\/octet-stream)(?:;|$)/i.test(
      response.headers.get('content-type') ?? '',
    )
  ) {
    await response.body?.cancel();
    throw new CloudError('CLOUD_IMAGE_UNAVAILABLE', 404);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new CloudError('CLOUD_IMAGE_UNAVAILABLE', 404);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > 4 * 1024 * 1024) throw new CloudError('CLOUD_IMAGE_TOO_LARGE', 413);
      chunks.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const body = Buffer.concat(chunks);
  const png = body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = body[0] === 255 && body[1] === 216 && body[2] === 255;
  const webp =
    body.subarray(0, 4).toString() === 'RIFF' && body.subarray(8, 12).toString() === 'WEBP';
  if (!png && !jpeg && !webp) throw new CloudError('CLOUD_IMAGE_BLOCKED', 404);
  try {
    const image = sharp(body, { limitInputPixels: 16_000_000, animated: false });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > 16_000_000)
      throw new Error('dimensions');
    if (icon) image.resize({ width: 128, height: 128, fit: 'inside', withoutEnlargement: true });
    const output = await image.png().toBuffer();
    if (output.length > 8 * 1024 * 1024) throw new Error('output size');
    return output;
  } catch {
    throw new CloudError('CLOUD_IMAGE_BLOCKED', 404);
  }
}
