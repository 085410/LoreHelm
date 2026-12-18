import { isObjectIdOrHexString } from 'mongoose';
import type {
  EmbeddingProfileDTO,
  EmbeddingProfileMethods,
  FileMethods,
  KnowledgeBaseDTO,
  KnowledgeBaseMethods,
} from '@lorehelm/data-schemas';
import { logger } from '@lorehelm/data-schemas';
import type { AgentKnowledgeSource } from './agent';
import { formatKnowledgeContext } from './agent';
import { createKnowledgeBaseQueryPrincipal } from './rag';
import type { KnowledgeBaseRagClient } from './rag';
import type { KnowledgeProcessing } from './processing';
import type { KnowledgeRetrievalTurn } from './query';
import type { KnowledgeEvidenceReference } from './retrieval';
import { retrieveKnowledge } from './retrieval';
import type { KnowledgeRetrievalMatch } from './retrieval';
import { rethrowKnowledgeAbort } from './cancellation';

type NormalKnowledgeScope = 'PERSONAL' | 'TENANT_SHARED';

export type NormalChatKnowledgeBaseDependencies = Pick<
  KnowledgeBaseMethods,
  'getKnowledgeBase' | 'listKnowledgeBaseDocuments' | 'listGrantedKnowledgeBaseIds'
> &
  Pick<EmbeddingProfileMethods, 'getEmbeddingProfile'> &
  Pick<FileMethods, 'getFilesForTenant'> & {
    rag: KnowledgeBaseRagClient;
    processing?: KnowledgeProcessing;
  };

export type NormalChatKnowledgeBaseAccess = {
  knowledgeBase: KnowledgeBaseDTO;
  profile: EmbeddingProfileDTO;
  scope: NormalKnowledgeScope;
};

export type NormalChatKnowledgeDiagnostics = {
  knowledgeBaseId: string | null;
  scope: NormalKnowledgeScope | null;
  retrievalExecuted: boolean;
  resultCount: number;
  retrievalMode: 'VECTOR' | 'HYBRID' | 'VECTOR_FALLBACK' | 'LEXICAL_FALLBACK' | null;
};

export type NormalChatKnowledgeContext = {
  context: string;
  sources: AgentKnowledgeSource[];
  diagnostics: NormalChatKnowledgeDiagnostics;
};

export class NormalChatKnowledgeError extends Error {
  constructor(
    public readonly code:
      | 'KNOWLEDGE_BASE_NOT_AVAILABLE'
      | 'KNOWLEDGE_RETRIEVAL_NOT_READY'
      | 'KNOWLEDGE_RETRIEVAL_FAILED',
  ) {
    super(code);
    this.name = 'NormalChatKnowledgeError';
  }
}

function failNormalKnowledge(
  code: NormalChatKnowledgeError['code'],
  input: {
    knowledgeBaseId: string;
    scope?: NormalKnowledgeScope;
    retrievalExecuted?: boolean;
  },
): never {
  logger.warn('[normal-chat-knowledge]', {
    knowledgeBaseId: input.knowledgeBaseId,
    scope: input.scope,
    retrievalExecuted: input.retrievalExecuted ?? false,
    resultCount: 0,
    stableErrorCode: code,
  });
  throw new NormalChatKnowledgeError(code);
}

function ownerScope(tenantId: string, userId: string, scope: NormalKnowledgeScope) {
  return { tenantId, ownerUserId: userId, scope };
}

/**
 * Resolves a NORMAL_CHAT Knowledge Base against live authority. Personal KBs
 * must belong to the caller; tenant-shared KBs require an explicit user grant.
 * Platform-managed KBs are deliberately outside this resolver.
 */
