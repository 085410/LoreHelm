import type { RemoteKnowledgeConfig } from './config';
import { RemoteKnowledgeError } from './config';

const references =
  /\b(?:resource:\/\/[\dA-Za-z_-]+|(?:storage:\/\/[\dA-Za-z_-]+\/)?(?:local|minio|s3|cos|tos|oss|obs|ks3):\/\/[^\s)\]>"']+)/g;

export function remoteWikiHasReference(content: string, reference: string): boolean {
  return [...content.matchAll(references)].some((match) => match[0] === reference);
}

export function remoteWikiAssetPath(
  original: string,
  rendered: string,
  reference: string,
  config: Pick<RemoteKnowledgeConfig, 'baseUrl' | 'publicUrl'>,
): string {
  const start = rendered.indexOf('<content>\n');
  const end = rendered.lastIndexOf('\n</content>');
  if (start < 0 || end <= start) {
    throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
  }
  const body = rendered.slice(start + '<content>\n'.length, end);
  let originalOffset = 0;
  let renderedOffset = 0;
  let resolved: string | undefined;
  for (const match of original.matchAll(references)) {
    const text = original.slice(originalOffset, match.index);
    if (!body.startsWith(text, renderedOffset)) {
      throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
    }
    renderedOffset += text.length;
    const token = /^[^\s)\]>"']+/.exec(body.slice(renderedOffset))?.[0];
    if (!token) throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
    if (match[0] === reference) resolved = token;
    originalOffset = match.index + match[0].length;
    renderedOffset += token.length;
  }
  if (!resolved || body.slice(renderedOffset) !== original.slice(originalOffset)) {
    throw new RemoteKnowledgeError(404, 'REMOTE_KNOWLEDGE_ASSET_NOT_FOUND');
  }
  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
  }
  if (
    ![new URL(config.baseUrl).origin, new URL(config.publicUrl).origin].includes(url.origin) ||
    !/^\/r\/[\dA-Za-z_-]{16,256}$/.test(url.pathname) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
  }
  return url.pathname;
}

export function createRemoteWikiResourceCache() {
  const entries = new Map<string, { expiresAt: number; promise: Promise<string> }>();
  return async (key: string, read: () => Promise<string>): Promise<string> => {
    const now = Date.now();
    for (const [entryKey, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(entryKey);
    }
    const current = entries.get(key);
    if (current) return current.promise;
    while (entries.size >= 64) {
      const first = entries.keys().next().value;
      if (first) entries.delete(first);
    }
    const promise = read()
      .then((text) => {
        if (text.length > 256 * 1024) {
          throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
        }
        return text;
      })
      .catch((error: Error) => {
        if (entries.get(key)?.promise === promise) entries.delete(key);
        throw error;
      });
    entries.set(key, { expiresAt: now + 45_000, promise });
    return promise;
  };
}
