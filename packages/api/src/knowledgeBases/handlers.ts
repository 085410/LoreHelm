import { logger } from '@lorehelm/data-schemas';
import type { Response } from 'express';
import { resolveRequestTenantId } from '~/middleware/tenant';
import type {
  KnowledgeBasePrincipal,
  KnowledgeBaseRuntimeRequest,
  KnowledgeBaseService,
} from './service';
import { KnowledgeBaseError } from './service';
import {
  changeKnowledgeBaseEmbeddingProfileSchema,
  createKnowledgeBaseSchema,
  searchKnowledgeBaseSchema,
  updateKnowledgeBaseSchema,
} from './validation';

export type KnowledgeBaseRequest = KnowledgeBaseRuntimeRequest & {
  tenantId?: string;
  canManageKnowledgeBases?: boolean;
  canManageKnowledgeCatalog?: boolean;
  user?: {
    id?: string;
    _id?: { toString(): string };
    tenantId?: string;
  };
};

export type KnowledgeBaseChangeReason = 'SETTINGS' | 'EMBEDDING_PROFILE' | 'DOCUMENT_REMOVED';

const ERROR_MESSAGES: Record<string, string> = {
  KNOWLEDGE_BASE_NOT_FOUND: 'Knowledge base not found.',
  KNOWLEDGE_BASE_DOCUMENT_NOT_FOUND: 'Knowledge base document not found.',
  KNOWLEDGE_BASE_EMBEDDING_PROFILE_NOT_AUTHORIZED: 'Embedding model is not available.',
  KNOWLEDGE_BASE_EMBEDDING_PROFILE_NOT_READY: 'Embedding model is not ready.',
  KNOWLEDGE_BASE_EMBEDDING_STALE: 'Embedding model configuration changed. Reindex is required.',
  KNOWLEDGE_BASE_REINDEXING: 'Knowledge base is being reindexed.',
  KNOWLEDGE_BASE_DELETING: 'Knowledge base cleanup is in progress.',
  KNOWLEDGE_BASE_ERROR: 'Knowledge base must be reindexed before it can be used.',
  KNOWLEDGE_BASE_CONFIGURATION_LOCKED: 'Configuration is locked after documents are added.',
  KNOWLEDGE_BASE_CONFIGURATION_CHANGED: 'Knowledge base configuration changed. Refresh and retry.',
  KNOWLEDGE_BASE_REINDEX_REQUIRED: 'Knowledge base settings changed. Reindex is required.',
  KNOWLEDGE_BASE_EMBEDDING_CHANGE_REINDEX_REQUIRED:
    'Changing the embedding model requires a full knowledge base reindex.',
  KNOWLEDGE_BASE_CHUNK_CONFIGURATION_INVALID: 'Chunk configuration is invalid.',
  KNOWLEDGE_BASE_FILE_REQUIRED: 'Select a file to upload.',
  KNOWLEDGE_BASE_FILE_TYPE_UNSUPPORTED: 'This file type is not supported.',
  KNOWLEDGE_BASE_FILE_NOT_FOUND: 'The source file is not available.',
  KNOWLEDGE_BASE_FILE_PERSIST_FAILED: 'The source file could not be stored.',
  KNOWLEDGE_BASE_DOCUMENT_INDEX_FAILED: 'Document indexing failed.',
  KNOWLEDGE_BASE_REINDEX_FAILED: 'Knowledge base reindexing failed.',
  KNOWLEDGE_INDEX_ALREADY_COMPLETED: 'The indexing run has already completed.',
  KNOWLEDGE_BASE_MANAGEMENT_REQUIRED: 'Knowledge base management permission is required.',
  KNOWLEDGE_BASE_ACCESS_REQUIRED: 'This account cannot use the knowledge base.',
  KNOWLEDGE_BASE_GRANT_USER_NOT_FOUND: 'The selected tenant user was not found.',
  KNOWLEDGE_BASE_GRANT_NOT_FOUND: 'Knowledge base access grant not found.',
  KNOWLEDGE_BASE_IN_USE: 'Knowledge base is used by an assistant.',
  PLATFORM_KNOWLEDGE_IN_USE: 'This knowledge base has assistant bindings or tenant distributions.',
  DOCUMENT_PROCESSING_FAILED: 'Document processing failed.',
  PARSER_FAILED: 'Document parsing failed.',
  SOURCE_FILE_NOT_FOUND: 'The source file is not available.',
  SOURCE_FILE_UNREADABLE: 'The source file cannot be read.',
  DOCUMENT_INDEX_FAILED: 'Core vector indexing failed.',
  EMBEDDING_PROVIDER_FAILED: 'Embedding generation failed.',
  VECTOR_INDEX_FAILED: 'Vector indexing failed.',
  LEXICAL_INDEX_FAILED: 'Lexical indexing failed.',
  UNKNOWN_INDEXING_FAILURE: 'Document processing failed.',
  KNOWLEDGE_CLEANUP_FAILED: 'Knowledge cleanup failed.',
  EMBEDDING_QUOTA_EXHAUSTED: 'Embedding model quota is exhausted.',
  EMBEDDING_AUTH_FAILED: 'Embedding model authentication failed.',
  EMBEDDING_MODEL_UNAVAILABLE: 'Embedding model is unavailable.',
  EMBEDDING_RATE_LIMITED: 'Embedding model requests are rate limited.',
  EMBEDDING_PROVIDER_TIMEOUT: 'Embedding model request timed out.',
  EMBEDDING_PROVIDER_TEMPORARY_FAILURE: 'Embedding model is temporarily unavailable.',
  EMBEDDING_CONFIGURATION_INVALID: 'Embedding model configuration is invalid.',
  EMBEDDING_DIMENSION_MISMATCH: 'Embedding model dimensions do not match the profile.',
};

