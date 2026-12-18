import { getTenantId, getUserId, SYSTEM_TENANT_ID } from '@lorehelm/data-schemas';
import type { GenerationJob } from '~/types';

type GenerationPersistenceContext = Readonly<{
  tenantId: string;
  userId: string;
  generation: Readonly<{
    streamId: string;
    createdAt: number;
    conversationId: string;
    responseMessageId?: string;
  }>;
}>;

/** Server-only identity captured during authenticated generation job creation. */
export function createGenerationPersistenceContext(
  job: GenerationJob,
): GenerationPersistenceContext {
  const { tenantId, userId, conversationId } = job.metadata;
  if (
    !tenantId ||
    tenantId === SYSTEM_TENANT_ID ||
    !userId ||
    !conversationId ||
    tenantId !== getTenantId() ||
    (getUserId() != null && userId !== getUserId())
  ) {
    throw new Error('Generation persistence requires authenticated tenant and user context');
  }
  return Object.freeze({
    tenantId,
    userId,
    generation: Object.freeze({
      streamId: job.streamId,
      createdAt: job.createdAt,
      conversationId,
    }),
  });
}

/** Bind the actual response ID assigned by the server client before generation starts. */
export function bindGenerationResponseIdentity(
  context: GenerationPersistenceContext,
  responseMessageId: string,
): GenerationPersistenceContext {
  if (!responseMessageId || typeof responseMessageId !== 'string') {
    throw new Error('Generation response message identity is required');
  }
  return Object.freeze({
    ...context,
    generation: Object.freeze({ ...context.generation, responseMessageId }),
  });
}