export async function resolveNormalChatKnowledgeBaseAccess(
  deps: NormalChatKnowledgeBaseDependencies,
  input: { tenantId: string; userId: string; knowledgeBaseId: string },
): Promise<NormalChatKnowledgeBaseAccess | null> {
  if (
    typeof input.tenantId !== 'string' ||
    !input.tenantId.trim() ||
    typeof input.userId !== 'string' ||
    !input.userId.trim() ||
    !isObjectIdOrHexString(input.knowledgeBaseId)
  ) {
    return null;
  }

  const personalScope = ownerScope(input.tenantId, input.userId, 'PERSONAL');
  const personal = await deps.getKnowledgeBase(personalScope, input.knowledgeBaseId);
  if (personal?.scope === 'PERSONAL' && personal.ownerUserId === input.userId) {
    const profile = await deps.getEmbeddingProfile(personalScope, personal.embeddingProfileId);
    return profile ? { knowledgeBase: personal, profile, scope: 'PERSONAL' } : null;
  }

  const grants = await deps.listGrantedKnowledgeBaseIds(input.tenantId, input.userId);
  if (!grants.includes(input.knowledgeBaseId)) return null;
  const sharedScope = ownerScope(input.tenantId, input.userId, 'TENANT_SHARED');
  const shared = await deps.getKnowledgeBase(sharedScope, input.knowledgeBaseId);
  if (shared?.scope !== 'TENANT_SHARED') return null;
  const profile = await deps.getEmbeddingProfile(sharedScope, shared.embeddingProfileId);
  return profile ? { knowledgeBase: shared, profile, scope: 'TENANT_SHARED' } : null;
}