function resolvePrincipal(
  req: KnowledgeBaseRequest,
  scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED',
): KnowledgeBasePrincipal | null {
  const requestTenantId = req.tenantId?.trim();
  const userTenantId = req.user?.tenantId?.trim();
  const tenantId = resolveRequestTenantId(req)?.trim();
  const ownerUserId = (req.user?.id ?? req.user?._id?.toString())?.trim();
  if (!tenantId || !userTenantId || !ownerUserId) {
    return null;
  }
  if ((requestTenantId && requestTenantId !== userTenantId) || tenantId !== userTenantId) {
    return null;
  }
  return {
    tenantId,
    ownerUserId,
    scope,
    canManageShared: scope === 'TENANT_SHARED' && req.canManageKnowledgeBases === true,
    canManagePlatform: scope === 'PLATFORM_MANAGED' && req.canManageKnowledgeCatalog === true,
  };
}

function validationError(
  res: Response,
  issues: Array<{ path: PropertyKey[]; message: string }>,
): Response {
  return res.status(400).json({
    code: 'KNOWLEDGE_BASE_INVALID_REQUEST',
    message: 'Invalid request.',
    issues: issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
  });
}

function handleError(
  res: Response,
  error: unknown,
  fallback: {
    code?: string;
    message?: string;
    operation?: string;
    downstreamService?: string;
    context?: Record<string, string | undefined>;
  } = {},
): Response {
  if (error instanceof KnowledgeBaseError) {
    return res.status(error.httpStatus).json({
      code: error.code,
      message: ERROR_MESSAGES[error.code] ?? 'Knowledge base request failed.',
      ...(error.documentId && { documentId: error.documentId }),
      ...(error.usage && { usage: error.usage }),
    });
  }
  const errorCode =
    typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code
      : undefined;
  logger.error('[knowledge-bases] Unexpected request failure', {
    operation: fallback.operation ?? 'knowledge_base_request',
    errorName: error instanceof Error ? error.name : 'UnknownError',
    errorType: error instanceof Error ? error.name : 'UnknownError',
    ...(errorCode && { errorCode }),
    stableErrorCode: errorCode ?? fallback.code ?? 'KNOWLEDGE_BASE_REQUEST_FAILED',
    ...(fallback.downstreamService && { downstreamService: fallback.downstreamService }),
    ...(fallback.context ?? {}),
  });
  const code = fallback.code ?? 'KNOWLEDGE_BASE_REQUEST_FAILED';
  return res.status(500).json({
    code,
    message: fallback.message ?? ERROR_MESSAGES[code] ?? 'Knowledge base request failed.',
  });
}

