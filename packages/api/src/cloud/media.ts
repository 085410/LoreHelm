import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type {
  CallToolResult,
  ImageContent,
  ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js';
import { cloudFetch, publicCloudUrl } from './http';

export type CloudMediaOptions = {
  signal?: AbortSignal;
  readResource?: (uri: string, signal?: AbortSignal) => Promise<ReadResourceResult>;
};
type Candidate = { kind: 'url' | 'base64' | 'resource'; value: string };
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const IMAGE_BYTES = 5 * 1024 * 1024;
const TOTAL_BYTES = 12 * 1024 * 1024;
const IMAGE_COUNT = 4;
const MAX_CANDIDATES = 12;
const MIME = /^image\/(?:png|jpe?g|gif|webp)$/i;
const EXTENSION = /\.(?:png|jpe?g|gif|webp)(?:[?#]|$)/i;
const IMAGE_KEY = /^(?:images?|image_?urls?|image_?uris?|pictures?|thumbnails?)$/i;
const OMITTED = '[MCP image data omitted from model text]';

class MediaFailure extends Error {
  constructor(
    readonly code:
      | 'CLOUD_MEDIA_UNAVAILABLE'
      | 'CLOUD_MEDIA_LIMIT_EXCEEDED'
      | 'CLOUD_MEDIA_UNSUPPORTED',
  ) {
    super(code);
  }
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new MediaFailure('CLOUD_MEDIA_UNAVAILABLE'));
    signal.addEventListener('abort', cancel, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    if (signal.aborted) cancel();
  });
}

function decode(value: string): Buffer {
  if (value.length > Math.ceil((IMAGE_BYTES * 4) / 3) + 4096)
    throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
  const data = value.replace(/\s/g, '');
  if (!data || data.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
    throw new MediaFailure('CLOUD_MEDIA_UNSUPPORTED');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > IMAGE_BYTES) throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
  return bytes;
}

async function download(value: string, signal: AbortSignal): Promise<Buffer> {
  const url = publicCloudUrl(value);
  const response = await abortable(
    cloudFetch(url.href, {
      method: 'GET',
      headers: { Accept: 'image/png, image/jpeg, image/webp, image/gif, application/octet-stream' },
      signal,
    }),
    signal,
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new MediaFailure('CLOUD_MEDIA_UNAVAILABLE');
  }
  const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim();
  if (mime && !MIME.test(mime) && mime !== 'application/octet-stream') {
    await response.body?.cancel();
    throw new MediaFailure('CLOUD_MEDIA_UNSUPPORTED');
  }
  if (Number(response.headers.get('content-length')) > IMAGE_BYTES) {
    await response.body?.cancel();
    throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new MediaFailure('CLOUD_MEDIA_UNAVAILABLE');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await abortable(reader.read(), signal);
      if (item.done) break;
      size += item.value.byteLength;
      if (size > IMAGE_BYTES) throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
      chunks.push(item.value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks);
}

async function validate(bytes: Buffer, signal: AbortSignal): Promise<ImageContent> {
  if (bytes.length > IMAGE_BYTES) throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const gif = /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'));
  const webp =
    bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
  if (!png && !jpeg && !gif && !webp) throw new MediaFailure('CLOUD_MEDIA_UNSUPPORTED');
  let image: sharp.Sharp | undefined;
  const cancel = () => image?.destroy();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    image = sharp(bytes, { limitInputPixels: 16_000_000, animated: false }).timeout({
      seconds: 15,
    });
    const metadata = await abortable(image.metadata(), signal);
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > 16_000_000)
      throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
    const output = await abortable(image.rotate().png().toBuffer(), signal);
    if (output.length > IMAGE_BYTES) throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
    return { type: 'image', mimeType: 'image/png', data: output.toString('base64') };
  } catch (error) {
    if (error instanceof MediaFailure) throw error;
    if (error instanceof Error && /pixel limit/i.test(error.message))
      throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
    throw new MediaFailure('CLOUD_MEDIA_UNSUPPORTED');
  } finally {
    signal.removeEventListener('abort', cancel);
    image?.destroy();
  }
}

