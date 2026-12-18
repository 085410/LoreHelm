import { createHash } from 'node:crypto';
import type { EmbeddingProfileProvider } from '~/types/embeddingProfile';

export const EMBEDDING_PROFILE_FINGERPRINT_VERSION = 'embedding-profile-v1';

export type EmbeddingFingerprintInput = {
  provider: EmbeddingProfileProvider;
  baseUrl: string;
  model: string;
  dimensions?: number | null;
};

export function normalizeEmbeddingProfileBaseUrl(value: string): string {
  const input = value.trim();
  let url: URL;

  try {
    url = new URL(input);
  } catch {
    throw new Error('baseUrl must be a valid URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('baseUrl must use http or https');
  }
  if (url.username || url.password) {
    throw new Error('baseUrl must not contain user information');
  }
  if (url.search || url.hash) {
    throw new Error('baseUrl must not contain a query string or fragment');
  }

  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

export function computeEmbeddingFingerprint(input: EmbeddingFingerprintInput): string {
  const canonical = [
    EMBEDDING_PROFILE_FINGERPRINT_VERSION,
    input.provider,
    normalizeEmbeddingProfileBaseUrl(input.baseUrl),
    input.model.trim(),
    input.dimensions ?? null,
  ];

  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