export async function resolveNormalChatKnowledgeContext(
  deps: NormalChatKnowledgeBaseDependencies,
  input: {
    tenantId: string;
    userId: string;
    knowledgeBaseId?: string | null;
    query: string;
    recentTurns?: readonly KnowledgeRetrievalTurn[];
    previousEvidence?: readonly KnowledgeEvidenceReference[];
    topK?: number;
    tokenBudget?: number;
    countTokens?: (text: string) => number;
    signal?: AbortSignal;
  },
): Promise<NormalChatKnowledgeContext> {
  input.signal?.throwIfAborted();
  if (!input.knowledgeBaseId) {
    return {
      context: '',
      sources: [],
      diagnostics: {
        knowledgeBaseId: null,
        scope: null,
        retrievalExecuted: false,
        resultCount: 0,
        retrievalMode: null,
      },
    };
  }
  if (!input.query.trim()) {
    failNormalKnowledge('KNOWLEDGE_RETRIEVAL_FAILED', {
      knowledgeBaseId: input.knowledgeBaseId,
    });
  }

  const accessInput = {
    tenantId: input.tenantId,
    userId: input.userId,
    knowledgeBaseId: input.knowledgeBaseId,
  };
  const access = await resolveNormalChatKnowledgeBaseAccess(deps, accessInput);
  if (!access) {
    failNormalKnowledge('KNOWLEDGE_BASE_NOT_AVAILABLE', {
      knowledgeBaseId: input.knowledgeBaseId,
    });
  }
  const { knowledgeBase, profile, scope } = access;
  if (
    knowledgeBase.status !== 'READY' ||
    profile.status !== 'READY' ||
    profile.embeddingFingerprint !== knowledgeBase.embeddingFingerprint
  ) {
    failNormalKnowledge('KNOWLEDGE_BASE_NOT_AVAILABLE', {
      knowledgeBaseId: knowledgeBase.id,
      scope,
    });
  }

  const resourceScope = ownerScope(input.tenantId, input.userId, scope);
  const documents = await deps.listKnowledgeBaseDocuments(resourceScope, knowledgeBase.id);
  const ready = documents.filter(
    (document) =>
      !document.deleteRequestedAt &&
      document.status === 'READY' &&
      document.indexedFingerprint === knowledgeBase.embeddingFingerprint,
  );
  if (ready.length === 0) {
    failNormalKnowledge('KNOWLEDGE_RETRIEVAL_NOT_READY', {
      knowledgeBaseId: knowledgeBase.id,
      scope,
    });
  }

  const files =
    (await deps.getFilesForTenant(input.tenantId, {
      ...(scope === 'PERSONAL' && { user: input.userId }),
      file_id: { $in: ready.map((document) => document.fileId) },
    })) ?? [];
  if (files.length === 0) {
    failNormalKnowledge('KNOWLEDGE_RETRIEVAL_NOT_READY', {
      knowledgeBaseId: knowledgeBase.id,
      scope,
    });
  }
  const documentByFile = new Map(ready.map((document) => [document.fileId, document]));
  const ragPrincipal = createKnowledgeBaseQueryPrincipal({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    knowledgeBase,
  });
  const fileByRagId = new Map(
    files.map((file) => [deps.rag.ragFileId(ragPrincipal, file.file_id), file]),
  );
  const topK = Math.max(1, Math.min(10, input.topK ?? 6));
  const tokenBudget = Math.min(
    input.tokenBudget ?? 6000,
    knowledgeBase.processingSettings?.knowledgeTokenLimit ?? 6000,
  );
  const revalidate = async () => {
    const currentAccess = await resolveNormalChatKnowledgeBaseAccess(deps, accessInput);
    if (
      !currentAccess ||
      currentAccess.scope !== scope ||
      currentAccess.knowledgeBase.status !== 'READY' ||
      currentAccess.knowledgeBase.embeddingFingerprint !== knowledgeBase.embeddingFingerprint ||
      currentAccess.profile.status !== 'READY' ||
      currentAccess.profile.embeddingFingerprint !== knowledgeBase.embeddingFingerprint
    ) {
      return false;
    }
    const currentDocuments = await deps.listKnowledgeBaseDocuments(
      ownerScope(input.tenantId, input.userId, scope),
      knowledgeBase.id,
    );
    return ready.every((expected) =>
      currentDocuments.some(
        (document) =>
          document.id === expected.id &&
          !document.deleteRequestedAt &&
          document.status === 'READY' &&
          document.retrievalRevision === expected.retrievalRevision &&
          document.indexedFingerprint === expected.indexedFingerprint,
      ),
    );
  };
  let matches: KnowledgeRetrievalMatch[];
  let mode: Exclude<NormalChatKnowledgeDiagnostics['retrievalMode'], null>;
  try {
    ({ matches, mode } = await retrieveKnowledge({
      rag: deps.rag,
      processing:
        knowledgeBase.processingSettings?.enhancedRetrieval === false ? undefined : deps.processing,
      principal: ragPrincipal,
      authority: { profileId: profile.id, fingerprint: profile.embeddingFingerprint },
      documents: ready.filter((document) => files.some((file) => file.file_id === document.fileId)),
      query: input.query,
      recentTurns: input.recentTurns,
      previousEvidence: input.previousEvidence,
      topK,
      tokenBudget,
      countTokens: input.countTokens,
      signal: input.signal,
      revalidate,
    }));
  } catch (error) {
    rethrowKnowledgeAbort(error, input.signal);
    logger.warn('[normal-chat-knowledge]', {
      knowledgeBaseId: knowledgeBase.id,
      scope,
      retrievalExecuted: true,
      resultCount: 0,
      stableErrorCode:
        typeof (error as { code?: unknown })?.code === 'string'
          ? (error as { code: string }).code
          : 'KNOWLEDGE_RETRIEVAL_FAILED',
    });
    throw new NormalChatKnowledgeError('KNOWLEDGE_RETRIEVAL_FAILED');
  }

  if (!(await revalidate())) {
    failNormalKnowledge('KNOWLEDGE_BASE_NOT_AVAILABLE', {
      knowledgeBaseId: knowledgeBase.id,
      scope,
      retrievalExecuted: true,
    });
  }

  const sources: AgentKnowledgeSource[] = [];
  const count = input.countTokens ?? ((text: string) => Buffer.byteLength(text, 'utf8'));
  for (const match of matches) {
    const file = fileByRagId.get(match.ragFileId);
    const document = file ? documentByFile.get(file.file_id) : undefined;
    if (!file || !document) continue;
    const candidate: AgentKnowledgeSource = {
      mode: match.mode,
      sectionPath: match.sectionPath,
      page: match.page,
      pageStart: match.pageStart,
      pageEnd: match.pageEnd,
      sourceType: match.sourceType,
      tableId: match.tableId,
      tableCaption: match.tableCaption,
      chunkId: match.chunkId,
      retrievalRevision: match.retrievalRevision,
      sectionId: match.sectionId,
      evidenceOrigin: match.evidenceOrigin,
      continuityDepth: match.continuityDepth,
      explicitEntityKey: match.explicitEntityKey,
      directTableRelevanceScore: match.directTableRelevanceScore,
      knowledgeBaseId: knowledgeBase.id,
      knowledgeBaseName: knowledgeBase.name,
      fileId: file.file_id,
      filename: file.filename,
      documentId: document.id,
      text: match.text,
      score: match.score,
    };
    if (sources.length >= topK) break;
    if (count(formatKnowledgeContext([...sources, candidate], input.query)) > tokenBudget) continue;
    sources.push(candidate);
  }
  const diagnostics: NormalChatKnowledgeDiagnostics = {
    knowledgeBaseId: knowledgeBase.id,
    scope,
    retrievalExecuted: true,
    resultCount: sources.length,
    retrievalMode: mode,
  };
  logger.debug('[normal-chat-knowledge]', diagnostics);
  return { context: formatKnowledgeContext(sources, input.query), sources, diagnostics };
}