/** Collects only bytes explicitly returned or linked by this call; remote paths are never local files. */
export async function collectCloudMedia(
  result: CallToolResult,
  options: CloudMediaOptions = {},
): Promise<{ result: CallToolResult; images: ImageContent[]; notices: string[] }> {
  const signal = AbortSignal.any([
    AbortSignal.timeout(20_000),
    ...(options.signal ? [options.signal] : []),
  ]);
  const images: ImageContent[] = [];
  const notices = new Set<string>();
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  const imageDigests = new Set<string>();
  let total = 0;
  const add = (kind: Candidate['kind'], value: string) => {
    if (result.isError) return;
    let key = value;
    if (kind === 'url') {
      try {
        key = publicCloudUrl(value).href;
      } catch {
        notices.add('CLOUD_MEDIA_UNAVAILABLE');
        return;
      }
    }
    const identity = kind + ':' + createHash('sha256').update(key).digest('hex');
    if (seen.has(identity)) return;
    seen.add(identity);
    if (candidates.length >= MAX_CANDIDATES) {
      notices.add('CLOUD_MEDIA_LIMIT_EXCEEDED');
      return;
    }
    candidates.push({ kind, value: key });
  };
  const dataImage = (value: string): string =>
    value.replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\r\n]+/gi, (data) => {
      add('base64', data.slice(data.indexOf(',') + 1));
      return OMITTED;
    });
  const remotePath = (value: string) => {
    if (/(?:^|[\s"'(:])\/(?!\/)[^\s"'<>]*\.(?:png|jpe?g|webp|gif)(?:$|[\s"'),])/i.test(value))
      notices.add('CLOUD_MEDIA_REMOTE_PATH_ONLY');
  };
  const standalone = (value: string) => {
    let trimmed = value.trim();
    if (trimmed.startsWith('"')) {
      try {
        const parsed: Json = JSON.parse(trimmed);
        if (typeof parsed === 'string') trimmed = parsed;
      } catch {
        /* This is ordinary upstream text. */
      }
    }
    if (/^https:\/\/[^\s<>"']+$/i.test(trimmed)) add('url', trimmed);
  };
  const structured = (value: Json): Json => {
    const holder: { value: Json } = { value: null };
    const pending: Array<{ value: Json; target: object; key: string; label: string }> = [
      { value, target: holder, key: 'value', label: '' },
    ];
    while (pending.length) {
      const item = pending.pop()!;
      const value = item.value;
      if (typeof value === 'string') {
        const safe = dataImage(value);
        remotePath(safe);
        if (safe === value && IMAGE_KEY.test(item.label) && /^https:\/\//i.test(value))
          add('url', value);
        Reflect.set(item.target, item.key, safe);
        continue;
      }
      if (!value || typeof value !== 'object') {
        Reflect.set(item.target, item.key, value);
        continue;
      }
      const array = Array.isArray(value);
      const entries = Object.entries(value);
      const copy: Json[] | { [key: string]: Json } = array
        ? new Array<Json>(value.length)
        : Object.create(null);
      Reflect.set(item.target, item.key, copy);
      let blob: Json | undefined;
      let binaryImage = false;
      if (array) {
        if (value.length === 1 && typeof value[0] === 'string') standalone(value[0]);
      } else {
        const mime = value.mimeType ?? value.mime_type ?? value.contentType ?? value.content_type;
        binaryImage = (typeof mime === 'string' && MIME.test(mime)) || value.type === 'image';
        blob = value.blob ?? (value.type === 'image' ? value.data : undefined);
        if (binaryImage && typeof blob === 'string') add('base64', blob);
        const url = value.url ?? value.uri;
        if (
          typeof url === 'string' &&
          /^https:\/\//i.test(url) &&
          (binaryImage || EXTENSION.test(url) || entries.length === 1)
        )
          add('url', url);
      }
      for (let index = entries.length - 1; index >= 0; index--) {
        const [key, entry] = entries[index];
        if (binaryImage && entry === blob && typeof entry === 'string') {
          Reflect.set(copy, key, OMITTED);
          continue;
        }
        pending.push({ value: entry, target: copy, key, label: array ? item.label : key });
      }
    }
    return holder.value;
  };
  const text = (value: string): string => {
    if (['[', '{', '"'].includes(value.trimStart()[0])) {
      try {
        const parsed = JSON.parse(value) as Json;
        const inspected = structured(parsed);
        if (typeof parsed === 'string') standalone(parsed);
        return JSON.stringify(parsed) === JSON.stringify(inspected)
          ? value
          : JSON.stringify(inspected);
      } catch {
        /* Plain upstream text remains intact. */
      }
    }
    const safe = dataImage(value);
    standalone(safe);
    remotePath(safe);
    for (const match of safe.matchAll(/!\[[^\]]*\]\((https:\/\/[^\s)]+)(?:\s+["'][^"']*["'])?\)/gi))
      add('url', match[1]);
    return safe;
  };
  const content: CallToolResult['content'] = result.content.map((part) => {
    if (part.type === 'text') return { ...part, text: text(part.text) };
    if (part.type === 'image') {
      if (/^https:\/\//i.test(part.data)) add('url', part.data);
      else add('base64', part.data);
      return { type: 'text', text: OMITTED };
    }
    if (part.type === 'resource') {
      if ('blob' in part.resource) {
        add('base64', part.resource.blob);
        return { type: 'text', text: OMITTED };
      }
      return { type: 'text', text: text(part.resource.text) };
    }
    if (part.type === 'resource_link') {
      if (MIME.test(part.mimeType ?? '') || EXTENSION.test(part.uri) || EXTENSION.test(part.name)) {
        if (options.readResource) add('resource', part.uri);
        else if (/^https:\/\//i.test(part.uri)) add('url', part.uri);
        else notices.add('CLOUD_MEDIA_UNAVAILABLE');
      }
      return { type: 'text', text: `MCP resource: ${part.name} (${part.uri})` };
    }
    notices.add('CLOUD_MEDIA_UNSUPPORTED');
    return { type: 'text', text: '[Unsupported MCP media omitted]' };
  });
  const structuredContent = result.structuredContent
    ? (structured(result.structuredContent as Json) as CallToolResult['structuredContent'])
    : undefined;
  const meta = result._meta
    ? (structured(result._meta as Json) as CallToolResult['_meta'])
    : undefined;
  for (let index = 0; index < candidates.length && !result.isError; index++) {
    if (images.length >= IMAGE_COUNT) {
      notices.add('CLOUD_MEDIA_LIMIT_EXCEEDED');
      break;
    }
    if (signal.aborted) {
      notices.add('CLOUD_MEDIA_UNAVAILABLE');
      break;
    }
    const candidate = candidates[index];
    try {
      if (candidate.kind === 'resource') {
        const resource = await abortable(options.readResource!(candidate.value, signal), signal);
        for (const item of resource.contents) {
          if ('blob' in item) add('base64', item.blob);
          else content.push({ type: 'text', text: text(item.text) });
        }
        continue;
      }
      const bytes =
        candidate.kind === 'url'
          ? await download(candidate.value, signal)
          : decode(candidate.value);
      if (total + bytes.length > TOTAL_BYTES) throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
      const image = await validate(bytes, signal);
      const digest = createHash('sha256').update(image.data).digest('hex');
      if (imageDigests.has(digest)) continue;
      const imageBytes = Buffer.byteLength(image.data, 'base64');
      if (total + imageBytes > TOTAL_BYTES) throw new MediaFailure('CLOUD_MEDIA_LIMIT_EXCEEDED');
      total += Math.max(bytes.length, imageBytes);
      imageDigests.add(digest);
      images.push(image);
    } catch (error) {
      notices.add(error instanceof MediaFailure ? error.code : 'CLOUD_MEDIA_UNAVAILABLE');
    }
  }
  if (images.length) {
    notices.delete('CLOUD_MEDIA_REMOTE_PATH_ONLY');
    content.push({
      type: 'text',
      text: `LoreHelm received ${images.length} image(s); native attachments are being processed. This is not yet confirmation of successful attachment persistence.`,
    });
  }
  if (notices.has('CLOUD_MEDIA_REMOTE_PATH_ONLY'))
    content.push({
      type: 'text',
      text: 'The returned filesystem image path belongs to the remote MCP server. No image bytes or accessible download URL were received for that path; it is not a local LoreHelm file.',
    });
  return {
    result: {
      ...result,
      content,
      ...(structuredContent ? { structuredContent } : {}),
      ...(meta ? { _meta: meta } : {}),
    },
    images,
    notices: [...notices],
  };
}
