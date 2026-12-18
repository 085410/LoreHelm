import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type {
  TKnowledgeProcessingSettings,
  TKnowledgeBaseSearchResponse,
  TKnowledgeBaseUsage,
} from '@lorehelm/data-provider';
import { logger, tenantStorage } from '@lorehelm/data-schemas';
import type {
  EmbeddingProfileDTO,
  EmbeddingProfileMethods,
  FileMethods,
  IMongoFile,
  KnowledgeBaseDTO,
  KnowledgeBaseDocumentDTO,
  KnowledgeBaseMethods,
  KnowledgeDeletionMethods,
  KnowledgeBaseOwnerScope,
  KnowledgeBaseScope,
  UpdateKnowledgeBaseInput,
} from '@lorehelm/data-schemas';
import type { Request } from 'express';
import { isKnowledgeBasePdf } from '@lorehelm/data-provider';
import type { ServerRequest } from '~/types/http';
import { createKnowledgeBaseIndexPrincipal, createKnowledgeBaseQueryPrincipal } from './rag';
import type { KnowledgeBaseRagClient } from './rag';
import type { KnowledgeProcessing } from './processing';
import { prepareKnowledgeDocument, indexKnowledgeManifest } from './processing';
import { retrieveKnowledge } from './retrieval';
import type { KnowledgeRetrievalMatch } from './retrieval';
import { digestKnowledge } from './manifest';
import { KnowledgeBaseRagError } from './rag';
import { KnowledgeLexicalError } from './lexical';
import { knowledgeProgress, KNOWLEDGE_RUN_LEASE_MS } from './progress';
import type { KnowledgeProgressReporter } from './progress';
import { FastPdfError } from '~/files/documents/structured';
import { indexingLogContext } from './trace';
import { withKnowledgeBaseLifecycle } from './lifecycle';

export type KnowledgeBasePrincipal = {
  tenantId: string;
  /** Authenticated actor. Kept under the legacy name for PERSONAL compatibility. */
  ownerUserId: string;
  scope?: KnowledgeBaseScope;
  canManageShared?: boolean;
  canManagePlatform?: boolean;
};

export type KnowledgeBaseView = KnowledgeBaseDTO & {
  documentCount: number;
  canManage: boolean;
  canUse: boolean;
  embeddingModel?: string;
  embeddingDimensions?: number | null;
  embeddingRuntimeHealth?: EmbeddingProfileDTO['runtimeHealth'];
  embeddingRuntimeErrorCode?: string | null;
};

export type KnowledgeBaseDocumentView = KnowledgeBaseDocumentDTO & {
  filename: string;
  type: string;
  bytes: number;
};

export type KnowledgeBaseSearchResult = {
  mode?: KnowledgeRetrievalMatch['mode'];
  methods?: KnowledgeRetrievalMatch['methods'];
  sectionPath?: string[];
  page?: number;
  pageStart?: number;
  pageEnd?: number;
  sourceType?: 'TEXT' | 'TABLE';
  tableCaption?: string;
  text: string;
  score: number | null;
  fileId: string;
  filename: string;
  documentId: string;
};

export type KnowledgeBaseRuntimeRequest = Request &
  Pick<ServerRequest, 'config'> & {
    file?: Express.Multer.File;
  };

/**
 * Background indexing must not retain an Express request after the 202 response.
 * Only the immutable server context needed by storage crosses the asynchronous boundary.
 */
function detachKnowledgeRuntimeRequest(
  request: KnowledgeBaseRuntimeRequest,
  principal: KnowledgeBasePrincipal,
): KnowledgeBaseRuntimeRequest {
  const requestUser =
    request.user && typeof request.user === 'object'
      ? { ...(request.user as unknown as Record<string, unknown>) }
      : {};
  return Object.freeze({
    config: request.config,
    tenantId: principal.tenantId,
    user: Object.freeze({
      ...requestUser,
      id: principal.ownerUserId,
      tenantId: principal.tenantId,
    }),
    body: Object.freeze({}),
  }) as unknown as KnowledgeBaseRuntimeRequest;
}

export class KnowledgeBaseError extends Error {
  constructor(
    public readonly code: string,
    public readonly httpStatus: number,
    public readonly documentId?: string,
    public readonly usage: TKnowledgeBaseUsage | undefined = undefined,
  ) {
    super(code);
    this.name = 'KnowledgeBaseError';
  }
}

export type KnowledgeBaseServiceDependencies = KnowledgeBaseMethods &
  KnowledgeDeletionMethods &
  Pick<EmbeddingProfileMethods, 'getEmbeddingProfile' | 'listEmbeddingProfiles'> &
  Pick<
    FileMethods,
    'findFileByIdForTenant' | 'getFilesForTenant' | 'updateFileForTenant' | 'deleteFilesForTenant'
  > & {
    rag: KnowledgeBaseRagClient;
    processing?: KnowledgeProcessing;
    persistUploadedFile: (request: KnowledgeBaseRuntimeRequest) => Promise<IMongoFile | null>;
    deleteStoredFile: (request: KnowledgeBaseRuntimeRequest, file: IMongoFile) => Promise<void>;
    openStoredFile: (request: KnowledgeBaseRuntimeRequest, file: IMongoFile) => Promise<Readable>;
    findTenantUser: (
      tenantId: string,
      userId: string,
    ) => Promise<{
      id: string;
      name?: string;
      email?: string;
      username?: string;
    } | null>;
    onDocumentIndexCommitted?: (input: {
      principal: KnowledgeBasePrincipal;
      knowledgeBase: KnowledgeBaseDTO;
      document: KnowledgeBaseDocumentDTO;
    }) => Promise<void>;
  };

