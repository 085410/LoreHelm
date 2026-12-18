import axios from 'axios';
import FormData from 'form-data';
import type { Readable } from 'node:stream';
import type { KnowledgeManifest, ParsedKnowledge } from './manifest';
import { createRagTenantContext } from '~/files/ragContext';
import { resolveRagEndpoint } from '~/files/ragEndpoint';
import { KNOWLEDGE_EMBEDDING_BATCH_SIZE, retryKnowledgeEmbedding } from './retry';
import type { KnowledgeProgressReporter } from './progress';
import { rethrowKnowledgeAbort } from './cancellation';

export type KnowledgeBaseRagPrincipal = {
  tenantId: string;
  /** Stable RAG vector owner. */
  ownerUserId: string;
  /** Authenticated management/runtime actor. Defaults to owner for PERSONAL. */
  actorUserId?: string;
  knowledgeBaseId?: string;
  operation?: 'INDEX' | 'QUERY';
};

/**
 * Produces the canonical query identity shared by KB Detail Search and
 * NORMAL_CHAT retrieval. PERSONAL vectors retain the original M2.2 owner-only
 * contract and therefore must not carry enterprise Knowledge Base claims.
 */
export function createKnowledgeBaseQueryPrincipal(input: {
  tenantId: string;
  actorUserId: string;
  knowledgeBase: {
    id: string;
    ownerUserId: string;
    scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED';
  };
}): KnowledgeBaseRagPrincipal {
  if (input.knowledgeBase.scope === 'PERSONAL') {
    return {
      tenantId: input.tenantId,
      ownerUserId: input.knowledgeBase.ownerUserId,
    };
  }
  return {
    tenantId: input.tenantId,
    ownerUserId: input.knowledgeBase.ownerUserId,
    actorUserId: input.actorUserId,
    knowledgeBaseId: input.knowledgeBase.id,
    operation: 'QUERY',
  };
}

export type KnowledgeBaseEmbeddingAuthority = {
  profileId: string;
  fingerprint: string;
};

/** Indexing always carries a concrete KB identity, independent of product scope. */
export function createKnowledgeBaseIndexPrincipal(input: {
  tenantId: string;
  actorUserId: string;
  knowledgeBase: { id: string; ownerUserId: string };
}): KnowledgeBaseRagPrincipal {
  return {
    tenantId: input.tenantId,
    ownerUserId: input.knowledgeBase.ownerUserId,
    actorUserId: input.actorUserId,
    knowledgeBaseId: input.knowledgeBase.id,
    operation: 'INDEX',
  };
}

export type KnowledgeBaseRagSearchMatch = {
  text: string;
  score: number | null;
  ragFileId: string;
  chunkId?: string;
  retrievalRevision?: string;
};

export class KnowledgeBaseRagError extends Error {
  constructor(
    public readonly code: string,
    public readonly category: 'CONFIGURATION' | 'HTTP' | 'NETWORK' | 'RESPONSE',
    public readonly httpStatus?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = 'KnowledgeBaseRagError';
  }
}

const terminalRetrievalCodes = new Set([
  'INTERNAL_GATEWAY_AUTHORIZATION_DENIED',
  'INTERNAL_GATEWAY_REQUEST_REJECTED',
  'INVALID_RAG_AUTHORIZATION',
  'KNOWLEDGE_BASE_NOT_AUTHORIZED',
  'KNOWLEDGE_BASE_ACCESS_REQUIRED',
  'KNOWLEDGE_BASE_INDEX_NOT_AUTHORIZED',
  'PLATFORM_KNOWLEDGE_INDEX_NOT_AUTHORIZED',
  'PLATFORM_KNOWLEDGE_ENTITLEMENT_REQUIRED',
  'EMBEDDING_PROFILE_NOT_AUTHORIZED',
  'EMBEDDING_PROFILE_NOT_READY',
  'STALE_PROFILE_CONFIGURATION',
  'NETWORK_POLICY_BLOCKED',
  'AUTH_FAILED',
  'EMBEDDING_AUTH_FAILED',
  'EMBEDDING_CONFIGURATION_INVALID',
  'EMBEDDING_DIMENSION_MISMATCH',
  'DIMENSION_MISMATCH',
]);

export function isRecoverableKnowledgeFailure(error: unknown): error is KnowledgeBaseRagError {
  return (
    error instanceof KnowledgeBaseRagError &&
    !terminalRetrievalCodes.has(error.code) &&
    (error.category === 'NETWORK' ||
      (error.category === 'CONFIGURATION' && error.code === 'RAG_NOT_CONFIGURED') ||
      (error.category === 'HTTP' && (error.httpStatus === 429 || (error.httpStatus ?? 0) >= 500)))
  );
}