export type KnowledgeBaseHandlers = {
  list(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  get(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  create(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  update(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  changeEmbeddingProfile(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  remove(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  listDocuments(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  previewDocument(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  uploadDocument(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  removeDocument(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  reindexDocument(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  cancelDocumentIndex(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  reindex(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  search(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  listAccessGrants(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  grantAccess(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
  revokeAccess(req: KnowledgeBaseRequest, res: Response): Promise<Response>;
};

export function createKnowledgeBaseHandlers(
  service: KnowledgeBaseService,
  options: {
    scope?: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED';
    onCreated?: (
      knowledgeBase: Awaited<ReturnType<KnowledgeBaseService['createKnowledgeBase']>>,
      req: KnowledgeBaseRequest,
    ) => Promise<void>;
    onChanged?: (
      knowledgeBaseId: string,
      req: KnowledgeBaseRequest,
      reason: KnowledgeBaseChangeReason,
    ) => Promise<void>;
  } = {},
): KnowledgeBaseHandlers {
  const resourceScope = options.scope ?? 'PERSONAL';
  const principalFor = (req: KnowledgeBaseRequest) => resolvePrincipal(req, resourceScope);
  async function list(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      return res.status(200).json(await service.listKnowledgeBases(principal));
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function get(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      return res.status(200).json(await service.getKnowledgeBase(principal, req.params.id));
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function create(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    const parsed = createKnowledgeBaseSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error.issues);
    try {
      const knowledgeBase = await service.createKnowledgeBase(principal, parsed.data);
      await options.onCreated?.(knowledgeBase, req);
      return res.status(201).json(knowledgeBase);
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function update(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    const parsed = updateKnowledgeBaseSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error.issues);
    try {
      const knowledgeBase = await service.updateKnowledgeBase(
        principal,
        req.params.id,
        parsed.data,
      );
      await options.onChanged?.(knowledgeBase.id, req, 'SETTINGS');
      return res.status(200).json(knowledgeBase);
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function changeEmbeddingProfile(
    req: KnowledgeBaseRequest,
    res: Response,
  ): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    const parsed = changeKnowledgeBaseEmbeddingProfileSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error.issues);
    try {
      const knowledgeBase = await service.changeEmbeddingProfile(
        principal,
        req.params.id,
        parsed.data,
        req,
      );
      await options.onChanged?.(knowledgeBase.id, req, 'EMBEDDING_PROFILE');
      return res.status(200).json(knowledgeBase);
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function remove(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      await service.deleteKnowledgeBase(principal, req.params.id, req);
      return res.status(204).send();
    } catch (error) {
      return handleError(res, error, {
        code: 'KNOWLEDGE_CLEANUP_FAILED',
        operation: 'delete_knowledge_base',
      });
    }
  }

  async function listDocuments(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      return res.status(200).json(await service.listDocuments(principal, req.params.id, req));
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function previewDocument(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      const { filename, stream } = await service.previewDocument(
        principal,
        req.params.id,
        req.params.documentId,
        req,
      );
      const encodedName = encodeURIComponent(filename).replace(
        /['()*]/g,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `inline; filename="document.pdf"; filename*=UTF-8''${encodedName}`,
      );
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      stream.once('error', (error) => {
        if (res.destroyed) return;
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.removeHeader('Content-Disposition');
        handleError(res, error, { code: 'SOURCE_FILE_UNREADABLE', operation: 'preview_document' });
      });
      res.once('close', () => stream.destroy());
      stream.pipe(res);
      return res;
    } catch (error) {
      return handleError(res, error, {
        code: 'SOURCE_FILE_UNREADABLE',
        operation: 'preview_document',
      });
    }
  }

  async function uploadDocument(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      const document = await service.uploadDocument(principal, req.params.id, req);
      return res.status(202).json(document);
    } catch (error) {
      return handleError(res, error, {
        code: 'UNKNOWN_INDEXING_FAILURE',
        operation: 'upload_document',
        downstreamService: 'knowledge_processing',
        context: {
          knowledgeBaseId: req.params.id,
          fileId: (req as KnowledgeBaseRequest & { file_id?: string }).file_id,
          stage: 'ACCEPTING',
        },
      });
    }
  }

  async function removeDocument(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      await service.deleteDocument(principal, req.params.id, req.params.documentId, req);
      await options.onChanged?.(req.params.id, req, 'DOCUMENT_REMOVED');
      return res.status(204).send();
    } catch (error) {
      return handleError(res, error, {
        code: 'KNOWLEDGE_CLEANUP_FAILED',
        operation: 'delete_document',
      });
    }
  }

  async function reindexDocument(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      const document = await service.reindexDocument(
        principal,
        req.params.id,
        req.params.documentId,
        req,
      );
      return res.status(202).json(document);
    } catch (error) {
      return handleError(res, error, {
        operation: 'reindex_document',
        context: {
          knowledgeBaseId: req.params.id,
          documentId: req.params.documentId,
          stage: 'ACCEPTING',
        },
      });
    }
  }

  async function cancelDocumentIndex(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      const document = await service.cancelDocumentIndex(
        principal,
        req.params.id,
        req.params.documentId,
        req.params.runId,
        req,
      );
      return res.status(202).json(document);
    } catch (error) {
      return handleError(res, error, { operation: 'cancel_document_index' });
    }
  }

  async function reindex(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      const knowledgeBase = await service.reindexKnowledgeBase(principal, req.params.id, req);
      return res.status(202).json(knowledgeBase);
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function search(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    const parsed = searchKnowledgeBaseSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error.issues);
    try {
      return res
        .status(200)
        .json(await service.searchKnowledgeBase(principal, req.params.id, parsed.data));
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function listAccessGrants(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      return res.status(200).json(await service.listAccessGrants(principal, req.params.id));
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function grantAccess(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    const userIds = req.body?.userIds;
    if (
      !Array.isArray(userIds) ||
      userIds.length < 1 ||
      userIds.length > 100 ||
      userIds.some((id) => typeof id !== 'string' || !/^[a-fA-F0-9]{24}$/.test(id))
    ) {
      return res.status(400).json({ code: 'KNOWLEDGE_BASE_INVALID_REQUEST' });
    }
    try {
      await service.grantAccess(principal, req.params.id, userIds);
      return res.status(204).send();
    } catch (error) {
      return handleError(res, error);
    }
  }

  async function revokeAccess(req: KnowledgeBaseRequest, res: Response): Promise<Response> {
    const principal = principalFor(req);
    if (!principal) return res.status(403).json({ code: 'KNOWLEDGE_BASE_CONTEXT_REQUIRED' });
    try {
      await service.revokeAccess(principal, req.params.id, req.params.userId);
      return res.status(204).send();
    } catch (error) {
      return handleError(res, error);
    }
  }

  return {
    list,
    get,
    create,
    update,
    changeEmbeddingProfile,
    remove,
    listDocuments,
    previewDocument,
    uploadDocument,
    removeDocument,
    reindexDocument,
    cancelDocumentIndex,
    reindex,
    search,
    listAccessGrants,
    grantAccess,
    revokeAccess,
  };
}