export type KnowledgeBaseService = {
  listKnowledgeBases(principal: KnowledgeBasePrincipal): Promise<KnowledgeBaseView[]>;
  getKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseView>;
  createKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    input: {
      name: string;
      description: string;
      embeddingProfileId: string;
      chunkSize: number;
      chunkOverlap: number;
    },
  ): Promise<KnowledgeBaseView>;
  updateKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    input: {
      name?: string;
      description?: string;
      embeddingProfileId?: string;
      chunkSize?: number;
      chunkOverlap?: number;
      processingSettings?: TKnowledgeProcessingSettings;
    },
  ): Promise<KnowledgeBaseView>;
  changeEmbeddingProfile(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    input: { embeddingProfileId: string; reindex: boolean },
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseView>;
  deleteKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<void>;
  listDocuments(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    request?: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseDocumentView[]>;
  previewDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<{ filename: string; stream: Readable }>;
  uploadDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseDocumentView>;
  deleteDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<void>;
  reindexDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseDocumentView>;
  cancelDocumentIndex(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    indexingRunId: string,
    request?: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseDocumentView>;
  reindexKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseView>;
  searchKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    input: { query: string; topK: number },
  ): Promise<TKnowledgeBaseSearchResponse>;
  listAccessGrants(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
  ): Promise<Array<{ id: string; userId: string; name: string; email: string; username: string }>>;
  grantAccess(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    userIds: string[],
  ): Promise<void>;
  revokeAccess(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    userId: string,
  ): Promise<void>;
};

const SUPPORTED_TYPES = new Map<string, Set<string>>([
  ['.txt', new Set(['text/plain', 'application/octet-stream'])],
  [
    '.md',
    new Set([
      'text/plain',
      'text/markdown',
      'text/x-markdown',
      'application/markdown',
      'application/octet-stream',
    ]),
  ],
  ['.pdf', new Set(['application/pdf', 'application/octet-stream'])],
  [
    '.docx',
    new Set([
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/octet-stream',
    ]),
  ],
]);

function ownerScope(principal: KnowledgeBasePrincipal): KnowledgeBaseOwnerScope {
  return {
    tenantId: principal.tenantId,
    ownerUserId: principal.ownerUserId,
    ...(principal.scope !== undefined && { scope: principal.scope }),
  };
}

function isShared(principal: KnowledgeBasePrincipal): boolean {
  return principal.scope === 'TENANT_SHARED';
}

function isPlatform(principal: KnowledgeBasePrincipal): boolean {
  return principal.scope === 'PLATFORM_MANAGED';
}

function isManaged(principal: KnowledgeBasePrincipal): boolean {
  return isShared(principal) || isPlatform(principal);
}

function canManageKnowledgeBase(principal: KnowledgeBasePrincipal): boolean {
  if (isPlatform(principal)) return principal.canManagePlatform === true;
  if (isShared(principal)) return principal.canManageShared === true;
  return true;
}

function ragPrincipal(
  principal: KnowledgeBasePrincipal,
  knowledgeBase: KnowledgeBaseDTO,
  operation: 'INDEX' | 'QUERY',
) {
  // PERSONAL query authority intentionally retains the original owner-only
  // contract. Indexing, however, must always carry an explicit KB identity so
  // internal parser/embedding control-plane calls have the same contract for
  // every product scope.
  if (operation === 'INDEX') {
    return createKnowledgeBaseIndexPrincipal({
      tenantId: principal.tenantId,
      actorUserId: principal.ownerUserId,
      knowledgeBase,
    });
  }
  if (!isManaged(principal)) return principal;
  return createKnowledgeBaseQueryPrincipal({
    tenantId: principal.tenantId,
    actorUserId: principal.ownerUserId,
    knowledgeBase,
  });
}

function normalizeMimeType(value: string): string {
  return value.split(';', 1)[0].trim().toLowerCase();
}

function assertSupportedFile(file?: Express.Multer.File): asserts file is Express.Multer.File {
  if (!file) {
    throw new KnowledgeBaseError('KNOWLEDGE_BASE_FILE_REQUIRED', 400);
  }
  const extension = path.extname(file.originalname).toLowerCase();
  const acceptedTypes = SUPPORTED_TYPES.get(extension);
  if (!acceptedTypes?.has(normalizeMimeType(file.mimetype))) {
    throw new KnowledgeBaseError('KNOWLEDGE_BASE_FILE_TYPE_UNSUPPORTED', 415);
  }
}

function profileStatus(knowledgeBase: KnowledgeBaseDTO, profile?: EmbeddingProfileDTO) {
  if (knowledgeBase.status === 'REINDEXING' || knowledgeBase.status === 'DELETING') {
    return knowledgeBase.status;
  }
  if (profile && profile.embeddingFingerprint !== knowledgeBase.embeddingFingerprint) {
    return 'STALE' as const;
  }
  return knowledgeBase.status;
}

function indexingFailureCode(
  error: unknown,
  failedStage: string | null | undefined = undefined,
): string {
  if (error instanceof KnowledgeIndexStaleError) return 'KNOWLEDGE_INDEX_STALE';
  if (error instanceof KnowledgeLexicalError) return 'LEXICAL_INDEX_FAILED';
  if (error instanceof KnowledgeBaseError && /^[A-Z0-9_]{1,120}$/.test(error.code)) {
    return error.code;
  }
  if (error instanceof KnowledgeBaseRagError && /^[A-Z0-9_]{1,120}$/.test(error.code)) {
    if (error.code !== 'RAG_REQUEST_FAILED') return error.code;
    if (failedStage === 'EMBEDDING') return 'EMBEDDING_PROVIDER_FAILED';
    if (failedStage === 'PARSING') return 'PARSER_FAILED';
    return error.code;
  }
  if (failedStage === 'PARSING' || failedStage === 'CHUNKING') return 'PARSER_FAILED';
  if (failedStage === 'EMBEDDING') return 'EMBEDDING_PROVIDER_FAILED';
  if (failedStage === 'INDEXING') return 'LEXICAL_INDEX_FAILED';
  if (failedStage === 'COMMITTING') return 'INDEX_COMMIT_FAILED';
  return 'UNKNOWN_INDEXING_FAILURE';
}

function indexingFailureDiagnostics(error: unknown): {
  downstreamCategory: string;
  downstreamHttpStatus?: number;
} {
  if (error instanceof KnowledgeBaseRagError) {
    return {
      downstreamCategory: error.category,
      ...(error.httpStatus !== undefined && { downstreamHttpStatus: error.httpStatus }),
    };
  }
  return { downstreamCategory: 'INTERNAL' };
}

function sanitizedIndexingFailureReason(failedStage: KnowledgeFailureStage): string {
  if (failedStage === 'PARSING') return 'Document parsing failed.';
  if (failedStage === 'CHUNKING') return 'Document chunking failed.';
  if (failedStage === 'EMBEDDING') return 'Embedding generation failed.';
  if (failedStage === 'INDEXING') return 'Index writing failed.';
  if (failedStage === 'COMMITTING') return 'Index commit failed.';
  return 'Document indexing could not start.';
}

class KnowledgeIndexCancelledError extends Error {
  constructor() {
    super('KNOWLEDGE_INDEX_CANCELLED');
    this.name = 'KnowledgeIndexCancelledError';
  }
}

class KnowledgeIndexStaleError extends Error {
  constructor() {
    super('KNOWLEDGE_INDEX_STALE');
    this.name = 'KnowledgeIndexStaleError';
  }
}

type KnowledgeFailureStage =
  | 'PENDING'
  | 'PARSING'
  | 'CHUNKING'
  | 'EMBEDDING'
  | 'INDEXING'
  | 'COMMITTING';

function failureStage(value?: string | null): KnowledgeFailureStage {
  if (
    value === 'PARSING' ||
    value === 'CHUNKING' ||
    value === 'EMBEDDING' ||
    value === 'INDEXING' ||
    value === 'COMMITTING'
  ) {
    return value;
  }
  return 'PENDING';
}

export function createKnowledgeBaseService(
  deps: KnowledgeBaseServiceDependencies,
): KnowledgeBaseService {
  /**
   * Tracks work owned by this process. A persisted INDEXING state can outlive a
   * development restart, so it must not permanently prevent cleanup or retry.
   */
  const activeIndexOperations = new Map<string, Promise<void>>();
  const activeCleanupOperations = new Map<string, Promise<void>>();
  const reportedIndexFailures = new WeakSet<object>();
  const indexOperationKey = (
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    indexingRunId?: string,
  ) =>
    `${principal.tenantId}:${knowledgeBaseId}:${documentId}${indexingRunId ? `:${indexingRunId}` : ''}`;
  const cleanupOperationKey = (
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    cleanupIdentity: string | null | undefined,
  ) =>
    `${indexOperationKey(principal, knowledgeBaseId, documentId, cleanupIdentity ?? undefined)}:cleanup`;
  const indexingConfigurationFingerprint = (
    knowledgeBase: KnowledgeBaseDTO,
    profile: EmbeddingProfileDTO,
  ) =>
    digestKnowledge(
      JSON.stringify({
        chunkSize: knowledgeBase.chunkSize,
        chunkOverlap: knowledgeBase.chunkOverlap,
        enhancedParsing: knowledgeBase.processingSettings?.enhancedParsing === true,
        knowledgeBaseEmbeddingProfileId: knowledgeBase.embeddingProfileId,
        knowledgeBaseEmbeddingFingerprint: knowledgeBase.embeddingFingerprint,
        embeddingProfileId: profile.id,
        embeddingFingerprint: profile.embeddingFingerprint,
        parserVersion: 'document-intelligence-v1',
        chunkingVersion: 'structure-aware-v1',
      }),
    );

  function cancelParseWorker(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    documentId: string,
    indexingRunId: string,
    reason: 'USER_CANCELLED' | 'DOCUMENT_DELETED' | 'KNOWLEDGE_BASE_DELETED',
    document: KnowledgeBaseDocumentDTO,
  ): void {
    if (!deps.rag.cancelParse) return;
    void deps.rag
      .cancelParse({
        principal: ragPrincipal(principal, knowledgeBase, 'INDEX'),
        authority: {
          profileId: knowledgeBase.embeddingProfileId,
          fingerprint: knowledgeBase.embeddingFingerprint,
        },
        documentId,
        indexingRunId,
        revision: indexingRunId,
      })
      .then((status) =>
        logger.info('[knowledge-bases] INDEX_PARSE_WORKER_TERMINATION', {
          ...indexingLogContext(principal, knowledgeBase, document),
          event: 'INDEX_PARSE_WORKER_TERMINATION',
          tenantId: principal.tenantId,
          knowledgeBaseId: knowledgeBase.id,
          documentId,
          indexingRunId,
          revision: indexingRunId,
          stage: 'PARSING',
          reason,
          terminalStatus: 'CANCELLED',
          cleanupStatus: 'PENDING',
          workerStatus: status,
        }),
      )
      .catch((error) => {
        logger.warn('[knowledge-bases] Docling worker termination deferred', {
          tenantId: principal.tenantId,
          knowledgeBaseId: knowledgeBase.id,
          documentId,
          indexingRunId,
          revision: indexingRunId,
          stage: 'PARSING',
          reason,
          terminalStatus: 'CANCELLED',
          cleanupStatus: 'RETRY_REQUIRED',
          stableErrorCode: 'DOCLING_WORKER_TERMINATION_DEFERRED',
          ...indexingFailureDiagnostics(error),
        });
      });
  }

  function launchIndexOperation(
    key: string,
    context: {
      tenantId: string;
      knowledgeBaseId: string;
      documentId: string;
      fileId: string;
      indexingRunId: string;
      revision?: string | null;
    },
    operation: () => Promise<void>,
  ): Promise<void> {
    const promise = operation()
      .catch((error) => {
        if (
          error instanceof KnowledgeIndexCancelledError ||
          error instanceof KnowledgeIndexStaleError
        )
          return;
        if (error && typeof error === 'object' && reportedIndexFailures.has(error)) return;
        const stableErrorCode = indexingFailureCode(error);
        logger.error('[knowledge-bases] INDEX_RUN_UNEXPECTED_FAILURE', {
          ...context,
          operation: 'background_document_index',
          stage: 'UNKNOWN',
          terminalStatus: 'ERROR',
          errorCode: stableErrorCode,
          stableErrorCode,
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      })
      .finally(() => activeIndexOperations.delete(key));
    activeIndexOperations.set(key, promise);
    return promise;
  }

  function launchCleanupOperation(
    key: string,
    context: {
      tenantId: string;
      knowledgeBaseId: string;
      documentId: string;
      indexingRunId?: string | null;
      revision?: string | null;
      reason: 'USER_CANCELLED' | 'DOCUMENT_DELETED' | 'KNOWLEDGE_BASE_DELETED';
    },
    operation: () => Promise<void>,
  ): Promise<void> {
    const existing = activeCleanupOperations.get(key);
    if (existing) return existing;
    const promise = operation()
      .catch((error) => {
        logger.warn('[knowledge-bases] Pending cleanup requires reconciliation', {
          ...context,
          operation: 'background_document_cleanup',
          stage: 'CLEANUP',
          terminalStatus: 'CANCELLED',
          cleanupStatus: 'RETRY_REQUIRED',
          stableErrorCode:
            error instanceof KnowledgeBaseError ? error.code : 'KNOWLEDGE_CLEANUP_FAILED',
        });
      })
      .finally(() => activeCleanupOperations.delete(key));
    activeCleanupOperations.set(key, promise);
    return promise;
  }

  async function cleanupAfterIndexOperation(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    invalidatedRunId: string | null | undefined,
    cleanup: () => Promise<void>,
  ): Promise<void> {
    if (invalidatedRunId) {
      const active = activeIndexOperations.get(
        indexOperationKey(principal, knowledgeBaseId, documentId, invalidatedRunId),
      );
      if (active) await active;
    }
    await cleanup();
  }

  async function requireKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseDTO> {
    const knowledgeBase = await deps.getKnowledgeBase(ownerScope(principal), knowledgeBaseId);
    if (
      !knowledgeBase ||
      (isPlatform(principal) &&
        (knowledgeBase.platformCatalogId || knowledgeBase.platformSourceKnowledgeBaseId))
    ) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_NOT_FOUND', 404);
    }
    return knowledgeBase;
  }

  function requireSharedManager(principal: KnowledgeBasePrincipal): void {
    const allowed = isShared(principal)
      ? principal.canManageShared === true
      : isPlatform(principal) && principal.canManagePlatform === true;
    if (!allowed) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_MANAGEMENT_REQUIRED', 403);
    }
  }

  async function hasRuntimeAccess(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
  ): Promise<boolean> {
    if (isPlatform(principal)) return principal.canManagePlatform === true;
    return !isShared(principal)
      ? true
      : deps.hasKnowledgeBaseAccess({
          tenantId: principal.tenantId,
          knowledgeBaseId,
          userId: principal.ownerUserId,
        });
  }

  async function requireReadableKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseDTO> {
    const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
    if (
      isManaged(principal) &&
      ((isShared(principal) && principal.canManageShared !== true) ||
        (isPlatform(principal) && principal.canManagePlatform !== true)) &&
      !(await hasRuntimeAccess(principal, knowledgeBase.id))
    ) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_NOT_FOUND', 404);
    }
    return knowledgeBase;
  }

  async function requireReadyProfile(
    principal: KnowledgeBasePrincipal,
    profileId: string,
  ): Promise<EmbeddingProfileDTO> {
    const profile = await deps.getEmbeddingProfile(ownerScope(principal), profileId);
    const expectedScope = principal.scope ?? 'PERSONAL';
    if (!profile || profile.scope !== expectedScope) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_EMBEDDING_PROFILE_NOT_AUTHORIZED', 404);
    }
    if (profile.status !== 'READY') {
      if (
        profile.runtimeHealth === 'ERROR' &&
        profile.lastRuntimeErrorCode &&
        /^[A-Z0-9_]{1,120}$/.test(profile.lastRuntimeErrorCode)
      ) {
        throw new KnowledgeBaseError(profile.lastRuntimeErrorCode, 409);
      }
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_EMBEDDING_PROFILE_NOT_READY', 409);
    }
    if (
      profile.runtimeHealth === 'ERROR' &&
      profile.lastRuntimeErrorCode &&
      /^[A-Z0-9_]{1,120}$/.test(profile.lastRuntimeErrorCode)
    ) {
      throw new KnowledgeBaseError(profile.lastRuntimeErrorCode, 409);
    }
    return profile;
  }

  async function requireOperationalKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
  ): Promise<{ knowledgeBase: KnowledgeBaseDTO; profile: EmbeddingProfileDTO }> {
    const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
    if (knowledgeBase.status === 'REINDEXING') {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_REINDEXING', 409);
    }
    if (knowledgeBase.status === 'DELETING') {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_DELETING', 409);
    }
    const profile = await requireReadyProfile(principal, knowledgeBase.embeddingProfileId);
    if (profile.embeddingFingerprint !== knowledgeBase.embeddingFingerprint) {
      await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
        status: 'STALE',
        lastErrorCode: 'KNOWLEDGE_BASE_EMBEDDING_STALE',
      });
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_EMBEDDING_STALE', 409);
    }
    if (knowledgeBase.status === 'ERROR') {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_ERROR', 409);
    }
    if (knowledgeBase.status === 'STALE') {
      if (knowledgeBase.lastErrorCode === 'KNOWLEDGE_BASE_REINDEX_REQUIRED') {
        throw new KnowledgeBaseError('KNOWLEDGE_BASE_REINDEX_REQUIRED', 409);
      }
      const repaired = await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
        status: 'READY',
        lastErrorCode: null,
      });
      if (repaired) {
        return { knowledgeBase: repaired, profile };
      }
    }
    return { knowledgeBase, profile };
  }

  async function withDocumentCount(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
  ): Promise<KnowledgeBaseView> {
    const counts = await deps.getKnowledgeBaseDocumentCounts(ownerScope(principal), [
      knowledgeBase.id,
    ]);
    const canUse = await hasRuntimeAccess(principal, knowledgeBase.id);
    return {
      ...knowledgeBase,
      documentCount: counts[knowledgeBase.id] ?? 0,
      canManage: canManageKnowledgeBase(principal),
      canUse,
    };
  }

  async function listKnowledgeBases(
    principal: KnowledgeBasePrincipal,
  ): Promise<KnowledgeBaseView[]> {
    const [allKnowledgeBases, profiles] = await Promise.all([
      deps.listKnowledgeBases(ownerScope(principal)),
      deps.listEmbeddingProfiles(ownerScope(principal)),
    ]);
    let knowledgeBases = isPlatform(principal)
      ? allKnowledgeBases.filter(
          (knowledgeBase) =>
            !knowledgeBase.platformCatalogId && !knowledgeBase.platformSourceKnowledgeBaseId,
        )
      : allKnowledgeBases;
    const grantedIds = isShared(principal)
      ? new Set(await deps.listGrantedKnowledgeBaseIds(principal.tenantId, principal.ownerUserId))
      : null;
    if (isShared(principal) && principal.canManageShared !== true) {
      knowledgeBases = knowledgeBases.filter((knowledgeBase) => grantedIds!.has(knowledgeBase.id));
    }
    const counts = await deps.getKnowledgeBaseDocumentCounts(
      ownerScope(principal),
      knowledgeBases.map((knowledgeBase) => knowledgeBase.id),
    );
    const profileMap = new Map(profiles.map((profile) => [profile.id, profile]));
    return knowledgeBases.map((knowledgeBase) => ({
      ...knowledgeBase,
      status: profileStatus(knowledgeBase, profileMap.get(knowledgeBase.embeddingProfileId)),
      documentCount: counts[knowledgeBase.id] ?? 0,
      canManage: canManageKnowledgeBase(principal),
      canUse: isPlatform(principal)
        ? principal.canManagePlatform === true
        : (grantedIds?.has(knowledgeBase.id) ?? true),
      embeddingModel: profileMap.get(knowledgeBase.embeddingProfileId)?.model,
      embeddingDimensions: profileMap.get(knowledgeBase.embeddingProfileId)?.dimensions,
      embeddingRuntimeHealth: profileMap.get(knowledgeBase.embeddingProfileId)?.runtimeHealth,
      embeddingRuntimeErrorCode: profileMap.get(knowledgeBase.embeddingProfileId)
        ?.lastRuntimeErrorCode,
    }));
  }

  async function getKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseView> {
    const knowledgeBase = await requireReadableKnowledgeBase(principal, knowledgeBaseId);
    const profile = await deps.getEmbeddingProfile(
      ownerScope(principal),
      knowledgeBase.embeddingProfileId,
    );
    const view = await withDocumentCount(principal, {
      ...knowledgeBase,
      status: profileStatus(knowledgeBase, profile ?? undefined),
    });
    return {
      ...view,
      embeddingModel: profile?.model,
      embeddingDimensions: profile?.dimensions,
      embeddingRuntimeHealth: profile?.runtimeHealth,
      embeddingRuntimeErrorCode: profile?.lastRuntimeErrorCode,
    };
  }

  async function createKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    input: {
      name: string;
      description: string;
      embeddingProfileId: string;
      chunkSize: number;
      chunkOverlap: number;
    },
  ): Promise<KnowledgeBaseView> {
    if (isManaged(principal)) requireSharedManager(principal);
    const profile = await requireReadyProfile(principal, input.embeddingProfileId);
    const knowledgeBase = await deps.createKnowledgeBase(ownerScope(principal), {
      ...input,
      embeddingFingerprint: profile.embeddingFingerprint,
    });
    return {
      ...knowledgeBase,
      documentCount: 0,
      canManage: true,
      canUse: isPlatform(principal) ? principal.canManagePlatform === true : !isShared(principal),
      embeddingModel: profile.model,
      embeddingDimensions: profile.dimensions,
      embeddingRuntimeHealth: profile.runtimeHealth,
      embeddingRuntimeErrorCode: profile.lastRuntimeErrorCode,
    };
  }

  async function updateKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    input: {
      name?: string;
      description?: string;
      embeddingProfileId?: string;
      chunkSize?: number;
      chunkOverlap?: number;
      processingSettings?: TKnowledgeProcessingSettings;
    },
  ): Promise<KnowledgeBaseView> {
    if (isManaged(principal)) requireSharedManager(principal);
    const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
    const counts = await deps.getKnowledgeBaseDocumentCounts(ownerScope(principal), [
      knowledgeBase.id,
    ]);
    const documentCount = counts[knowledgeBase.id] ?? 0;
    const embeddingConfigurationChanged =
      input.embeddingProfileId !== undefined &&
      input.embeddingProfileId !== knowledgeBase.embeddingProfileId;
    const chunkConfigurationChanged =
      (input.chunkSize !== undefined && input.chunkSize !== knowledgeBase.chunkSize) ||
      (input.chunkOverlap !== undefined && input.chunkOverlap !== knowledgeBase.chunkOverlap);
    if (embeddingConfigurationChanged && documentCount > 0) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_CONFIGURATION_LOCKED', 409);
    }

    const nextChunkSize = input.chunkSize ?? knowledgeBase.chunkSize;
    const nextChunkOverlap = input.chunkOverlap ?? knowledgeBase.chunkOverlap;
    if (nextChunkOverlap >= nextChunkSize) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_CHUNK_CONFIGURATION_INVALID', 400);
    }

    const update: UpdateKnowledgeBaseInput = { ...input };
    if (input.embeddingProfileId !== undefined) {
      const profile = await requireReadyProfile(principal, input.embeddingProfileId);
      update.embeddingFingerprint = profile.embeddingFingerprint;
    }
    const updated = await deps.updateKnowledgeBase(ownerScope(principal), knowledgeBase.id, update);
    if (!updated) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_NOT_FOUND', 404);
    }
    if (chunkConfigurationChanged && documentCount > 0) {
      await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
        status: 'STALE',
        lastErrorCode: 'KNOWLEDGE_BASE_REINDEX_REQUIRED',
      });
    } else if (embeddingConfigurationChanged || chunkConfigurationChanged) {
      await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
        status: 'READY',
        lastErrorCode: null,
      });
    }
    return getKnowledgeBase(principal, updated.id);
  }

  async function decorateDocuments(
    principal: KnowledgeBasePrincipal,
    documents: KnowledgeBaseDocumentDTO[],
  ): Promise<KnowledgeBaseDocumentView[]> {
    if (documents.length === 0) {
      return [];
    }
    const files =
      (await deps.getFilesForTenant(principal.tenantId, {
        ...(!isShared(principal) && { user: principal.ownerUserId }),
        file_id: { $in: documents.map((document) => document.fileId) },
      })) ?? [];
    const fileMap = new Map(files.map((file) => [file.file_id, file]));
    return documents.map((document) => {
      const file = fileMap.get(document.fileId);
      return {
        ...document,
        artifactRef: undefined,
        pendingArtifactRefs: undefined,
        filename: file?.filename ?? 'Unavailable file',
        type: file?.type ?? '',
        bytes: file?.bytes ?? 0,
      };
    });
  }

  async function listDocuments(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    request?: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseDocumentView[]> {
    const knowledgeBase = await requireReadableKnowledgeBase(principal, knowledgeBaseId);
    const documents = await deps.listKnowledgeBaseDocuments(
      ownerScope(principal),
      knowledgeBase.id,
    );
    const recovered = await Promise.all(
      documents.map(async (document) => {
        const active =
          document.indexingStatus === 'RUNNING' ||
          document.indexingStatus === 'CANCEL_REQUESTED' ||
          document.indexingStatus === 'CANCELLING';
        const heartbeatAt =
          document.indexingHeartbeatAt ?? document.indexingProgress?.updatedAt ?? '';
        if (
          !active ||
          !document.indexingProgress ||
          Date.now() - Date.parse(heartbeatAt) < KNOWLEDGE_RUN_LEASE_MS
        )
          return document;
        const terminalRunId = document.indexingRunId ?? document.indexingProgress.indexingRunId;
        const terminalAt = new Date().toISOString();
        const cancellationPending =
          document.indexingStatus === 'CANCEL_REQUESTED' ||
          document.indexingStatus === 'CANCELLING';
        const firstUploadCancelled = cancellationPending && !document.retrievalRevision;
        const terminal = await deps.updateKnowledgeBaseDocumentState(
          ownerScope(principal),
          knowledgeBase.id,
          document.id,
          {
            expectedIndexingRunId: document.indexingRunId,
            expectedIndexingStatus: document.indexingStatus,
            expectedProgressUpdatedAt: document.indexingProgress.updatedAt,
            expectedRevision: document.retrievalRevision ?? null,
            indexingStatus: cancellationPending ? 'CANCELLED' : 'ERROR',
            failedStage: cancellationPending
              ? null
              : failureStage(document.indexingProgress?.stage),
            indexingProgress: knowledgeProgress(
              terminalRunId,
              document.indexingProgress.startedAt,
              cancellationPending
                ? { stage: 'CANCELLED' }
                : { stage: 'ERROR', message: 'KNOWLEDGE_INDEXING_INTERRUPTED' },
            ),
            indexingHeartbeatAt: terminalAt,
            indexingTerminalAt: terminalAt,
            status: document.status === 'READY' ? 'READY' : 'ERROR',
            cleanupStatus: cancellationPending ? 'PENDING' : document.cleanupStatus,
            cleanupUpdatedAt: cancellationPending ? terminalAt : document.cleanupUpdatedAt,
            ...(firstUploadCancelled && {
              deleteRequestedAt: terminalAt,
              deleteRunId: randomUUID(),
              deleteReason: 'USER_CANCELLED' as const,
              invalidatedIndexingRunId: terminalRunId,
            }),
            errorCode: cancellationPending ? null : 'KNOWLEDGE_INDEXING_INTERRUPTED',
            errorMessage: cancellationPending ? null : 'The indexing worker stopped before commit.',
          },
        );
        return terminal ?? document;
      }),
    );
    const visible: KnowledgeBaseDocumentDTO[] = [];
    const runtimeRequest = detachKnowledgeRuntimeRequest(
      request ?? ({} as KnowledgeBaseRuntimeRequest),
      principal,
    );
    for (const document of recovered) {
      if (!document.deleteRequestedAt) {
        visible.push(document);
        if (
          document.indexingStatus === 'CANCELLED' &&
          (document.cleanupStatus === 'PENDING' || document.cleanupStatus === 'RETRY_REQUIRED')
        ) {
          const cleanupKey = cleanupOperationKey(
            principal,
            knowledgeBase.id,
            document.id,
            document.indexingRunId,
          );
          launchCleanupOperation(
            cleanupKey,
            {
              tenantId: principal.tenantId,
              knowledgeBaseId: knowledgeBase.id,
              documentId: document.id,
              indexingRunId: document.indexingRunId,
              revision: document.pendingRevision,
              reason: 'USER_CANCELLED',
            },
            () =>
              cleanupAfterIndexOperation(
                principal,
                knowledgeBase.id,
                document.id,
                document.indexingRunId,
                () => cleanupCancelledReindex(principal, knowledgeBase, document),
              ),
          );
        }
        continue;
      }
      const cleanupKey = cleanupOperationKey(
        principal,
        knowledgeBase.id,
        document.id,
        document.deleteRunId,
      );
      launchCleanupOperation(
        cleanupKey,
        {
          tenantId: principal.tenantId,
          knowledgeBaseId: knowledgeBase.id,
          documentId: document.id,
          indexingRunId: document.invalidatedIndexingRunId,
          revision: document.pendingRevision,
          reason: document.deleteReason ?? 'DOCUMENT_DELETED',
        },
        () =>
          cleanupAfterIndexOperation(
            principal,
            knowledgeBase.id,
            document.id,
            document.invalidatedIndexingRunId,
            () => cleanupDeletedDocument(principal, knowledgeBase, document, runtimeRequest),
          ),
      );
    }
    return decorateDocuments(principal, visible);
  }

  async function markDocumentError(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    error: unknown,
    expectedRevision?: string | null,
    run?: KnowledgeBaseDocumentDTO,
    failedStage?: KnowledgeFailureStage,
  ): Promise<void> {
    const failureRunId = run?.indexingRunId ?? randomUUID();
    const terminalAt = new Date().toISOString();
    const errorCode = indexingFailureCode(error, failedStage);
    const resolvedFailedStage = failedStage ?? 'PENDING';
    await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBaseId,
      documentId,
      {
        status: run?.status === 'READY' ? 'READY' : 'ERROR',
        ...(run?.status === 'READY'
          ? {}
          : { chunkCount: 0, indexedFingerprint: null, indexedAt: null }),
        indexingRunId: failureRunId,
        failedStage: resolvedFailedStage,
        errorCode,
        errorMessage: sanitizedIndexingFailureReason(resolvedFailedStage),
        ...(run && {
          expectedIndexingRunId: run.indexingRunId ?? null,
          expectedIndexingStatus: run.indexingStatus,
          expectedCancelRequestedAt: null,
          expectedDeleteRequestedAt: null,
        }),
        indexingStatus: 'ERROR',
        indexingProgress: knowledgeProgress(
          failureRunId,
          run?.indexingProgress?.startedAt ?? new Date().toISOString(),
          { stage: 'ERROR', message: errorCode },
        ),
        indexingHeartbeatAt: terminalAt,
        indexingTerminalAt: terminalAt,
        ...(expectedRevision !== undefined && { expectedRevision }),
      },
    );
  }

  async function cleanupPendingRevision(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    document: KnowledgeBaseDocumentDTO,
    revision: string | null | undefined,
    artifactRefs: Array<string | null | undefined>,
  ): Promise<'CLEANED' | 'RETRY_REQUIRED'> {
    const operations: Promise<void>[] = [];
    if (revision && revision !== document.retrievalRevision) {
      operations.push(
        deps.rag.deleteFile({
          principal: ragPrincipal(principal, knowledgeBase, 'INDEX'),
          fileId: document.fileId,
          retrievalRevision: revision,
        }),
      );
      if (deps.processing) {
        operations.push(
          deps.processing.lexical.removeRevision({
            tenantId: principal.tenantId,
            documents: [
              {
                knowledgeBaseId: knowledgeBase.id,
                documentId: document.id,
                retrievalRevision: revision,
              },
            ],
          }),
        );
      }
    }
    if (deps.processing) {
      for (const reference of new Set(artifactRefs)) {
        if (reference && reference !== document.artifactRef) {
          operations.push(deps.processing.artifacts.remove(reference, principal.tenantId));
        }
      }
    }
    const results = await Promise.allSettled(operations);
    return results.some((result) => result.status === 'rejected') ? 'RETRY_REQUIRED' : 'CLEANED';
  }

  async function processDocumentIndex(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    profile: EmbeddingProfileDTO,
    document: KnowledgeBaseDocumentDTO,
    file: IMongoFile,
    stream: Readable,
    onProgress: KnowledgeProgressReporter,
  ) {
    const sharedInput = {
      principal: ragPrincipal(principal, knowledgeBase, 'INDEX'),
      authority: { profileId: profile.id, fingerprint: profile.embeddingFingerprint },
      fileId: file.file_id,
      filename: file.filename,
      mimeType: file.type,
      stream,
      chunkSize: knowledgeBase.chunkSize,
      chunkOverlap: knowledgeBase.chunkOverlap,
      enhancedParsing: knowledgeBase.processingSettings?.enhancedParsing === true,
    };
    if (!deps.processing) {
      await onProgress({ stage: 'EMBEDDING' });
      return { chunkCount: await deps.rag.embedFile(sharedInput) };
    }
    let prepared;
    try {
      prepared = await prepareKnowledgeDocument({
        ...sharedInput,
        processing: deps.processing,
        rag: deps.rag,
        knowledgeBaseId: knowledgeBase.id,
        documentId: document.id,
        indexingRunId: document.indexingRunId ?? undefined,
        logContext: indexingLogContext(principal, knowledgeBase, document),
        onProgress,
      });
    } catch (error) {
      if (error instanceof KnowledgeBaseRagError && error.code === 'DOCLING_PARSE_CANCELLED') {
        throw new KnowledgeIndexCancelledError();
      }
      if (
        error instanceof KnowledgeIndexCancelledError ||
        error instanceof KnowledgeIndexStaleError ||
        error instanceof KnowledgeBaseError ||
        error instanceof KnowledgeBaseRagError
      )
        throw error;
      const sourceCode = (error as NodeJS.ErrnoException)?.code;
      if (error instanceof FastPdfError) {
        throw new KnowledgeBaseError(error.code, 422, document.id);
      }
      if (sourceCode === 'ENOENT') {
        throw new KnowledgeBaseError('SOURCE_FILE_NOT_FOUND', 404, document.id);
      }
      if (sourceCode === 'EACCES' || sourceCode === 'EPERM' || sourceCode === 'EISDIR') {
        throw new KnowledgeBaseError('SOURCE_FILE_UNREADABLE', 422, document.id);
      }
      throw new KnowledgeBaseError('PARSER_FAILED', 422, document.id);
    }
    const revision = prepared.manifest.retrievalRevision;
    const pendingArtifactRefs = [
      ...new Set([
        ...(document.pendingArtifactRefs ?? []),
        ...(document.artifactRef && document.artifactRef !== prepared.artifactRef
          ? [document.artifactRef]
          : []),
      ]),
    ].filter((ref) => ref !== prepared.artifactRef);
    const saved = await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBase.id,
      document.id,
      {
        pendingRevision: revision,
        pendingArtifactRefs: [...pendingArtifactRefs, prepared.artifactRef],
        expectedRevision: document.retrievalRevision ?? null,
        expectedIndexingRunId: document.indexingRunId,
        expectedIndexingStatus: 'RUNNING',
        expectedCancelRequestedAt: null,
        expectedConfigurationFingerprint: document.indexingConfigurationFingerprint ?? null,
      },
    );
    if (!saved) {
      if (prepared.artifactRef !== document.artifactRef)
        await deps.processing.artifacts.remove(prepared.artifactRef, principal.tenantId);
      throw new Error('KNOWLEDGE_DOCUMENT_REVISION_CHANGED');
    }
    document.pendingRevision = revision;
    document.pendingArtifactRefs = [...pendingArtifactRefs, prepared.artifactRef];
    const indexed = await indexKnowledgeManifest({
      ...sharedInput,
      processing: deps.processing,
      rag: deps.rag,
      manifest: prepared.manifest,
      onProgress,
    });
    return {
      ...indexed,
      expectedRevision: document.retrievalRevision ?? null,
      expectedIndexingRunId: document.indexingRunId,
      retrievalRevision: revision,
      artifactRef: prepared.artifactRef,
      pendingArtifactRefs,
      pendingRevision: null,
      parsedMetadata: {
        sourceHash: prepared.manifest.sourceHash,
        parserName: prepared.manifest.parserName,
        parserVersion: prepared.manifest.parserVersion,
        parserCapabilities: prepared.manifest.parserCapabilities,
        chunkingVersion: prepared.manifest.chunkingVersion,
        capabilities: prepared.manifest.capabilities,
        limitations: prepared.manifest.limitations,
      },
    };
  }

  async function uploadDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseDocumentView> {
    if (isManaged(principal)) requireSharedManager(principal);
    assertSupportedFile(request.file);
    const { knowledgeBase, profile } = await requireOperationalKnowledgeBase(
      principal,
      knowledgeBaseId,
    );
    const file = await deps.persistUploadedFile(request);
    if (
      !file ||
      file.tenantId !== principal.tenantId ||
      file.user.toString() !== principal.ownerUserId ||
      file.context !== 'knowledge_base'
    ) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_FILE_PERSIST_FAILED', 500);
    }

    let document: KnowledgeBaseDocumentDTO;
    try {
      document = await deps.createKnowledgeBaseDocument(
        ownerScope(principal),
        knowledgeBase.id,
        file.file_id,
      );
    } catch (error) {
      await deps.deleteStoredFile(request, file).catch(() => undefined);
      throw error;
    }

    let run: KnowledgeBaseDocumentDTO;
    try {
      run = await claimDocumentIndex(principal, knowledgeBase, profile, document);
    } catch (error) {
      await markDocumentError(
        principal,
        knowledgeBase.id,
        document.id,
        error,
        document.retrievalRevision ?? null,
        document,
        'PENDING',
      ).catch(() => undefined);
      throw error;
    }
    const operationKey = indexOperationKey(
      principal,
      knowledgeBase.id,
      document.id,
      run.indexingRunId!,
    );
    const runtimeRequest = detachKnowledgeRuntimeRequest(request, principal);
    launchIndexOperation(
      operationKey,
      {
        tenantId: principal.tenantId,
        knowledgeBaseId: knowledgeBase.id,
        documentId: document.id,
        fileId: document.fileId,
        indexingRunId: run.indexingRunId!,
        revision: run.pendingRevision,
      },
      async () => {
        const readyDocument = await indexStoredDocument(
          principal,
          knowledgeBase,
          profile,
          document,
          runtimeRequest,
          run,
        );
        await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
          expectedStatus: knowledgeBase.status,
          expectedEmbeddingProfileId: knowledgeBase.embeddingProfileId,
          status: 'READY',
          lastIndexedAt: readyDocument.indexedAt,
          lastErrorCode: null,
        });
      },
    );
    return (await decorateDocuments(principal, [run]))[0];
  }

  async function previewDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<{ filename: string; stream: Readable }> {
    if (isManaged(principal)) requireSharedManager(principal);
    const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
    if (knowledgeBase.status === 'DELETING')
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_NOT_FOUND', 404);
    const { document, file } = await requireDocumentAndFile(
      principal,
      knowledgeBase.id,
      documentId,
    );
    if (document.deleteRequestedAt || file.context !== 'knowledge_base')
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_DOCUMENT_NOT_FOUND', 404);
    if (!isKnowledgeBasePdf(file))
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_FILE_TYPE_UNSUPPORTED', 415);
    return { filename: file.filename, stream: await deps.openStoredFile(request, file) };
  }

  async function requireDocumentAndFile(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
  ): Promise<{ document: KnowledgeBaseDocumentDTO; file: IMongoFile }> {
    const document = await deps.getKnowledgeBaseDocument(
      ownerScope(principal),
      knowledgeBaseId,
      documentId,
    );
    if (!document) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_DOCUMENT_NOT_FOUND', 404);
    }
    const file = await deps.findFileByIdForTenant(document.fileId, principal.tenantId, {
      ...(!isManaged(principal) && { user: principal.ownerUserId }),
    });
    if (!file) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_FILE_NOT_FOUND', 404, document.id);
    }
    return { document, file };
  }

  async function claimDocumentIndex(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    profile: EmbeddingProfileDTO,
    document: KnowledgeBaseDocumentDTO,
  ): Promise<KnowledgeBaseDocumentDTO> {
    if (document.deleteRequestedAt)
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_DOCUMENT_NOT_FOUND', 404, document.id);
    if (deps.processing && document.errorCode === 'DOCUMENT_CLEANUP_PENDING')
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_REINDEXING', 409);
    const active =
      document.indexingStatus === 'RUNNING' ||
      document.indexingStatus === 'CANCEL_REQUESTED' ||
      document.indexingStatus === 'CANCELLING';
    const heartbeatAt = document.indexingHeartbeatAt ?? document.indexingProgress?.updatedAt ?? '';
    if (active && Date.now() - Date.parse(heartbeatAt) < KNOWLEDGE_RUN_LEASE_MS)
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_REINDEXING', 409);
    const indexingRunId = randomUUID();
    const startedAt = new Date().toISOString();
    const configurationFingerprint = indexingConfigurationFingerprint(knowledgeBase, profile);
    const claimed = await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBase.id,
      document.id,
      {
        status: document.status === 'READY' ? 'READY' : 'INDEXING',
        indexingRunId,
        indexingStatus: 'RUNNING',
        pendingRevision: null,
        indexingStartedAt: startedAt,
        indexingHeartbeatAt: startedAt,
        indexingTerminalAt: null,
        cancelRequestedAt: null,
        deleteRequestedAt: null,
        deleteRunId: null,
        deleteReason: null,
        invalidatedIndexingRunId: null,
        cleanupStatus: 'IDLE',
        cleanupUpdatedAt: startedAt,
        cleanupErrorCode: null,
        failedStage: null,
        indexingConfigurationFingerprint: configurationFingerprint,
        indexingProgress: knowledgeProgress(indexingRunId, startedAt, { stage: 'PENDING' }),
        expectedIndexingRunId: document.indexingRunId ?? null,
        errorCode: null,
        errorMessage: null,
        ...(deps.processing && {
          expectedRevision: document.retrievalRevision ?? null,
          expectedStatus: document.status,
          expectedErrorCode: document.errorCode ?? null,
        }),
      },
    );
    if (!claimed) throw new KnowledgeBaseError('KNOWLEDGE_BASE_REINDEXING', 409);
    const context = indexingLogContext(principal, knowledgeBase, claimed);
    logger.info('[knowledge-bases] INDEX_RUN_CREATED', { ...context, event: 'INDEX_RUN_CREATED' });
    logger.info('[knowledge-bases] INDEX_RUN_CLAIMED', { ...context, event: 'INDEX_RUN_CLAIMED' });
    return claimed;
  }

  async function indexStoredDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    profile: EmbeddingProfileDTO,
    document: KnowledgeBaseDocumentDTO,
    request: KnowledgeBaseRuntimeRequest,
    claimedRun?: KnowledgeBaseDocumentDTO,
  ): Promise<KnowledgeBaseDocumentDTO> {
    const run =
      claimedRun ?? (await claimDocumentIndex(principal, knowledgeBase, profile, document));
    const indexingRunId = run.indexingRunId!;
    const trace = indexingLogContext(principal, knowledgeBase, run);
    const startedAt = run.indexingStartedAt ?? run.indexingProgress!.startedAt;
    const configurationFingerprint = run.indexingConfigurationFingerprint!;
    let failedStage: KnowledgeFailureStage = 'PENDING';
    let file: IMongoFile | null = null;
    const expected = {
      expectedIndexingRunId: indexingRunId,
      expectedRevision: run.retrievalRevision ?? null,
      expectedIndexingStatus: 'RUNNING' as const,
      expectedCancelRequestedAt: null,
      expectedDeleteRequestedAt: null,
      expectedConfigurationFingerprint: configurationFingerprint,
    };
    const assertRunActive = async (): Promise<void> => {
      const current = await deps.getKnowledgeBaseDocument(
        ownerScope(principal),
        knowledgeBase.id,
        document.id,
      );
      if (!current || current.indexingRunId !== indexingRunId) throw new KnowledgeIndexStaleError();
      if (current.deleteRequestedAt) throw new KnowledgeIndexStaleError();
      if (
        current.cancelRequestedAt ||
        current.indexingStatus === 'CANCEL_REQUESTED' ||
        current.indexingStatus === 'CANCELLING' ||
        current.indexingStatus === 'CANCELLED'
      )
        throw new KnowledgeIndexCancelledError();
      if (
        current.indexingStatus !== 'RUNNING' ||
        current.indexingConfigurationFingerprint !== configurationFingerprint
      )
        throw new KnowledgeIndexStaleError();
      const currentBase = await deps.getKnowledgeBase(ownerScope(principal), knowledgeBase.id);
      if (
        !currentBase ||
        indexingConfigurationFingerprint(currentBase, profile) !== configurationFingerprint
      )
        throw new KnowledgeIndexStaleError();
    };
    const onProgress: KnowledgeProgressReporter = async (update) => {
      if (
        update.stage === 'PENDING' ||
        update.stage === 'PARSING' ||
        update.stage === 'CHUNKING' ||
        update.stage === 'EMBEDDING' ||
        update.stage === 'INDEXING' ||
        update.stage === 'COMMITTING'
      ) {
        failedStage = update.stage;
      }
      await assertRunActive();
      const updated = await deps.updateKnowledgeBaseDocumentState(
        ownerScope(principal),
        knowledgeBase.id,
        document.id,
        {
          ...expected,
          indexingProgress: knowledgeProgress(indexingRunId, startedAt, update),
        },
      );
      if (!updated) {
        await assertRunActive();
        throw new KnowledgeIndexStaleError();
      }
      logger.info('[knowledge-bases] INDEX_RUN_STAGE_CHANGED', {
        ...trace,
        event: 'INDEX_RUN_STAGE_CHANGED',
        stage: update.stage,
        revision: updated.pendingRevision ?? indexingRunId,
      });
    };
    const heartbeat = setInterval(() => {
      void deps
        .updateKnowledgeBaseDocumentState(ownerScope(principal), knowledgeBase.id, document.id, {
          expectedIndexingRunId: indexingRunId,
          expectedConfigurationFingerprint: configurationFingerprint,
          indexingHeartbeatAt: new Date().toISOString(),
        })
        .catch(() =>
          logger.warn('[knowledge-bases] Indexing heartbeat persistence failed', {
            tenantId: principal.tenantId,
            knowledgeBaseId: knowledgeBase.id,
            documentId: document.id,
            fileId: document.fileId,
            indexingRunId,
            revision: run.pendingRevision,
            stage: failedStage,
            stableErrorCode: 'INDEX_HEARTBEAT_PERSIST_FAILED',
          }),
        );
    }, 15_000);
    heartbeat.unref();
    try {
      await assertRunActive();
      file = await deps.findFileByIdForTenant(document.fileId, principal.tenantId, {
        ...(!isShared(principal) && { user: principal.ownerUserId }),
      });
      if (!file) {
        throw new KnowledgeBaseError('SOURCE_FILE_NOT_FOUND', 404, document.id);
      }
      if (!deps.processing)
        await deps.rag.deleteFile({
          principal: ragPrincipal(principal, knowledgeBase, 'INDEX'),
          fileId: file.file_id,
        });
      await onProgress({ stage: 'PARSING' });
      let stream: Readable;
      try {
        stream = await deps.openStoredFile(request, file);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        throw new KnowledgeBaseError(
          code === 'ENOENT' ? 'SOURCE_FILE_NOT_FOUND' : 'SOURCE_FILE_UNREADABLE',
          code === 'ENOENT' ? 404 : 422,
          document.id,
        );
      }
      const indexed = await processDocumentIndex(
        principal,
        knowledgeBase,
        profile,
        run,
        file,
        stream,
        onProgress,
      );
      await onProgress({ stage: 'COMMITTING' });
      await assertRunActive();
      await deps.updateFileForTenant(
        { file_id: file.file_id, embedded: true },
        principal.tenantId,
        { ...(!isShared(principal) && { user: principal.ownerUserId }) },
      );
      const updated = await deps.updateKnowledgeBaseDocumentState(
        ownerScope(principal),
        knowledgeBase.id,
        document.id,
        {
          status: 'READY',
          ...indexed,
          ...expected,
          indexingStatus: 'READY',
          indexingProgress: knowledgeProgress(indexingRunId, startedAt, { stage: 'READY' }),
          indexingHeartbeatAt: new Date().toISOString(),
          indexingTerminalAt: new Date().toISOString(),
          indexedFingerprint: profile.embeddingFingerprint,
          indexedAt: new Date(),
          failedStage: null,
          errorCode: null,
          errorMessage: null,
        },
      );
      if (!updated) {
        await assertRunActive();
        throw new KnowledgeIndexStaleError();
      }
      logger.info('[knowledge-bases] INDEX_RUN_COMMITTED', {
        ...trace,
        event: 'INDEX_RUN_COMMITTED',
        tenantId: principal.tenantId,
        knowledgeBaseId: knowledgeBase.id,
        documentId: document.id,
        indexingRunId,
        revision: updated.retrievalRevision,
        stage: 'READY',
        terminalStatus: 'READY',
      });
      if (deps.onDocumentIndexCommitted) {
        await deps
          .onDocumentIndexCommitted({
            principal,
            knowledgeBase,
            document: updated,
          })
          .catch(() =>
            logger.warn('[knowledge-bases] Post-commit notification failed', {
              knowledgeBaseId: knowledgeBase.id,
              documentId: document.id,
              indexingRunId,
            }),
          );
      }
      return updated;
    } catch (error) {
      let pendingCleanupStatus: 'CLEANED' | 'RETRY_REQUIRED' = 'CLEANED';
      const terminal = await deps
        .getKnowledgeBaseDocument(ownerScope(principal), knowledgeBase.id, document.id)
        .catch(() => null);
      if (terminal?.indexingRunId === indexingRunId && terminal.indexingStatus === 'READY') {
        logger.warn('[knowledge-bases] INDEX_RUN_LATE_RESULT_IGNORED', {
          ...trace,
          event: 'INDEX_RUN_LATE_RESULT_IGNORED',
          stage: 'READY',
          revision: terminal.retrievalRevision,
          terminalStatus: 'READY',
          stableErrorCode: 'INDEX_COMMIT_RESPONSE_LOST',
        });
        return terminal;
      }
      if (deps.processing && run.pendingRevision && file) {
        // A build revision is unique per run. Cleanup cannot touch the active
        // snapshot or a newer run, including late writes after document deletion.
        try {
          const current = await deps.getKnowledgeBaseDocument(
            ownerScope(principal),
            knowledgeBase.id,
            document.id,
          );
          // A commit response can be lost after Mongo persisted it. Never roll
          // back that active revision on an ambiguous transport failure.
          if (current?.retrievalRevision !== run.pendingRevision) {
            pendingCleanupStatus = await cleanupPendingRevision(
              principal,
              knowledgeBase,
              run,
              run.pendingRevision,
              run.pendingArtifactRefs ?? [],
            );
            if (pendingCleanupStatus === 'RETRY_REQUIRED') throw new Error('Cleanup incomplete');
          }
        } catch {
          logger.warn('[knowledge-bases] Inactive revision cleanup deferred', {
            documentId: document.id,
            indexingRunId,
          });
        }
      }
      if (!deps.processing && file) {
        await deps.rag
          .deleteFile({
            principal: ragPrincipal(principal, knowledgeBase, 'INDEX'),
            fileId: file.file_id,
          })
          .catch(() => undefined);
      }
      if (error instanceof KnowledgeIndexCancelledError) {
        let current = await deps.getKnowledgeBaseDocument(
          ownerScope(principal),
          knowledgeBase.id,
          document.id,
        );
        if (
          current?.indexingRunId === indexingRunId &&
          current.indexingStatus === 'CANCEL_REQUESTED'
        ) {
          current =
            (await deps.updateKnowledgeBaseDocumentState(
              ownerScope(principal),
              knowledgeBase.id,
              document.id,
              {
                expectedIndexingRunId: indexingRunId,
                expectedIndexingStatus: 'CANCEL_REQUESTED',
                expectedRevision: run.retrievalRevision ?? null,
                indexingStatus: 'CANCELLING',
                indexingProgress: knowledgeProgress(indexingRunId, startedAt, {
                  stage: 'CANCELLING',
                }),
              },
            )) ?? current;
        }
        if (current?.indexingRunId === indexingRunId) {
          if (!run.retrievalRevision) {
            if (current.deleteRequestedAt) {
              await cleanupDeletedDocument(principal, knowledgeBase, current, request);
            }
          } else {
            const terminalAt = new Date().toISOString();
            await deps.updateKnowledgeBaseDocumentState(
              ownerScope(principal),
              knowledgeBase.id,
              document.id,
              {
                expectedIndexingRunId: indexingRunId,
                expectedRevision: run.retrievalRevision,
                indexingStatus: 'CANCELLED',
                indexingProgress: knowledgeProgress(indexingRunId, startedAt, {
                  stage: 'CANCELLED',
                }),
                ...(pendingCleanupStatus === 'CLEANED' && {
                  pendingRevision: null,
                  pendingArtifactRefs: [],
                }),
                indexingHeartbeatAt: terminalAt,
                indexingTerminalAt: terminalAt,
                status: 'READY',
                cleanupStatus: pendingCleanupStatus,
                cleanupUpdatedAt: terminalAt,
                cleanupErrorCode:
                  pendingCleanupStatus === 'CLEANED' ? null : 'KNOWLEDGE_CLEANUP_FAILED',
                failedStage: null,
                errorCode: null,
                errorMessage: null,
              },
            );
          }
        }
        logger.info('[knowledge-bases] INDEX_RUN_CANCELLED', {
          ...trace,
          event: 'INDEX_RUN_CANCELLED',
          tenantId: principal.tenantId,
          knowledgeBaseId: knowledgeBase.id,
          documentId: document.id,
          indexingRunId,
          revision: run.pendingRevision,
          stage: 'CANCELLED',
          terminalStatus: 'CANCELLED',
          reason: 'USER_CANCELLED',
          cleanupStatus: pendingCleanupStatus,
        });
      } else {
        // /knowledge/embed performs embedding AND pgvector writes. The RAG
        // boundary already distinguishes its vector write failure explicitly.
        if (
          error instanceof KnowledgeBaseRagError &&
          error.code === 'KNOWLEDGE_VECTOR_WRITE_FAILED'
        ) {
          failedStage = 'INDEXING';
        }
        const stale = error instanceof KnowledgeIndexStaleError;
        const latest = stale
          ? await deps.getKnowledgeBaseDocument(
              ownerScope(principal),
              knowledgeBase.id,
              document.id,
            )
          : null;
        const invalidated =
          stale &&
          (!latest ||
            latest.indexingRunId !== indexingRunId ||
            Boolean(latest.deleteRequestedAt) ||
            latest.indexingStatus === 'CANCELLED');
        const stableErrorCode = indexingFailureCode(error, failedStage);
        const diagnostics = {
          ...trace,
          event: 'INDEX_RUN_FAILED',
          tenantId: principal.tenantId,
          knowledgeBaseId: knowledgeBase.id,
          documentId: document.id,
          fileId: file?.file_id ?? document.fileId,
          indexingRunId,
          revision: run.pendingRevision ?? indexingRunId,
          stage: failedStage,
          terminalStatus: 'ERROR',
          errorCode: stableErrorCode,
          stableErrorCode,
          failedStage,
          sanitizedReason: sanitizedIndexingFailureReason(failedStage),
          sanitizedError: sanitizedIndexingFailureReason(failedStage),
          errorType: error instanceof Error ? error.name : 'UnknownError',
          downstreamService: 'rag_api',
          ...indexingFailureDiagnostics(error),
        };
        if (invalidated) {
          logger.info('[knowledge-bases] INDEX_RUN_TERMINATED', {
            ...diagnostics,
            event: 'INDEX_RUN_TERMINATED',
            reason: latest?.deleteRequestedAt ? 'DOCUMENT_DELETED' : 'RUN_INVALIDATED',
            terminalStatus: latest?.indexingStatus ?? 'DELETED',
            cleanupStatus: latest?.cleanupStatus ?? 'PENDING',
          });
        } else if (stale) {
          logger.warn('[knowledge-bases] INDEX_RUN_STALE', diagnostics);
        } else {
          logger.error('[knowledge-bases] Document indexing failed', diagnostics);
        }
        if (!invalidated) {
          await markDocumentError(
            principal,
            knowledgeBase.id,
            document.id,
            error,
            run.retrievalRevision ?? null,
            run,
            failedStage,
          );
          if (error && typeof error === 'object') reportedIndexFailures.add(error);
        }
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function reindexDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseDocumentView> {
    if (isManaged(principal)) requireSharedManager(principal);
    const { knowledgeBase, profile } = await requireOperationalKnowledgeBase(
      principal,
      knowledgeBaseId,
    );
    const { document } = await requireDocumentAndFile(principal, knowledgeBase.id, documentId);
    const run = await claimDocumentIndex(principal, knowledgeBase, profile, document);
    const operationKey = indexOperationKey(
      principal,
      knowledgeBase.id,
      document.id,
      run.indexingRunId!,
    );
    const runtimeRequest = detachKnowledgeRuntimeRequest(request, principal);
    launchIndexOperation(
      operationKey,
      {
        tenantId: principal.tenantId,
        knowledgeBaseId: knowledgeBase.id,
        documentId: document.id,
        fileId: document.fileId,
        indexingRunId: run.indexingRunId!,
        revision: run.pendingRevision,
      },
      async () => {
        const readyDocument = await indexStoredDocument(
          principal,
          knowledgeBase,
          profile,
          document,
          runtimeRequest,
          run,
        );
        await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
          expectedStatus: knowledgeBase.status,
          expectedEmbeddingProfileId: knowledgeBase.embeddingProfileId,
          status: 'READY',
          lastIndexedAt: readyDocument.indexedAt,
          lastErrorCode: null,
        });
      },
    );
    return (await decorateDocuments(principal, [run]))[0];
  }

  async function cancelDocumentIndex(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    indexingRunId: string,
    request: KnowledgeBaseRuntimeRequest = {} as KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseDocumentView> {
    if (isManaged(principal)) requireSharedManager(principal);
    const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
    const document = await deps.getKnowledgeBaseDocument(
      ownerScope(principal),
      knowledgeBase.id,
      documentId,
    );
    if (!document)
      throw new KnowledgeBaseError('KNOWLEDGE_INDEX_ALREADY_COMPLETED', 409, documentId);
    if (document.deleteRequestedAt) return (await decorateDocuments(principal, [document]))[0];
    if (document.indexingRunId !== indexingRunId)
      throw new KnowledgeBaseError('KNOWLEDGE_INDEX_ALREADY_COMPLETED', 409, document.id);
    if (
      document.indexingStatus === 'CANCEL_REQUESTED' ||
      document.indexingStatus === 'CANCELLING' ||
      document.indexingStatus === 'CANCELLED'
    )
      return (await decorateDocuments(principal, [document]))[0];
    if (document.indexingStatus !== 'RUNNING')
      throw new KnowledgeBaseError('KNOWLEDGE_INDEX_ALREADY_COMPLETED', 409, document.id);
    const requestedAt = new Date().toISOString();
    const updated = await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBase.id,
      document.id,
      {
        expectedIndexingRunId: indexingRunId,
        expectedIndexingStatus: 'RUNNING',
        expectedRevision: document.retrievalRevision ?? null,
        expectedCancelRequestedAt: null,
        indexingStatus: 'CANCEL_REQUESTED',
        cancelRequestedAt: requestedAt,
        indexingHeartbeatAt: requestedAt,
        indexingProgress: knowledgeProgress(
          indexingRunId,
          document.indexingStartedAt ?? document.indexingProgress?.startedAt ?? requestedAt,
          { stage: 'CANCEL_REQUESTED' },
        ),
      },
    );
    if (!updated)
      throw new KnowledgeBaseError('KNOWLEDGE_INDEX_ALREADY_COMPLETED', 409, document.id);
    logger.info('[knowledge-bases] INDEX_RUN_CANCEL_REQUESTED', {
      tenantId: principal.tenantId,
      knowledgeBaseId: knowledgeBase.id,
      documentId: document.id,
      indexingRunId,
      revision: document.pendingRevision,
      stage: 'CANCEL_REQUESTED',
      terminalStatus: 'CANCEL_REQUESTED',
      cleanupStatus: 'PENDING',
    });
    cancelParseWorker(
      principal,
      knowledgeBase,
      document.id,
      indexingRunId,
      'USER_CANCELLED',
      document,
    );
    const terminalAt = new Date().toISOString();
    const firstUpload = !document.retrievalRevision;
    const terminal = await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBase.id,
      document.id,
      {
        expectedIndexingRunId: indexingRunId,
        expectedIndexingStatus: 'CANCEL_REQUESTED',
        expectedRevision: document.retrievalRevision ?? null,
        indexingStatus: 'CANCELLED',
        indexingProgress: knowledgeProgress(
          indexingRunId,
          document.indexingStartedAt ?? document.indexingProgress?.startedAt ?? requestedAt,
          { stage: 'CANCELLED' },
        ),
        indexingTerminalAt: terminalAt,
        indexingHeartbeatAt: terminalAt,
        cleanupStatus: 'PENDING',
        cleanupUpdatedAt: terminalAt,
        cleanupErrorCode: null,
        ...(firstUpload
          ? {
              deleteRequestedAt: terminalAt,
              deleteRunId: randomUUID(),
              deleteReason: 'USER_CANCELLED' as const,
              invalidatedIndexingRunId: indexingRunId,
              status: 'ERROR' as const,
            }
          : { status: 'READY' as const, errorCode: null, errorMessage: null }),
      },
    );
    if (!terminal)
      throw new KnowledgeBaseError('KNOWLEDGE_INDEX_ALREADY_COMPLETED', 409, document.id);
    const runtimeRequest = detachKnowledgeRuntimeRequest(request, principal);
    const cleanupKey = cleanupOperationKey(
      principal,
      knowledgeBase.id,
      document.id,
      firstUpload ? terminal.deleteRunId : indexingRunId,
    );
    launchCleanupOperation(
      cleanupKey,
      {
        tenantId: principal.tenantId,
        knowledgeBaseId: knowledgeBase.id,
        documentId: document.id,
        indexingRunId,
        revision: terminal.pendingRevision,
        reason: 'USER_CANCELLED',
      },
      () =>
        cleanupAfterIndexOperation(principal, knowledgeBase.id, document.id, indexingRunId, () =>
          firstUpload
            ? cleanupDeletedDocument(principal, knowledgeBase, terminal, runtimeRequest)
            : cleanupCancelledReindex(principal, knowledgeBase, terminal),
        ),
    );
    return (await decorateDocuments(principal, [terminal]))[0];
  }

  async function rebuildKnowledgeBaseWithProfile(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    profile: EmbeddingProfileDTO,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseView> {
    const documents = await deps.listKnowledgeBaseDocuments(
      ownerScope(principal),
      knowledgeBase.id,
    );
    const resolved: Array<{ document: KnowledgeBaseDocumentDTO; file: IMongoFile }> = [];
    for (const document of documents) {
      const file = await deps.findFileByIdForTenant(document.fileId, principal.tenantId, {
        ...(!isShared(principal) && { user: principal.ownerUserId }),
      });
      if (!file) {
        const error = new KnowledgeBaseError('KNOWLEDGE_BASE_FILE_NOT_FOUND', 404, document.id);
        const terminalAt = new Date().toISOString();
        const runId = randomUUID();
        await deps.updateKnowledgeBaseDocumentState(
          ownerScope(principal),
          knowledgeBase.id,
          document.id,
          {
            expectedIndexingRunId: document.indexingRunId ?? null,
            expectedRevision: document.retrievalRevision ?? null,
            status: document.status === 'READY' ? 'READY' : 'ERROR',
            indexingRunId: runId,
            indexingStatus: 'ERROR',
            failedStage: 'PENDING',
            indexingProgress: knowledgeProgress(runId, terminalAt, {
              stage: 'ERROR',
              message: error.code,
            }),
            indexingHeartbeatAt: terminalAt,
            indexingTerminalAt: terminalAt,
            errorCode: error.code,
            errorMessage: 'The source file is no longer available.',
          },
        );
        throw error;
      }
      resolved.push({ document, file });
    }
    const jobs: Promise<void>[] = [];
    const runs: Array<{ documentId: string; runId: string }> = [];
    const runtimeRequest = detachKnowledgeRuntimeRequest(request, principal);
    for (const { document } of resolved) {
      const run = await claimDocumentIndex(principal, knowledgeBase, profile, document);
      const operationKey = indexOperationKey(
        principal,
        knowledgeBase.id,
        document.id,
        run.indexingRunId!,
      );
      runs.push({ documentId: document.id, runId: run.indexingRunId! });
      jobs.push(
        launchIndexOperation(
          operationKey,
          {
            tenantId: principal.tenantId,
            knowledgeBaseId: knowledgeBase.id,
            documentId: document.id,
            fileId: document.fileId,
            indexingRunId: run.indexingRunId!,
            revision: run.pendingRevision,
          },
          async () => {
            await indexStoredDocument(
              principal,
              knowledgeBase,
              profile,
              document,
              runtimeRequest,
              run,
            );
          },
        ),
      );
    }
    void Promise.all(jobs).then(async () => {
      const current = await deps.listKnowledgeBaseDocuments(
        ownerScope(principal),
        knowledgeBase.id,
      );
      const ready = runs.every(({ documentId, runId }) => {
        const document = current.find((candidate) => candidate.id === documentId);
        return (
          document?.status === 'READY' &&
          document.indexingRunId === runId &&
          document.indexingStatus === 'READY' &&
          document.indexedFingerprint === profile.embeddingFingerprint
        );
      });
      const latest = current.reduce<Date | null>(
        (value, document) =>
          document.indexedAt && (!value || document.indexedAt > value) ? document.indexedAt : value,
        null,
      );
      const status = ready || knowledgeBase.status === 'READY' ? 'READY' : 'ERROR';
      await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
        expectedStatus: knowledgeBase.status,
        expectedEmbeddingProfileId: profile.id,
        status,
        ...(ready && {
          embeddingFingerprint: profile.embeddingFingerprint,
          lastIndexedAt: latest,
          incrementIndexVersion: true,
        }),
        lastErrorCode: ready ? null : 'KNOWLEDGE_BASE_REINDEX_FAILED',
      });
    });
    return getKnowledgeBase(principal, knowledgeBase.id);
  }

  async function reindexKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseView> {
    if (isManaged(principal)) requireSharedManager(principal);
    const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
    if (knowledgeBase.status === 'DELETING')
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_DELETING', 409);
    const profile = await requireReadyProfile(principal, knowledgeBase.embeddingProfileId);
    const reindexing = await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
      expectedStatus: knowledgeBase.status,
      expectedEmbeddingProfileId: profile.id,
      status:
        knowledgeBase.status === 'READY' &&
        knowledgeBase.embeddingFingerprint === profile.embeddingFingerprint
          ? 'READY'
          : 'REINDEXING',
      lastErrorCode: null,
    });
    if (!reindexing) throw new KnowledgeBaseError('KNOWLEDGE_BASE_NOT_FOUND', 404);
    return rebuildKnowledgeBaseWithProfile(principal, reindexing, profile, request);
  }

  async function changeEmbeddingProfile(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    input: { embeddingProfileId: string; reindex: boolean },
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<KnowledgeBaseView> {
    if (isManaged(principal)) requireSharedManager(principal);
    const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
    const profile = await requireReadyProfile(principal, input.embeddingProfileId);
    if (
      profile.id === knowledgeBase.embeddingProfileId &&
      profile.embeddingFingerprint === knowledgeBase.embeddingFingerprint
    ) {
      return getKnowledgeBase(principal, knowledgeBase.id);
    }
    const documents = await deps.listKnowledgeBaseDocuments(
      ownerScope(principal),
      knowledgeBase.id,
    );
    if (documents.length > 0 && !input.reindex) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_EMBEDDING_CHANGE_REINDEX_REQUIRED', 409);
    }
    const switched = await deps.switchKnowledgeBaseEmbeddingProfile(
      ownerScope(principal),
      knowledgeBase.id,
      {
        expectedEmbeddingProfileId: knowledgeBase.embeddingProfileId,
        embeddingProfileId: profile.id,
        embeddingFingerprint: profile.embeddingFingerprint,
        status: documents.length > 0 ? 'REINDEXING' : 'READY',
      },
    );
    if (!switched) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_CONFIGURATION_CHANGED', 409);
    }
    if (documents.length === 0) {
      return getKnowledgeBase(principal, switched.id);
    }
    return rebuildKnowledgeBaseWithProfile(principal, switched, profile, request);
  }

  async function cleanupCancelledReindex(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    document: KnowledgeBaseDocumentDTO,
  ): Promise<void> {
    const cleanupStartedAt = new Date().toISOString();
    const claimedCleanup = await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBase.id,
      document.id,
      {
        expectedIndexingRunId: document.indexingRunId ?? null,
        expectedRevision: document.retrievalRevision ?? null,
        expectedIndexingStatus: 'CANCELLED',
        cleanupStatus: 'RUNNING',
        cleanupUpdatedAt: cleanupStartedAt,
      },
    );
    if (!claimedCleanup) return;
    const cleanupStatus = await cleanupPendingRevision(
      principal,
      knowledgeBase,
      document,
      document.pendingRevision,
      document.pendingArtifactRefs ?? [],
    );
    const cleanupUpdatedAt = new Date().toISOString();
    const updated = await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBase.id,
      document.id,
      {
        expectedIndexingRunId: document.indexingRunId ?? null,
        expectedRevision: document.retrievalRevision ?? null,
        expectedDeleteRequestedAt: null,
        expectedIndexingStatus: 'CANCELLED',
        indexingStatus: 'CANCELLED',
        cleanupStatus,
        cleanupUpdatedAt,
        cleanupErrorCode: cleanupStatus === 'CLEANED' ? null : 'KNOWLEDGE_CLEANUP_FAILED',
        ...(cleanupStatus === 'CLEANED' && {
          pendingRevision: null,
          pendingArtifactRefs: [],
        }),
      },
    );
    logger.info('[knowledge-bases] INDEX_RUN_CANCELLED', {
      ...indexingLogContext(principal, knowledgeBase, document),
      event: 'INDEX_RUN_CANCELLED',
      tenantId: principal.tenantId,
      knowledgeBaseId: knowledgeBase.id,
      documentId: document.id,
      indexingRunId: document.indexingRunId,
      revision: document.pendingRevision,
      stage: 'CANCELLED',
      reason: 'USER_CANCELLED',
      terminalStatus: 'CANCELLED',
      cleanupStatus: updated?.cleanupStatus ?? cleanupStatus,
    });
    if (cleanupStatus === 'RETRY_REQUIRED') {
      throw new KnowledgeBaseError('KNOWLEDGE_CLEANUP_FAILED', 502, document.id);
    }
  }

  async function cleanupDeletedDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    document: KnowledgeBaseDocumentDTO,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<void> {
    const current = await deps.getKnowledgeBaseDocument(
      ownerScope(principal),
      knowledgeBase.id,
      document.id,
    );
    if (!current) return;
    if (!current.deleteRequestedAt || current.deleteRunId !== document.deleteRunId) return;
    const deletionReason = current.deleteReason ?? 'DOCUMENT_DELETED';
    const cleanupStartedAt = new Date().toISOString();
    await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBase.id,
      current.id,
      {
        expectedIndexingRunId: current.indexingRunId ?? null,
        expectedDeleteRequestedAt: current.deleteRequestedAt,
        expectedDeleteRunId: current.deleteRunId ?? null,
        cleanupStatus: 'RUNNING',
        cleanupUpdatedAt: cleanupStartedAt,
        cleanupErrorCode: null,
      },
    );
    const file = await deps.findFileByIdForTenant(current.fileId, principal.tenantId, {
      ...(!isManaged(principal) && { user: principal.ownerUserId }),
    });
    const cleanupTasks: Array<{ service: string; cleanup: Promise<void> }> = [
      {
        service: 'rag_api',
        cleanup: deps.rag.deleteFile({
          principal: ragPrincipal(principal, knowledgeBase, 'INDEX'),
          fileId: current.fileId,
        }),
      },
    ];
    if (deps.processing) {
      const lexicalRevision = current.retrievalRevision ?? current.pendingRevision;
      if (lexicalRevision) {
        cleanupTasks.push({
          service: 'meilisearch',
          cleanup: deps.processing.lexical.remove({
            tenantId: principal.tenantId,
            documents: [
              {
                knowledgeBaseId: knowledgeBase.id,
                documentId: current.id,
                retrievalRevision: lexicalRevision,
              },
            ],
          }),
        });
      }
      for (const reference of new Set([
        current.artifactRef,
        ...(current.pendingArtifactRefs ?? []),
      ])) {
        if (reference)
          cleanupTasks.push({
            service: 'artifacts',
            cleanup: deps.processing.artifacts.remove(reference, principal.tenantId),
          });
      }
    }
    if (file?.context === 'knowledge_base') {
      const isProvisioned =
        knowledgeBase.platformCatalogId || knowledgeBase.platformSourceKnowledgeBaseId;
      cleanupTasks.push({
        service: 'file_storage',
        cleanup: isProvisioned
          ? deps.deleteFilesForTenant([file.file_id], principal.tenantId).then(() => undefined)
          : deps.deleteStoredFile(
              detachKnowledgeRuntimeRequest(request, {
                ...principal,
                ownerUserId: file.user.toString(),
              }),
              file,
            ),
      });
    }
    const cleanupResults = await Promise.allSettled(cleanupTasks.map((task) => task.cleanup));
    if (cleanupResults.some((result) => result.status === 'rejected')) {
      for (const [index, result] of cleanupResults.entries()) {
        if (result.status !== 'rejected') continue;
        logger.warn('[knowledge-bases] Document cleanup failed', {
          tenantId: principal.tenantId,
          knowledgeBaseId: knowledgeBase.id,
          documentId: current.id,
          downstreamService: cleanupTasks[index].service,
          stableErrorCode: 'KNOWLEDGE_CLEANUP_FAILED',
          ...indexingFailureDiagnostics(result.reason),
          ...(result.reason instanceof KnowledgeLexicalError && {
            meiliCode: result.reason.meiliCode,
            taskUid: result.reason.taskUid,
            taskStatus: result.reason.taskStatus,
          }),
        });
      }
      await deps.updateKnowledgeBaseDocumentState(
        ownerScope(principal),
        knowledgeBase.id,
        current.id,
        {
          expectedIndexingRunId: current.indexingRunId ?? null,
          expectedDeleteRequestedAt: current.deleteRequestedAt,
          expectedDeleteRunId: current.deleteRunId ?? null,
          cleanupStatus: 'RETRY_REQUIRED',
          cleanupUpdatedAt: new Date().toISOString(),
          cleanupErrorCode: 'KNOWLEDGE_CLEANUP_FAILED',
        },
      );
      logger.warn('[knowledge-bases] INDEX_RUN_CLEANUP_RETRY_REQUIRED', {
        tenantId: principal.tenantId,
        knowledgeBaseId: knowledgeBase.id,
        documentId: current.id,
        indexingRunId: current.invalidatedIndexingRunId,
        revision: current.pendingRevision,
        stage: 'CLEANUP',
        reason: deletionReason,
        terminalStatus: 'CANCELLED',
        cleanupStatus: 'RETRY_REQUIRED',
      });
      throw new KnowledgeBaseError('KNOWLEDGE_CLEANUP_FAILED', 502, current.id);
    }
    await deps.deleteKnowledgeBaseDocumentRecord(
      ownerScope(principal),
      knowledgeBase.id,
      current.id,
    );
    logger.info('[knowledge-bases] INDEX_RUN_CLEANED', {
      ...indexingLogContext(principal, knowledgeBase, current),
      event: 'INDEX_RUN_CLEANED',
      tenantId: principal.tenantId,
      knowledgeBaseId: knowledgeBase.id,
      documentId: current.id,
      indexingRunId: current.invalidatedIndexingRunId,
      revision: current.pendingRevision,
      stage: 'CLEANUP',
      reason: deletionReason,
      terminalStatus: 'CANCELLED',
      cleanupStatus: 'CLEANED',
    });
  }

  async function requestDocumentDeletion(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    document: KnowledgeBaseDocumentDTO,
    request: KnowledgeBaseRuntimeRequest,
    reason: 'DOCUMENT_DELETED' | 'KNOWLEDGE_BASE_DELETED',
  ): Promise<{ tombstone: KnowledgeBaseDocumentDTO; cleanup: Promise<void> } | null> {
    if (document.deleteRequestedAt) {
      const cleanupKey = cleanupOperationKey(
        principal,
        knowledgeBase.id,
        document.id,
        document.deleteRunId,
      );
      const cleanup = launchCleanupOperation(
        cleanupKey,
        {
          tenantId: principal.tenantId,
          knowledgeBaseId: knowledgeBase.id,
          documentId: document.id,
          indexingRunId: document.invalidatedIndexingRunId,
          revision: document.pendingRevision,
          reason,
        },
        () =>
          cleanupAfterIndexOperation(
            principal,
            knowledgeBase.id,
            document.id,
            document.invalidatedIndexingRunId,
            () => cleanupDeletedDocument(principal, knowledgeBase, document, request),
          ),
      );
      return { tombstone: document, cleanup };
    }
    const requestedAt = new Date().toISOString();
    const deleteRunId = randomUUID();
    const invalidatedRunId = document.indexingRunId ?? null;
    const tombstone = await deps.updateKnowledgeBaseDocumentState(
      ownerScope(principal),
      knowledgeBase.id,
      document.id,
      {
        expectedIndexingRunId: document.indexingRunId ?? null,
        expectedRevision: document.retrievalRevision ?? null,
        expectedDeleteRequestedAt: null,
        deleteRequestedAt: requestedAt,
        deleteRunId,
        deleteReason: reason,
        invalidatedIndexingRunId: invalidatedRunId,
        cancelRequestedAt: document.cancelRequestedAt ?? requestedAt,
        status: 'ERROR',
        errorCode: 'DOCUMENT_DELETE_REQUESTED',
        errorMessage: null,
        indexingStatus: 'CANCELLED',
        indexingTerminalAt: requestedAt,
        cleanupStatus: 'PENDING',
        cleanupUpdatedAt: requestedAt,
        cleanupErrorCode: null,
      },
    );
    if (!tombstone) {
      const current = await deps.getKnowledgeBaseDocument(
        ownerScope(principal),
        knowledgeBase.id,
        document.id,
      );
      if (!current) return null;
      if (!current.deleteRequestedAt)
        throw new KnowledgeBaseError('KNOWLEDGE_BASE_REINDEXING', 409, document.id);
      return requestDocumentDeletion(principal, knowledgeBase, current, request, reason);
    }
    if (invalidatedRunId) {
      cancelParseWorker(principal, knowledgeBase, document.id, invalidatedRunId, reason, document);
    }
    logger.info('[knowledge-bases] INDEX_RUN_TERMINATED', {
      ...indexingLogContext(principal, knowledgeBase, document),
      event: 'INDEX_RUN_TERMINATED',
      tenantId: principal.tenantId,
      knowledgeBaseId: knowledgeBase.id,
      documentId: document.id,
      indexingRunId: invalidatedRunId,
      revision: document.pendingRevision,
      stage: document.indexingProgress?.stage ?? 'PENDING',
      reason,
      terminalStatus: 'CANCELLED',
      cleanupStatus: 'PENDING',
    });
    const cleanupKey = cleanupOperationKey(
      principal,
      knowledgeBase.id,
      document.id,
      tombstone.deleteRunId,
    );
    const cleanup = launchCleanupOperation(
      cleanupKey,
      {
        tenantId: principal.tenantId,
        knowledgeBaseId: knowledgeBase.id,
        documentId: document.id,
        indexingRunId: invalidatedRunId,
        revision: document.pendingRevision,
        reason,
      },
      () =>
        cleanupAfterIndexOperation(principal, knowledgeBase.id, document.id, invalidatedRunId, () =>
          cleanupDeletedDocument(principal, knowledgeBase, tombstone, request),
        ),
    );
    return { tombstone, cleanup };
  }

  async function deleteDocument(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    documentId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<void> {
    if (isManaged(principal)) requireSharedManager(principal);
    const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
    const document = await deps.getKnowledgeBaseDocument(
      ownerScope(principal),
      knowledgeBase.id,
      documentId,
    );
    if (!document) return;
    await requestDocumentDeletion(
      principal,
      knowledgeBase,
      document,
      detachKnowledgeRuntimeRequest(request, principal),
      'DOCUMENT_DELETED',
    );
  }

  async function deleteKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    request: KnowledgeBaseRuntimeRequest,
  ): Promise<void> {
    if (isManaged(principal)) requireSharedManager(principal);
    await withKnowledgeBaseLifecycle(knowledgeBaseId, async () => {
      const knowledgeBase = await requireKnowledgeBase(principal, knowledgeBaseId);
      await deleteKnowledgeBaseContents(principal, knowledgeBase, request, isPlatform(principal));
    });
  }

  async function deleteKnowledgeBaseContents(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    request: KnowledgeBaseRuntimeRequest,
    deleteDistribution = false,
  ): Promise<void> {
    const deleting = await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
      status: 'DELETING',
      lastErrorCode: null,
    });
    if (!deleting) throw new KnowledgeBaseError('KNOWLEDGE_BASE_NOT_FOUND', 404);
    try {
      await finishKnowledgeBaseDeletion(principal, deleting, request, deleteDistribution);
    } catch (error) {
      await deps.setKnowledgeBaseState(ownerScope(principal), knowledgeBase.id, {
        expectedStatus: 'DELETING',
        lastErrorCode: 'KNOWLEDGE_CLEANUP_FAILED',
      });
      throw error;
    }
  }

  async function finishKnowledgeBaseDeletion(
    principal: KnowledgeBasePrincipal,
    knowledgeBase: KnowledgeBaseDTO,
    request: KnowledgeBaseRuntimeRequest,
    deleteDistribution: boolean,
  ): Promise<void> {
    try {
      await deps.detachKnowledgeBaseBindings(principal.tenantId, knowledgeBase.id);
      if (deleteDistribution) {
        const copies = await deps.preparePlatformKnowledgeDeletion(
          ownerScope(principal),
          knowledgeBase.id,
        );
        for (const copy of copies) {
          await tenantStorage.run(
            { tenantId: copy.tenantId, userId: principal.ownerUserId },
            async () => {
              const copyPrincipal = { ...principal, tenantId: copy.tenantId };
              const provisioned = await deps.getKnowledgeBase(
                ownerScope(copyPrincipal),
                copy.knowledgeBaseId,
              );
              if (provisioned) {
                await deleteKnowledgeBaseContents(copyPrincipal, provisioned, request);
              }
            },
          );
        }
      }
    } catch (error) {
      if (error instanceof KnowledgeBaseError) throw error;
      logger.error('[knowledge-bases] Binding cleanup failed', {
        knowledgeBaseId: knowledgeBase.id,
        stableErrorCode: 'KNOWLEDGE_CLEANUP_FAILED',
      });
      throw new KnowledgeBaseError('KNOWLEDGE_CLEANUP_FAILED', 500);
    }
    const documents = await deps.listKnowledgeBaseDocuments(
      ownerScope(principal),
      knowledgeBase.id,
    );
    for (const document of documents) {
      const deletion = await requestDocumentDeletion(
        principal,
        knowledgeBase,
        document,
        detachKnowledgeRuntimeRequest(request, principal),
        'KNOWLEDGE_BASE_DELETED',
      );
      await deletion?.cleanup;
      const cleanupPending = await deps.getKnowledgeBaseDocument(
        ownerScope(principal),
        knowledgeBase.id,
        document.id,
      );
      if (cleanupPending?.cleanupStatus === 'RETRY_REQUIRED') {
        throw new KnowledgeBaseError('KNOWLEDGE_CLEANUP_FAILED', 502, document.id);
      }
    }
    try {
      if (isShared(principal)) {
        await deps.deleteKnowledgeBaseAccessGrants(principal.tenantId, knowledgeBase.id);
      }
      if (deleteDistribution) {
        await deps.finishPlatformKnowledgeDeletion(knowledgeBase.id);
      }
    } catch {
      logger.error('[knowledge-bases] Authority cleanup failed', {
        operation: 'delete_knowledge_base_authority_cleanup',
        knowledgeBaseId: knowledgeBase.id,
        downstream: 'mongo',
        stableErrorCode: 'KNOWLEDGE_CLEANUP_FAILED',
      });
      throw new KnowledgeBaseError('KNOWLEDGE_CLEANUP_FAILED', 500);
    }
    const deleted = await deps.deleteKnowledgeBaseRecord(ownerScope(principal), knowledgeBase.id);
    if (!deleted) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_NOT_FOUND', 404);
    }
  }

  async function searchKnowledgeBase(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    input: { query: string; topK: number },
  ): Promise<TKnowledgeBaseSearchResponse> {
    if (isShared(principal) && !(await hasRuntimeAccess(principal, knowledgeBaseId))) {
      throw new KnowledgeBaseError('KNOWLEDGE_BASE_ACCESS_REQUIRED', 403);
    }
    const { knowledgeBase, profile } = await requireOperationalKnowledgeBase(
      principal,
      knowledgeBaseId,
    );
    const documents = await deps.listKnowledgeBaseDocuments(
      ownerScope(principal),
      knowledgeBase.id,
    );
    const versionedDocuments = knowledgeBase.platformCatalogVersion
      ? documents.filter(
          (document) => document.platformCatalogVersion === knowledgeBase.platformCatalogVersion,
        )
      : [];
    const activeDocuments = versionedDocuments.length
      ? versionedDocuments
      : documents.filter((document) => document.platformCatalogVersion === undefined);
    const readyDocuments = activeDocuments.filter(
      (document) =>
        !document.deleteRequestedAt &&
        document.status === 'READY' &&
        document.indexedFingerprint === knowledgeBase.embeddingFingerprint,
    );
    if (readyDocuments.length === 0) {
      return { results: [] };
    }
    const files =
      (await deps.getFilesForTenant(principal.tenantId, {
        ...(!isShared(principal) && { user: principal.ownerUserId }),
        file_id: { $in: readyDocuments.map((document) => document.fileId) },
      })) ?? [];
    const documentByFileId = new Map(readyDocuments.map((document) => [document.fileId, document]));
    const queryPrincipal = createKnowledgeBaseQueryPrincipal({
      tenantId: principal.tenantId,
      actorUserId: principal.ownerUserId,
      knowledgeBase,
    });
    const fileByRagId = new Map(
      files.map((file) => [deps.rag.ragFileId(queryPrincipal, file.file_id), file]),
    );
    if (fileByRagId.size === 0) {
      return { results: [] };
    }
    const { matches, mode } = await retrieveKnowledge({
      rag: deps.rag,
      processing:
        knowledgeBase.processingSettings?.enhancedRetrieval === false ? undefined : deps.processing,
      principal: queryPrincipal,
      authority: { profileId: profile.id, fingerprint: knowledgeBase.embeddingFingerprint },
      documents: readyDocuments.filter((doc) => files.some((file) => file.file_id === doc.fileId)),
      query: input.query,
      topK: input.topK,
      tokenBudget: knowledgeBase.processingSettings?.knowledgeTokenLimit ?? 6000,
      revalidate: async () => {
        if (isShared(principal) && !(await hasRuntimeAccess(principal, knowledgeBase.id)))
          return false;
        await requireOperationalKnowledgeBase(principal, knowledgeBase.id);
        const current = await deps.listKnowledgeBaseDocuments(
          ownerScope(principal),
          knowledgeBase.id,
        );
        const currentVersioned = knowledgeBase.platformCatalogVersion
          ? current.filter(
              (document) =>
                document.platformCatalogVersion === knowledgeBase.platformCatalogVersion,
            )
          : [];
        const currentActive = currentVersioned.length
          ? currentVersioned
          : current.filter((document) => document.platformCatalogVersion === undefined);
        return readyDocuments.every((expected) =>
          currentActive.some(
            (doc) =>
              doc.id === expected.id &&
              !doc.deleteRequestedAt &&
              doc.status === 'READY' &&
              doc.retrievalRevision === expected.retrievalRevision &&
              doc.indexedFingerprint === expected.indexedFingerprint,
          ),
        );
      },
    });
    return {
      retrievalMode: mode,
      budget: {
        limit: knowledgeBase.processingSettings?.knowledgeTokenLimit ?? 6000,
        estimatedTokens: matches.reduce(
          (sum, match) => sum + Buffer.byteLength(match.text, 'utf8') + 128,
          0,
        ),
        counting: 'ESTIMATED',
        purpose: 'RETRIEVAL_TEST',
      },
      results: matches.reduce<KnowledgeBaseSearchResult[]>((results, match) => {
        const file = fileByRagId.get(match.ragFileId);
        const document = file ? documentByFileId.get(file.file_id) : undefined;
        if (!file || !document) {
          return results;
        }
        results.push({
          ...(match.mode && { mode: match.mode }),
          ...(match.methods && { methods: match.methods }),
          ...(match.sectionPath && { sectionPath: match.sectionPath }),
          ...(match.page != null && { page: match.page }),
          ...(match.pageStart != null && { pageStart: match.pageStart }),
          ...(match.pageEnd != null && { pageEnd: match.pageEnd }),
          ...(match.sourceType && { sourceType: match.sourceType }),
          ...(match.tableCaption && { tableCaption: match.tableCaption }),
          text: match.text,
          score: match.score,
          fileId: file.file_id,
          filename: file.filename,
          documentId: document.id,
        });
        return results;
      }, []),
    };
  }

  async function listAccessGrants(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
  ): Promise<Array<{ id: string; userId: string; name: string; email: string; username: string }>> {
    requireSharedManager(principal);
    await requireKnowledgeBase(principal, knowledgeBaseId);
    const grants = await deps.listKnowledgeBaseAccessGrants(principal.tenantId, knowledgeBaseId);
    const results = await Promise.all(
      grants.map(async (grant) => {
        const user = await deps.findTenantUser(principal.tenantId, grant.userId);
        return user
          ? {
              id: grant.id,
              userId: grant.userId,
              name: user.name ?? '',
              email: user.email ?? '',
              username: user.username ?? '',
            }
          : null;
      }),
    );
    return results.filter((value): value is NonNullable<typeof value> => value !== null);
  }

  async function grantAccess(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    userIds: string[],
  ): Promise<void> {
    requireSharedManager(principal);
    await requireKnowledgeBase(principal, knowledgeBaseId);
    const uniqueUserIds = [...new Set(userIds)];
    for (const userId of uniqueUserIds) {
      const user = await deps.findTenantUser(principal.tenantId, userId);
      if (!user) throw new KnowledgeBaseError('KNOWLEDGE_BASE_GRANT_USER_NOT_FOUND', 404);
    }
    await Promise.all(
      uniqueUserIds.map((userId) =>
        deps.grantKnowledgeBaseAccess({
          tenantId: principal.tenantId,
          knowledgeBaseId,
          userId,
          grantedByUserId: principal.ownerUserId,
        }),
      ),
    );
  }

  async function revokeAccess(
    principal: KnowledgeBasePrincipal,
    knowledgeBaseId: string,
    userId: string,
  ): Promise<void> {
    requireSharedManager(principal);
    await requireKnowledgeBase(principal, knowledgeBaseId);
    const deleted = await deps.revokeKnowledgeBaseAccess({
      tenantId: principal.tenantId,
      knowledgeBaseId,
      userId,
    });
    if (!deleted) throw new KnowledgeBaseError('KNOWLEDGE_BASE_GRANT_NOT_FOUND', 404);
  }

  return {
    listKnowledgeBases,
    getKnowledgeBase,
    createKnowledgeBase,
    updateKnowledgeBase,
    changeEmbeddingProfile,
    deleteKnowledgeBase,
    listDocuments,
    previewDocument,
    uploadDocument,
    deleteDocument,
    reindexDocument,
    cancelDocumentIndex,
    reindexKnowledgeBase,
    searchKnowledgeBase,
    listAccessGrants,
    grantAccess,
    revokeAccess,
  };
}
