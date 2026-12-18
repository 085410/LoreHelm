import { setTimeout as delay } from 'node:timers/promises';

export const KNOWLEDGE_EMBEDDING_BATCH_SIZE = 20;
export const KNOWLEDGE_EMBEDDING_MAX_ATTEMPTS = 4;
export type EmbeddingRetryError = Error & {
  code?: string;
  httpStatus?: number;
  retryAfterSeconds?: number;
};

export function embeddingRetryDelay(
  error: EmbeddingRetryError,
  attempt: number,
  random = Math.random,
): number | null {
  if (attempt >= KNOWLEDGE_EMBEDDING_MAX_ATTEMPTS - 1) return null;
  if (
    error.code !== 'EMBEDDING_RATE_LIMITED' &&
    !(error.httpStatus === 429 && (!error.code || error.code === 'RAG_REQUEST_FAILED'))
  )
    return null;
  const backoff = 1000 * 2 ** attempt + Math.floor(random() * 500);
  return Math.max(backoff, Math.min(300, Math.max(0, error.retryAfterSeconds ?? 0)) * 1000);
}

export async function retryKnowledgeEmbedding<T>(
  operation: () => Promise<T>,
  onRetry: () => Promise<void>,
  wait: (ms: number) => Promise<void> = delay,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const milliseconds = embeddingRetryDelay(error, attempt);
      if (milliseconds === null) throw error;
      await onRetry();
      await wait(milliseconds);
    }
  }
}