type RagDocument = {
  page_content?: string;
  metadata?: { file_id?: string; chunk_id?: string; retrieval_revision?: string };
};

function safeRagError(error: unknown): KnowledgeBaseRagError {
  if (!axios.isAxiosError(error)) {
    return new KnowledgeBaseRagError('RAG_REQUEST_FAILED', 'NETWORK');
  }
  const data = error.response?.data as
    | { code?: string; detail?: string | { code?: string } }
    | undefined;
  const code = data?.code ?? (typeof data?.detail === 'object' ? data.detail.code : undefined);
  const stableCode =
    typeof code === 'string' && /^[A-Z0-9_]{1,120}$/.test(code) ? code : 'RAG_REQUEST_FAILED';
  const retryAfter = error.response?.headers?.['retry-after'];
  let delay: number | undefined;
  if (typeof retryAfter === 'number') delay = retryAfter;
  else if (typeof retryAfter === 'string' && retryAfter.trim()) {
    delay = Number.isFinite(Number(retryAfter))
      ? Number(retryAfter)
      : (Date.parse(retryAfter) - Date.now()) / 1000;
  }
  return new KnowledgeBaseRagError(
    stableCode,
    error.response ? 'HTTP' : 'NETWORK',
    error.response?.status,
    delay !== undefined && Number.isFinite(delay) ? Math.min(300, Math.max(0, delay)) : undefined,
  );
}

function ragBaseUrl(): string {
  const value = resolveRagEndpoint();
  if (!value) throw new KnowledgeBaseRagError('RAG_NOT_CONFIGURED', 'CONFIGURATION');
  return value;
}

function dynamicToken(
  principal: KnowledgeBaseRagPrincipal,
  authority: KnowledgeBaseEmbeddingAuthority,
): { token: string; ragOwnerId: string } {
  const context = createRagTenantContext({
    tenantId: principal.tenantId,
    userId: principal.ownerUserId,
    subjectUserId: principal.actorUserId,
  });
  return {
    token: context.createJwt({
      embedding_profile_id: authority.profileId,
      embedding_fingerprint: authority.fingerprint,
      ...(principal.knowledgeBaseId && principal.operation
        ? {
            knowledge_base_id: principal.knowledgeBaseId,
            knowledge_base_operation: principal.operation,
          }
        : {}),
    }),
    ragOwnerId: context.ragOwnerId,
  };
}

function ragFileId(principal: KnowledgeBaseRagPrincipal, fileId: string): string {
  return createRagTenantContext({
    tenantId: principal.tenantId,
    userId: principal.ownerUserId,
    subjectUserId: principal.actorUserId,
  }).deriveFileId(fileId);
}

export type KnowledgeBaseRagClient = {
  parsePdf?(input: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    filename: string;
    buffer: Buffer;
    documentId: string;
    indexingRunId: string;
    revision: string;
  }): Promise<ParsedKnowledge>;
  cancelParse?(input: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    documentId: string;
    indexingRunId: string;
    revision: string;
  }): Promise<'CANCEL_ACCEPTED' | 'NOT_RUNNING'>;
  embedManifest?(input: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    fileId: string;
    manifest: KnowledgeManifest;
    onProgress?: KnowledgeProgressReporter;
  }): Promise<number>;
  embedFile(input: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    fileId: string;
    filename: string;
    mimeType: string;
    stream: Readable;
    chunkSize: number;
    chunkOverlap: number;
  }): Promise<number>;
  deleteFile(input: {
    principal: KnowledgeBaseRagPrincipal;
    fileId: string;
    retrievalRevision?: string;
  }): Promise<void>;
  search(input: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    fileIds: string[];
    query: string;
    topK: number;
    fileRevisions?: Record<string, string | null>;
    signal?: AbortSignal;
  }): Promise<KnowledgeBaseRagSearchMatch[]>;
  ragFileId(principal: KnowledgeBaseRagPrincipal, fileId: string): string;
};

