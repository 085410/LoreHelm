import { createHash } from 'crypto';
import jwt from 'jsonwebtoken';
import { resolveRequestTenantId } from '~/middleware/tenant';

type RagRequest = {
  tenantId?: string;
  user?: { tenantId?: string; id?: string; _id?: { toString(): string } } | null;
};

export interface RagTenantContext {
  tenantId: string;
  subjectUserId: string;
  ragOwnerId: string;
  createJwt(claims?: RagJwtClaims): string;
  deriveFileId(fileId: string): string;
  deriveEntityId(entityType: string, entityId: string): string;
  fileIdForRecord(file: { file_id: string; tenantId?: string }): string;
}

export type RagEmbeddingClaims = {
  embedding_profile_id: string;
  embedding_fingerprint: string;
};

export type RagKnowledgeBaseOperation = 'INDEX' | 'QUERY';

export type RagKnowledgeBaseClaims = {
  knowledge_base_id: string;
  knowledge_base_operation: RagKnowledgeBaseOperation;
};

export type RagJwtClaims = Partial<RagEmbeddingClaims & RagKnowledgeBaseClaims>;

function required(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
    throw new Error('RAG scope required');
  }
  return value;
}

function derive(kind: 'owner' | 'file' | 'entity', parts: string[]): string {
  // Persisted wire contract: changing this version/tuple changes upload/query/delete identities.
  const input = [`lorehelm-rag-${kind}-v1`, ...parts.map(required)];
  return `rt_${kind}_${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`;
}

export function deriveRagOwnerId({
  tenantId,
  principalType,
  principalId,
}: {
  tenantId: string;
  principalType: string;
  principalId: string;
}): string {
  return derive('owner', [tenantId, principalType, principalId]);
}

export function deriveRagFileId({
  tenantId,
  fileId,
}: {
  tenantId: string;
  fileId: string;
}): string {
  return derive('file', [tenantId, fileId]);
}

export function deriveRagEntityId({
  tenantId,
  entityType,
  entityId,
}: {
  tenantId: string;
  entityType: string;
  entityId: string;
}): string {
  return derive('entity', [tenantId, entityType, entityId]);
}

export function createRagTenantContext({
  tenantId,
  userId,
  subjectUserId = userId,
}: {
  tenantId: string;
  /** Stable vector/file owner used by Python tenant scoping. */
  userId: string;
  /** Authenticated actor. Differs from userId only for TENANT_SHARED KB operations. */
  subjectUserId?: string;
}): RagTenantContext {
  const ragOwnerId = deriveRagOwnerId({ tenantId, principalType: 'USER', principalId: userId });
  return {
    tenantId,
    subjectUserId,
    ragOwnerId,
    // Deploy together with the LoreHelm-owned RAG runtime's strict audience validation.
    createJwt: (inputClaims) => {
      const hasEmbeddingClaims =
        inputClaims?.embedding_profile_id !== undefined ||
        inputClaims?.embedding_fingerprint !== undefined;
      const hasKnowledgeClaims =
        inputClaims?.knowledge_base_id !== undefined ||
        inputClaims?.knowledge_base_operation !== undefined;
      if (
        hasEmbeddingClaims &&
        (!inputClaims?.embedding_profile_id || !inputClaims.embedding_fingerprint)
      ) {
        throw new Error('RAG embedding claims must be paired');
      }
      if (
        hasKnowledgeClaims &&
        (!inputClaims?.knowledge_base_id || !inputClaims.knowledge_base_operation)
      ) {
        throw new Error('RAG Knowledge Base claims must be paired');
      }
      const claims = {
        ...(hasEmbeddingClaims && {
          embedding_profile_id: required(inputClaims!.embedding_profile_id!),
          embedding_fingerprint: required(inputClaims!.embedding_fingerprint!),
        }),
        ...(hasKnowledgeClaims && {
          knowledge_base_id: required(inputClaims!.knowledge_base_id!),
          knowledge_base_operation: inputClaims!.knowledge_base_operation,
        }),
      };
      return jwt.sign(
        {
          id: ragOwnerId,
          sub: required(subjectUserId),
          tenant_id: tenantId,
          purpose: 'lorehelm-rag',
          aud: 'lorehelm-rag',
          ...claims,
        },
        process.env.JWT_SECRET!,
        { expiresIn: '5m', algorithm: 'HS256' },
      );
    },
    deriveFileId: (fileId: string) => deriveRagFileId({ tenantId, fileId }),
    deriveEntityId: (entityType: string, entityId: string) =>
      deriveRagEntityId({ tenantId, entityType, entityId }),
    fileIdForRecord: (file: { file_id: string; tenantId?: string }) => {
      if (file.tenantId !== tenantId) {
        throw new Error('RAG file scope mismatch');
      }
      return deriveRagFileId({ tenantId, fileId: file.file_id });
    },
  };
}

/** Accepts authenticated server request state only; never reads headers, body or query. */
export function ragContextFromRequest(req: RagRequest): RagTenantContext {
  const tenantId = resolveRequestTenantId(req);
  if (!tenantId || tenantId !== req.user?.tenantId) {
    throw new Error('RAG tenant scope required');
  }
  return createRagTenantContext({
    tenantId,
    userId: req.user?.id ?? req.user?._id?.toString() ?? '',
  });
}