export function createKnowledgeBaseRagClient(): KnowledgeBaseRagClient {
  async function parsePdf({
    principal,
    authority,
    filename,
    buffer,
    documentId,
    indexingRunId,
    revision,
  }: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    filename: string;
    buffer: Buffer;
    documentId: string;
    indexingRunId: string;
    revision: string;
  }): Promise<ParsedKnowledge> {
    const { token } = dynamicToken(principal, authority);
    const form = new FormData();
    form.append('file', buffer, { filename, contentType: 'application/pdf' });
    form.append('document_id', documentId);
    form.append('run_id', indexingRunId);
    form.append('revision', revision);
    try {
      const response = await axios.post<ParsedKnowledge>(`${ragBaseUrl()}/knowledge/parse`, form, {
        headers: {
          Authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...form.getHeaders(),
        },
        maxBodyLength: 16 * 1024 * 1024,
        maxContentLength: 24 * 1024 * 1024,
        timeout: 1230000,
      });
      const data = response.data;
      if (
        response.status !== 200 ||
        data.parserName !== 'docling' ||
        typeof data.text !== 'string' ||
        !Array.isArray(data.blocks) ||
        !Array.isArray(data.capabilities) ||
        !Array.isArray(data.limitations)
      ) {
        throw new KnowledgeBaseRagError('INVALID_RAG_RESPONSE', 'RESPONSE', response.status);
      }
      return data;
    } catch (error) {
      if (axios.isAxiosError(error) && ['ECONNABORTED', 'ETIMEDOUT'].includes(error.code ?? ''))
        await cancelParse({ principal, authority, documentId, indexingRunId, revision }).catch(
          () => undefined,
        );
      if (error instanceof KnowledgeBaseRagError) throw error;
      throw safeRagError(error);
    }
  }

  async function cancelParse({
    principal,
    authority,
    documentId,
    indexingRunId,
    revision,
  }: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    documentId: string;
    indexingRunId: string;
    revision: string;
  }): Promise<'CANCEL_ACCEPTED' | 'NOT_RUNNING'> {
    const { token } = dynamicToken(principal, authority);
    try {
      const response = await axios.post<{ status?: string }>(
        `${ragBaseUrl()}/knowledge/parse/${encodeURIComponent(indexingRunId)}/cancel`,
        { document_id: documentId, revision },
        {
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          timeout: 10_000,
        },
      );
      if (response.data.status === 'CANCEL_ACCEPTED' || response.data.status === 'NOT_RUNNING') {
        return response.data.status;
      }
      throw new KnowledgeBaseRagError('INVALID_RAG_RESPONSE', 'RESPONSE', response.status);
    } catch (error) {
      if (error instanceof KnowledgeBaseRagError) throw error;
      throw safeRagError(error);
    }
  }

  async function embedFile({
    principal,
    authority,
    fileId,
    filename,
    mimeType,
    stream,
    chunkSize,
    chunkOverlap,
  }: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    fileId: string;
    filename: string;
    mimeType: string;
    stream: Readable;
    chunkSize: number;
    chunkOverlap: number;
  }): Promise<number> {
    const { token } = dynamicToken(principal, authority);
    const derivedFileId = ragFileId(principal, fileId);
    const form = new FormData();
    form.append('file_id', derivedFileId);
    form.append('file', stream, { filename, contentType: mimeType });
    try {
      const response = await axios.post(`${ragBaseUrl()}/embed`, form, {
        headers: {
          Authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...form.getHeaders(),
        },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        timeout: 300000,
        params: { chunk_size: chunkSize, chunk_overlap: chunkOverlap },
      });
      const data = response.data as {
        status?: boolean;
        file_id?: string;
        chunk_count?: number;
      };
      if (
        response.status !== 200 ||
        data.status !== true ||
        data.file_id !== derivedFileId ||
        !Number.isInteger(data.chunk_count) ||
        (data.chunk_count ?? 0) < 1
      ) {
        throw new KnowledgeBaseRagError('INVALID_RAG_RESPONSE', 'RESPONSE', response.status);
      }
      return data.chunk_count!;
    } catch (error) {
      if (error instanceof KnowledgeBaseRagError) {
        throw error;
      }
      throw safeRagError(error);
    }
  }

  async function deleteFile({
    principal,
    fileId,
    retrievalRevision,
  }: {
    principal: KnowledgeBaseRagPrincipal;
    fileId: string;
    retrievalRevision?: string;
  }): Promise<void> {
    const context = createRagTenantContext({
      tenantId: principal.tenantId,
      userId: principal.ownerUserId,
      subjectUserId: principal.actorUserId,
    });
    try {
      await axios.delete(`${ragBaseUrl()}/documents`, {
        headers: {
          // Vector cleanup is already authorized by the owning KB management
          // flow and does not invoke the embedding gateway. Keep this token on
          // the base tenant-RAG contract; KB operation claims are paired with
          // embedding claims and are only valid for INDEX/QUERY requests.
          Authorization: `Bearer ${context.createJwt()}`,
          'Content-Type': 'application/json',
          accept: 'application/json',
        },
        data: [context.deriveFileId(fileId)],
        ...(retrievalRevision && { params: { retrieval_revision: retrievalRevision } }),
        timeout: 60000,
      });
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return;
      }
      throw safeRagError(error);
    }
  }

  async function search({
    principal,
    authority,
    fileIds,
    query,
    topK,
    fileRevisions,
    signal,
  }: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    fileIds: string[];
    query: string;
    topK: number;
    fileRevisions?: Record<string, string | null>;
    signal?: AbortSignal;
  }): Promise<KnowledgeBaseRagSearchMatch[]> {
    signal?.throwIfAborted();
    const { token } = dynamicToken(principal, authority);
    const derivedFileIds = fileIds.map((fileId) => ragFileId(principal, fileId));
    try {
      const response = await axios.post(
        `${ragBaseUrl()}/query_multiple`,
        {
          query,
          file_ids: derivedFileIds,
          k: topK,
          ...(fileRevisions && {
            file_revisions: Object.fromEntries(
              fileIds.map((id) => [ragFileId(principal, id), fileRevisions[id] ?? null]),
            ),
          }),
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            accept: 'application/json',
          },
          timeout: 60000,
          signal,
        },
      );
      signal?.throwIfAborted();
      if (!Array.isArray(response.data)) {
        throw new KnowledgeBaseRagError('INVALID_RAG_RESPONSE', 'RESPONSE', response.status);
      }
      return response.data.reduce<KnowledgeBaseRagSearchMatch[]>((matches, item) => {
        if (!Array.isArray(item) || item.length < 1) {
          return matches;
        }
        const document = item[0] as RagDocument;
        const score = item[1];
        const text = document?.page_content;
        const resultFileId = document?.metadata?.file_id;
        if (typeof text !== 'string' || typeof resultFileId !== 'string') {
          return matches;
        }
        matches.push({
          text,
          score: typeof score === 'number' && Number.isFinite(score) ? score : null,
          ragFileId: resultFileId,
          ...(document.metadata?.chunk_id && { chunkId: document.metadata.chunk_id }),
          ...(document.metadata?.retrieval_revision && {
            retrievalRevision: document.metadata.retrieval_revision,
          }),
        });
        return matches;
      }, []);
    } catch (error) {
      rethrowKnowledgeAbort(error, signal);
      if (error instanceof KnowledgeBaseRagError) {
        throw error;
      }
      if (
        axios.isAxiosError(error) &&
        error.response?.status === 404 &&
        error.response.data?.detail === 'No documents found for the given query'
      ) {
        return [];
      }
      throw safeRagError(error);
    }
  }

  async function embedManifest(input: {
    principal: KnowledgeBaseRagPrincipal;
    authority: KnowledgeBaseEmbeddingAuthority;
    fileId: string;
    manifest: KnowledgeManifest;
    onProgress?: KnowledgeProgressReporter;
  }): Promise<number> {
    const fileId = ragFileId(input.principal, input.fileId);
    const total = Math.ceil(input.manifest.chunks.length / KNOWLEDGE_EMBEDDING_BATCH_SIZE);
    await input.onProgress?.({ stage: 'EMBEDDING', current: 0, total });
    for (let batch = 0; batch < total; batch++) {
      const chunkOffset = batch * KNOWLEDGE_EMBEDDING_BATCH_SIZE;
      const chunks = input.manifest.chunks.slice(
        chunkOffset,
        chunkOffset + KNOWLEDGE_EMBEDDING_BATCH_SIZE,
      );
      await retryKnowledgeEmbedding(
        async () => {
          await input.onProgress?.({ stage: 'EMBEDDING', current: batch, total });
          const { token } = dynamicToken(input.principal, input.authority);
          try {
            const response = await axios.post(
              `${ragBaseUrl()}/knowledge/embed`,
              {
                file_id: fileId,
                chunk_offset: chunkOffset,
                manifest: { ...input.manifest, chunks },
              },
              {
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                timeout: 300000,
                maxBodyLength: 24 * 1024 * 1024,
                maxContentLength: 1024 * 1024,
              },
            );
            const data = response.data as {
              status?: boolean;
              file_id?: string;
              chunk_count?: number;
            };
            if (
              data.status !== true ||
              data.file_id !== fileId ||
              data.chunk_count !== chunks.length
            ) {
              throw new KnowledgeBaseRagError('INVALID_RAG_RESPONSE', 'RESPONSE', response.status);
            }
          } catch (error) {
            if (error instanceof KnowledgeBaseRagError) throw error;
            throw safeRagError(error);
          }
        },
        async () =>
          input.onProgress?.({
            stage: 'EMBEDDING',
            current: batch,
            total,
            message: 'EMBEDDING_RATE_LIMITED',
          }),
      );
      await input.onProgress?.({ stage: 'EMBEDDING', current: batch + 1, total });
    }
    return input.manifest.chunks.length;
  }
  return { parsePdf, cancelParse, embedFile, embedManifest, deleteFile, search, ragFileId };
}
