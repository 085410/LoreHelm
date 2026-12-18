import { logger } from '@lorehelm/data-schemas';
import type { KnowledgeBaseDocumentDTO } from '@lorehelm/data-schemas';
import type {
  KnowledgeBaseRagClient,
  KnowledgeBaseRagPrincipal,
  KnowledgeBaseEmbeddingAuthority,
  KnowledgeBaseRagSearchMatch,
} from './rag';
import type { KnowledgeProcessing } from './processing';
import type { KnowledgeManifest } from './manifest';
import type { KnowledgeEvidence } from './evidence';
import type { KnowledgeLexicalHit, KnowledgeLexicalScope } from './lexical';
import { KnowledgeBaseRagError, isRecoverableKnowledgeFailure } from './rag';
import { rethrowKnowledgeAbort, runKnowledgeOperation } from './cancellation';
import { resolveTableEvidence, tableSelectionContext } from './table';
import { fuseKnowledgeRanks, selectKnowledgeEvidence } from './evidence';
import type { KnowledgeRetrievalTurn } from './query';
import {
  buildKnowledgeRetrievalQuery,
  deterministicDirectTableRelevanceScore,
  explicitKnowledgeEntityMatchesText,
  extractExplicitKnowledgeEntities,
  hasDeterministicKnowledgeOverlap,
  isDirectExplicitKnowledgeEvidence,
} from './query';

export type KnowledgeEvidenceOrigin = 'CURRENT' | 'RETAINED_PREVIOUS' | 'EXPLICIT_ENTITY_COVERAGE';

export type KnowledgeEvidenceReference = {
  knowledgeBaseId: string;
  documentId: string;
  fileId: string;
  retrievalRevision: string;
  chunkId: string;
  mode: 'TABLE' | 'CHUNK';
  tableId?: string;
  sectionId?: string;
  continuityDepth?: number;
};

export type KnowledgeRetrievalDiagnostics = {
  semanticErrorCode?: string;
  retrievalQueryMode: 'DIRECT' | 'CONTEXTUAL_FOLLOW_UP';
  contextualUserTurnCount: number;
  rawVectorCandidateCount: number;
  rawKeywordCandidateCount: number;
  hybridCandidateCount: number;
  tableCandidateCount: number;
  directTableCandidateCount: number;
  selectedDirectTableCount: number;
  finalEvidenceCount: number;
  previousEvidenceCandidateCount: number;
  retainedPreviousEvidenceCount: number;
  primaryEvidenceCount: number;
  tableExpandedEvidenceCount: number;
  sameSectionRuleEvidenceCount: number;
  crossPageRuleEvidenceCount: number;
  adjacentRuleEvidenceCount: number;
  maxPreviousContinuityDepth: number;
  explicitEntityCount: number;
  coveredExplicitEntityCount: number;
  directCoveredExplicitEntityCount: number;
  weakOnlyExplicitEntityCount: number;
  missingExplicitEntityCount: number;
  entityCoverageEvidenceCount: number;
};

export type KnowledgeRetrievalMatch = KnowledgeBaseRagSearchMatch & {
  mode?: KnowledgeEvidence['mode'];
  methods?: KnowledgeEvidence['methods'];
  sectionPath?: string[];
  page?: number;
  pageStart?: number;
  pageEnd?: number;
  sourceType?: KnowledgeEvidence['sourceType'];
  tableId?: string;
  tableCaption?: string;
  documentId?: string;
  sectionId?: string;
  evidenceOrigin?: KnowledgeEvidenceOrigin;
  sameSectionRuleCount?: number;
  crossPageRuleCount?: number;
  adjacentRuleCount?: number;
  continuityDepth?: number;
  explicitEntityKey?: string;
  directTableRelevanceScore?: number;
};

export function knowledgeEvidencePriority(
  mode: KnowledgeEvidence['mode'] | undefined,
  origin: KnowledgeEvidenceOrigin = 'CURRENT',
): number {
  if (origin === 'RETAINED_PREVIOUS') return 1;
  if (origin === 'EXPLICIT_ENTITY_COVERAGE') return 2;
  if (mode === 'TABLE' || mode === 'CHUNK' || mode == null) return 0;
  if (mode === 'SECTION') return 3;
  if (mode === 'FULL_DOCUMENT') return 4;
  return 5;
}

export function rankKnowledgeMatches(
  matches: readonly KnowledgeRetrievalMatch[],
): KnowledgeRetrievalMatch[] {
  return matches
    .map((match, index) => ({ match, index }))
    .sort(
      (left, right) =>
        knowledgeEvidencePriority(left.match.mode, left.match.evidenceOrigin) -
          knowledgeEvidencePriority(right.match.mode, right.match.evidenceOrigin) ||
        (right.match.directTableRelevanceScore ?? 0) -
          (left.match.directTableRelevanceScore ?? 0) ||
        (right.match.score ?? Number.NEGATIVE_INFINITY) -
          (left.match.score ?? Number.NEGATIVE_INFINITY) ||
        left.index - right.index,
    )
    .map(({ match }) => match);
}

/**
 * Keeps the best current-turn evidence first, then reserves bounded slots for
 * restored evidence and explicitly named documents. Fresh low-ranked hits can
 * no longer consume every result slot before these safeguards are considered.
 */
export function reservePreviousEvidenceSlot<T extends { evidenceOrigin?: KnowledgeEvidenceOrigin }>(
  ranked: readonly T[],
): T[] {
  const retained = ranked.find((candidate) => candidate.evidenceOrigin === 'RETAINED_PREVIOUS');
  const coverage = ranked.filter(
    (candidate) => candidate.evidenceOrigin === 'EXPLICIT_ENTITY_COVERAGE',
  );
  const reserved = new Set<T>([...(retained ? [retained] : []), ...coverage]);
  if (reserved.size === 0) return [...ranked];
  const remainder = ranked.filter((candidate) => !reserved.has(candidate));
  const currentIndex = remainder.findIndex(
    (candidate) =>
      candidate.evidenceOrigin !== 'RETAINED_PREVIOUS' &&
      candidate.evidenceOrigin !== 'EXPLICIT_ENTITY_COVERAGE',
  );
  if (currentIndex < 0) return [...reserved, ...remainder];
  remainder.splice(currentIndex + 1, 0, ...reserved);
  return remainder;
}

function evidenceIdentity(match: KnowledgeRetrievalMatch): string | null {
  if (!match.chunkId || !match.retrievalRevision) return null;
  return `${match.ragFileId}:${match.retrievalRevision}:${match.chunkId}`;
}

function selectRankedKnowledgeMatches(input: {
  matches: readonly KnowledgeRetrievalMatch[];
  limit: number;
  tokenBudget: number;
  countTokens: (text: string) => number;
}): KnowledgeRetrievalMatch[] {
  let remaining = input.tokenBudget;
  const identities = new Set<string>();
  const selected: KnowledgeRetrievalMatch[] = [];
  for (const match of reservePreviousEvidenceSlot(rankKnowledgeMatches(input.matches))) {
    if (selected.length >= input.limit) break;
    const identity = evidenceIdentity(match);
    if (identity && identities.has(identity)) continue;
    const cost = input.countTokens(match.text) + 64;
    if (!Number.isFinite(cost) || cost < 0 || cost > remaining) continue;
    remaining -= cost;
    if (identity) identities.add(identity);
    selected.push(match);
  }
  return selected;
}

/** Scope is resolved by the existing KB/Assistant authority flow, never the request body. */
export async function retrieveKnowledge(input: {
  rag: KnowledgeBaseRagClient;
  processing?: KnowledgeProcessing;
  principal: KnowledgeBaseRagPrincipal;
  authority: KnowledgeBaseEmbeddingAuthority;
  documents: KnowledgeBaseDocumentDTO[];
  query: string;
  recentTurns?: readonly KnowledgeRetrievalTurn[];
  previousEvidence?: readonly KnowledgeEvidenceReference[];
  topK: number;
  tokenBudget?: number;
  countTokens?: (text: string) => number;
  onRetrieval?: () => void;
  signal?: AbortSignal;
  revalidate: () => Promise<boolean>;
}): Promise<{
  matches: KnowledgeRetrievalMatch[];
  mode: 'VECTOR' | 'HYBRID' | 'VECTOR_FALLBACK' | 'LEXICAL_FALLBACK';
  diagnostics: KnowledgeRetrievalDiagnostics;
}> {
  input.signal?.throwIfAborted();
  const revalidate = () => runKnowledgeOperation(input.revalidate, input.signal);
  let semanticFailure: KnowledgeBaseRagError | undefined;
  const queryPlan = buildKnowledgeRetrievalQuery({
    originalQuery: input.query,
    recentTurns: input.recentTurns,
  });
  const explicitEntities = extractExplicitKnowledgeEntities(input.query);
  const suppliedPreviousEvidence =
    queryPlan.mode === 'CONTEXTUAL_FOLLOW_UP'
      ? (input.previousEvidence ?? [])
          .filter(
            (reference) =>
              (reference.mode === 'TABLE' || reference.mode === 'CHUNK') &&
              input.documents.some(
                (document) => document.knowledgeBaseId === reference.knowledgeBaseId,
              ),
          )
          .map((reference, index) => ({ reference, index }))
          .sort(
            (left, right) =>
              Number(right.reference.mode === 'TABLE') - Number(left.reference.mode === 'TABLE') ||
              left.index - right.index,
          )
          .slice(0, 3)
          .map(({ reference }) => reference)
      : [];
  const previousEvidence = suppliedPreviousEvidence.filter(
    (reference) => (reference.continuityDepth ?? 0) < 2,
  );
  const maxPreviousContinuityDepth = suppliedPreviousEvidence.reduce(
    (maximum, reference) => Math.max(maximum, reference.continuityDepth ?? 0),
    0,
  );
  const emptyDiagnostics = (): KnowledgeRetrievalDiagnostics => ({
    ...(semanticFailure && { semanticErrorCode: semanticFailure.code }),
    retrievalQueryMode: queryPlan.mode,
    contextualUserTurnCount: queryPlan.contextualUserTurnCount,
    rawVectorCandidateCount: 0,
    rawKeywordCandidateCount: 0,
    hybridCandidateCount: 0,
    tableCandidateCount: 0,
    directTableCandidateCount: 0,
    selectedDirectTableCount: 0,
    finalEvidenceCount: 0,
    previousEvidenceCandidateCount: previousEvidence.length,
    retainedPreviousEvidenceCount: 0,
    primaryEvidenceCount: 0,
    tableExpandedEvidenceCount: 0,
    sameSectionRuleEvidenceCount: 0,
    crossPageRuleEvidenceCount: 0,
    adjacentRuleEvidenceCount: 0,
    maxPreviousContinuityDepth,
    explicitEntityCount: explicitEntities.length,
    coveredExplicitEntityCount: 0,
    directCoveredExplicitEntityCount: 0,
    weakOnlyExplicitEntityCount: 0,
    missingExplicitEntityCount: explicitEntities.length,
    entityCoverageEvidenceCount: 0,
  });
  if (!input.documents.length || !(await revalidate()))
    return { matches: [], mode: 'VECTOR', diagnostics: emptyDiagnostics() };
  const retrievalQuery = queryPlan.retrievalQuery;
  const enhanced = input.processing && process.env.LOREHELM_ENHANCED_RETRIEVAL !== 'false';
  const ready = input.documents.filter((doc) => doc.status === 'READY' && !doc.deleteRequestedAt);
  if (!ready.length) return { matches: [], mode: 'VECTOR', diagnostics: emptyDiagnostics() };
  input.onRetrieval?.();
  let semantics: KnowledgeBaseRagSearchMatch[] = [];
  try {
    semantics = await runKnowledgeOperation(
      () =>
        input.rag.search({
          principal: input.principal,
          authority: input.authority,
          fileIds: ready.map((doc) => doc.fileId),
          query: retrievalQuery,
          topK: enhanced ? 20 : input.topK,
          signal: input.signal,
          ...(ready.some((doc) => doc.retrievalRevision) && {
            fileRevisions: Object.fromEntries(
              ready.map((doc) => [doc.fileId, doc.retrievalRevision ?? null]),
            ),
          }),
        }),
      input.signal,
    );
  } catch (error) {
    rethrowKnowledgeAbort(error, input.signal);
    if (!enhanced || !isRecoverableKnowledgeFailure(error)) throw error;
    semanticFailure = error;
    logger.warn('[knowledge-retrieval]', {
      event: 'KNOWLEDGE_VECTOR_FAILED',
      tenantId: input.principal.tenantId,
      knowledgeBaseId: input.principal.knowledgeBaseId ?? ready[0]?.knowledgeBaseId,
      stableErrorCode: error.code,
      downstreamCategory: error.category,
      downstreamHttpStatus: error.httpStatus,
      fallbackStatus: 'AUTHORIZED_KEYWORD_INDEX',
    });
  }
  if (!(await revalidate()))
    return { matches: [], mode: 'VECTOR', diagnostics: emptyDiagnostics() };
  const countTokens = input.countTokens ?? ((text: string) => Buffer.byteLength(text, 'utf8'));
  if (!enhanced) {
    const matches = selectRankedKnowledgeMatches({
      matches: semantics.map((match) => ({
        ...match,
        evidenceOrigin: 'CURRENT',
        continuityDepth: 0,
      })),
      limit: input.topK,
      tokenBudget: input.tokenBudget ?? 6000,
      countTokens,
    });
    return {
      matches,
      mode: 'VECTOR',
      diagnostics: {
        ...emptyDiagnostics(),
        rawVectorCandidateCount: semantics.length,
        finalEvidenceCount: matches.length,
        primaryEvidenceCount: matches.length,
      },
    };
  }
  const documents = ready.filter((doc) => doc.retrievalRevision && doc.artifactRef);
  let lexical: { chunks: KnowledgeLexicalHit[]; documents: KnowledgeLexicalHit[] } = {
    chunks: [],
    documents: [],
  };
  let mode: 'HYBRID' | 'VECTOR_FALLBACK' | 'LEXICAL_FALLBACK' = semanticFailure
    ? 'LEXICAL_FALLBACK'
    : 'HYBRID';
  const lexicalScope: KnowledgeLexicalScope = {
    tenantId: input.principal.tenantId,
    documents: documents
      .filter((doc) => doc.lexicalIndexStatus === 'READY')
      .map((doc) => ({
        knowledgeBaseId: doc.knowledgeBaseId,
        documentId: doc.id,
        retrievalRevision: doc.retrievalRevision!,
      })),
  };
  if (lexicalScope.documents.length === 0) {
    if (semanticFailure) throw semanticFailure;
    mode = 'VECTOR_FALLBACK';
  }
  const validHit = (hit: KnowledgeLexicalHit) =>
    hit.tenantId === input.principal.tenantId &&
    lexicalScope.documents.some(
      (doc) =>
        doc.documentId === hit.documentId &&
        doc.knowledgeBaseId === hit.knowledgeBaseId &&
        doc.retrievalRevision === hit.retrievalRevision,
    );
  let lexicalAvailable = false;
  try {
    lexical = await runKnowledgeOperation(
      () => input.processing!.lexical.search(lexicalScope, retrievalQuery, input.signal),
      input.signal,
    );
    lexical = {
      chunks: lexical.chunks.filter(validHit),
      documents: lexical.documents.filter(validHit),
    };
    lexicalAvailable = true;
    // Navigation supplements, never replaces, the global authorized body lanes.
    if (lexical.documents.length && (await revalidate())) {
      const ids = new Set(lexical.documents.map((hit) => hit.documentId));
      const supplemental = await runKnowledgeOperation(
        () =>
          input.processing!.lexical.search(
            {
              ...lexicalScope,
              documents: lexicalScope.documents.filter((doc) => ids.has(doc.documentId)),
            },
            retrievalQuery,
            input.signal,
          ),
        input.signal,
      );
      lexical.chunks.push(...supplemental.chunks.filter(validHit));
    }
  } catch (error) {
    rethrowKnowledgeAbort(error, input.signal);
    if (semanticFailure && !lexicalAvailable) throw semanticFailure;
    mode = semanticFailure ? 'LEXICAL_FALLBACK' : 'VECTOR_FALLBACK';
  }
  if (!(await revalidate())) return { matches: [], mode, diagnostics: emptyDiagnostics() };
  const activePreviousEvidence = previousEvidence.filter((reference) =>
    documents.some(
      (document) =>
        document.knowledgeBaseId === reference.knowledgeBaseId &&
        document.id === reference.documentId &&
        document.fileId === reference.fileId &&
        document.retrievalRevision === reference.retrievalRevision,
    ),
  );
  const manifests: KnowledgeManifest[] = [];
  const semanticFiles = new Set(semantics.map((match) => match.ragFileId));
  const currentCandidateIds = new Set([
    ...lexical.chunks.map((hit) => hit.documentId),
    ...documents
      .filter((doc) => semanticFiles.has(input.rag.ragFileId(input.principal, doc.fileId)))
      .map((doc) => doc.id),
    ...lexical.documents.map((hit) => hit.documentId),
  ]);
  const candidateIds = [
    ...[...currentCandidateIds].slice(0, 12),
    ...activePreviousEvidence.map((reference) => reference.documentId),
  ];
  const candidates = [...new Set(candidateIds)].flatMap((id) =>
    documents.filter((doc) => doc.id === id),
  );
  for (const doc of candidates) {
    const manifest = await runKnowledgeOperation(
      () => input.processing!.artifacts.read(doc.artifactRef!, input.principal.tenantId),
      input.signal,
    );
    if (
      manifest.documentId !== doc.id ||
      manifest.knowledgeBaseId !== doc.knowledgeBaseId ||
      manifest.retrievalRevision !== doc.retrievalRevision
    ) {
      throw new Error('KNOWLEDGE_ARTIFACT_REVISION_INVALID');
    }
    manifests.push(manifest);
  }
  const chunks = new Set(manifests.flatMap((manifest) => manifest.chunks.map((chunk) => chunk.id)));
  const ranks = fuseKnowledgeRanks(
    lexical.chunks.map((hit) => hit.id).filter((id) => chunks.has(id)),
    semantics.flatMap((match) =>
      match.chunkId && chunks.has(match.chunkId) ? [match.chunkId] : [],
    ),
  );
  const { evidence, diagnostics: selectionDiagnostics } = selectKnowledgeEvidence({
    manifests,
    ranks,
    query: input.query,
    relevanceQuery: retrievalQuery,
    tokenBudget: input.tokenBudget ?? 6000,
    countTokens,
    navigationDocumentIds: lexical.documents.map((hit) => hit.documentId),
    topK: input.topK,
  });
  const byDoc = new Map(documents.map((doc) => [doc.id, doc]));
  const evidenceMatches: KnowledgeRetrievalMatch[] = evidence.map((item) => ({
    text: item.text,
    score: item.score,
    chunkId: item.chunkId,
    retrievalRevision: item.retrievalRevision,
    documentId: item.documentId,
    sectionId: item.sectionId,
    ragFileId: input.rag.ragFileId(input.principal, byDoc.get(item.documentId)!.fileId),
    mode: item.mode,
    methods: item.methods,
    sectionPath: item.sectionPath,
    sourceType: item.sourceType,
    evidenceOrigin: item.entityCoverage ? 'EXPLICIT_ENTITY_COVERAGE' : 'CURRENT',
    continuityDepth: 0,
    ...(item.explicitEntityKey && { explicitEntityKey: item.explicitEntityKey }),
    ...(item.directTableRelevanceScore != null && {
      directTableRelevanceScore: item.directTableRelevanceScore,
    }),
    ...(item.sameSectionRuleCount != null && {
      sameSectionRuleCount: item.sameSectionRuleCount,
    }),
    ...(item.crossPageRuleCount != null && {
      crossPageRuleCount: item.crossPageRuleCount,
    }),
    ...(item.adjacentRuleCount != null && { adjacentRuleCount: item.adjacentRuleCount }),
    ...(item.page != null && { page: item.page }),
    ...(item.pageStart != null && { pageStart: item.pageStart }),
    ...(item.pageEnd != null && { pageEnd: item.pageEnd }),
    ...(item.tableId && { tableId: item.tableId }),
    ...(item.tableCaption && { tableCaption: item.tableCaption }),
  }));
  const retained = activePreviousEvidence.flatMap((reference): KnowledgeRetrievalMatch[] => {
    const manifest = manifests.find(
      (candidate) =>
        candidate.documentId === reference.documentId &&
        candidate.knowledgeBaseId === reference.knowledgeBaseId &&
        candidate.retrievalRevision === reference.retrievalRevision,
    );
    const chunk = manifest?.chunks.find((candidate) => candidate.id === reference.chunkId);
    const document = byDoc.get(reference.documentId);
    if (
      !manifest ||
      !chunk ||
      !document ||
      !hasDeterministicKnowledgeOverlap(retrievalQuery, chunk.rawText)
    ) {
      return [];
    }
    return [
      {
        text: chunk.rawText,
        score: null,
        chunkId: chunk.id,
        retrievalRevision: manifest.retrievalRevision,
        documentId: manifest.documentId,
        sectionId: chunk.sectionId,
        ragFileId: input.rag.ragFileId(input.principal, document.fileId),
        mode: (chunk.sourceType ?? 'TEXT') === 'TABLE' ? 'TABLE' : 'CHUNK',
        methods: [],
        sectionPath: chunk.sectionPath,
        sourceType: chunk.sourceType ?? 'TEXT',
        evidenceOrigin: 'RETAINED_PREVIOUS',
        continuityDepth: (reference.continuityDepth ?? 0) + 1,
        ...(chunk.page != null && { page: chunk.page }),
        ...(chunk.pageStart != null && { pageStart: chunk.pageStart }),
        ...(chunk.pageEnd != null && { pageEnd: chunk.pageEnd }),
        ...(chunk.tableId && { tableId: chunk.tableId }),
        ...(chunk.tableCaption && { tableCaption: chunk.tableCaption }),
      },
    ];
  });
  const enhancedFiles = new Set(
    documents.map((doc) => input.rag.ragFileId(input.principal, doc.fileId)),
  );
  const legacy = semantics
    .filter((match) => !enhancedFiles.has(match.ragFileId))
    .map((match) => ({
      ...match,
      evidenceOrigin: 'CURRENT' as const,
      continuityDepth: 0,
    }));
  const matches = selectRankedKnowledgeMatches({
    matches: [...evidenceMatches, ...retained, ...legacy],
    limit: input.topK,
    tokenBudget: input.tokenBudget ?? 6000,
    countTokens,
  });
  if (!(await revalidate())) return { matches: [], mode, diagnostics: emptyDiagnostics() };
  const entityPresent = (entity: (typeof explicitEntities)[number]) =>
    matches.some((match) => {
      const manifest = manifests.find((candidate) => candidate.documentId === match.documentId);
      return manifest ? explicitKnowledgeEntityMatchesText(entity, manifest.title) : false;
    });
  const entityDirectlyCovered = (entity: (typeof explicitEntities)[number]) =>
    matches.some((match) => {
      if (
        match.mode !== 'TABLE' &&
        match.mode !== 'CHUNK' &&
        match.mode !== 'SECTION' &&
        match.mode != null
      )
        return false;
      const manifest = manifests.find((candidate) => candidate.documentId === match.documentId);
      return Boolean(
        manifest &&
          explicitKnowledgeEntityMatchesText(entity, manifest.title) &&
          isDirectExplicitKnowledgeEvidence({
            query: retrievalQuery,
            text: match.text,
            mode: match.mode,
            directTableRelevanceScore: match.directTableRelevanceScore,
          }),
      );
    });
  const coveredExplicitEntityCount = explicitEntities.filter(entityDirectlyCovered).length;
  const weakOnlyExplicitEntityCount = explicitEntities.filter(
    (entity) => entityPresent(entity) && !entityDirectlyCovered(entity),
  ).length;
  const diagnostics: KnowledgeRetrievalDiagnostics = {
    ...(semanticFailure && { semanticErrorCode: semanticFailure.code }),
    retrievalQueryMode: queryPlan.mode,
    contextualUserTurnCount: queryPlan.contextualUserTurnCount,
    rawVectorCandidateCount: semantics.filter((match) => Boolean(match.chunkId)).length,
    rawKeywordCandidateCount: lexical.chunks.length,
    hybridCandidateCount: ranks.length,
    tableCandidateCount: selectionDiagnostics.tableCandidateCount,
    directTableCandidateCount: selectionDiagnostics.directTableCandidateCount,
    selectedDirectTableCount: matches.filter(
      (match) => match.mode === 'TABLE' && (match.directTableRelevanceScore ?? 0) > 0,
    ).length,
    finalEvidenceCount: matches.length,
    previousEvidenceCandidateCount: previousEvidence.length,
    retainedPreviousEvidenceCount: matches.filter(
      (match) => match.evidenceOrigin === 'RETAINED_PREVIOUS',
    ).length,
    primaryEvidenceCount: matches.filter(
      (match) =>
        match.evidenceOrigin === 'CURRENT' &&
        (match.mode === 'TABLE' || match.mode === 'CHUNK' || match.mode == null),
    ).length,
    tableExpandedEvidenceCount: matches.filter(
      (match) => match.mode === 'TABLE' && (match.sameSectionRuleCount ?? 0) > 0,
    ).length,
    sameSectionRuleEvidenceCount: matches.reduce(
      (sum, match) => sum + (match.sameSectionRuleCount ?? 0),
      0,
    ),
    crossPageRuleEvidenceCount: matches.reduce(
      (sum, match) => sum + (match.crossPageRuleCount ?? 0),
      0,
    ),
    adjacentRuleEvidenceCount: matches.reduce(
      (sum, match) => sum + (match.adjacentRuleCount ?? 0),
      0,
    ),
    maxPreviousContinuityDepth,
    explicitEntityCount: explicitEntities.length,
    coveredExplicitEntityCount,
    directCoveredExplicitEntityCount: coveredExplicitEntityCount,
    weakOnlyExplicitEntityCount,
    missingExplicitEntityCount: explicitEntities.length - coveredExplicitEntityCount,
    entityCoverageEvidenceCount: matches.filter(
      (match) => match.evidenceOrigin === 'EXPLICIT_ENTITY_COVERAGE',
    ).length,
  };
  logger.info?.('[knowledge-retrieval]', {
    event: 'KNOWLEDGE_RETRIEVAL_COMPLETED',
    tenantId: input.principal.tenantId,
    knowledgeBaseId: input.principal.knowledgeBaseId ?? documents[0]?.knowledgeBaseId,
    fallbackStatus: mode,
    ...(semanticFailure && { stableErrorCode: semanticFailure.code }),
    ...diagnostics,
  });
  for (const item of evidence) {
    if (!item.tableSelection || !matches.some((match) => match.chunkId === item.chunkId)) continue;
    logger.info?.('[KnowledgeTableSelection]', {
      tableId: item.tableId,
      documentId: item.documentId,
      ...item.tableSelection,
    });
  }
  const vectorRanks = new Map(
    semantics.flatMap((match, rank) => (match.chunkId ? [[match.chunkId, rank] as const] : [])),
  );
  const keywordRanks = new Map(lexical.chunks.map((hit, rank) => [hit.id, rank] as const));
  const fusedRanks = new Map(ranks.map((rank, index) => [rank.id, index] as const));
  const finalRanks = new Map(
    matches.flatMap((match, index) => (match.chunkId ? [[match.chunkId, index] as const] : [])),
  );
  const selectedTableIds = new Set(
    matches.flatMap((match) => (match.tableId ? [match.tableId] : [])),
  );
  for (const manifest of manifests) {
    const document = byDoc.get(manifest.documentId);
    for (const chunk of manifest.chunks) {
      if ((chunk.sourceType ?? 'TEXT') !== 'TABLE') continue;
      const vectorRank = vectorRanks.get(chunk.id);
      const keywordRank = keywordRanks.get(chunk.id);
      const fusedRank = fusedRanks.get(chunk.id);
      const finalRank = finalRanks.get(chunk.id);
      const selected = finalRank != null;
      const tableBlock = manifest.blocks.find(
        (block) =>
          block.kind === 'table' &&
          (block.tableId ?? block.id) === (chunk.tableId ?? chunk.blockIds[0]),
      );
      const resolvedRows =
        tableBlock &&
        resolveTableEvidence(
          tableBlock,
          retrievalQuery,
          tableSelectionContext(manifest, tableBlock),
        );
      const directTableRelevanceScore =
        resolvedRows?.score ??
        deterministicDirectTableRelevanceScore(
          retrievalQuery,
          [chunk.tableCaption, chunk.rawText].filter(Boolean).join('\n'),
        );
      let dropReason = 'TOKEN_BUDGET';
      if (selected) {
        dropReason = 'SELECTED';
      } else if (vectorRank == null && keywordRank == null) {
        dropReason = 'NOT_IN_RAW_RETRIEVAL';
      } else if (selectedTableIds.has(chunk.tableId ?? '')) {
        dropReason = 'DEDUPED';
      } else if (matches.length >= input.topK) {
        dropReason = 'RESULT_SLOT_LIMIT';
      }
      let candidateOrigin = 'MANIFEST_ONLY';
      if (vectorRank != null && keywordRank != null) {
        candidateOrigin = 'HYBRID';
      } else if (vectorRank != null) {
        candidateOrigin = 'VECTOR';
      } else if (keywordRank != null) {
        candidateOrigin = 'KEYWORD';
      }
      logger.debug?.('[knowledge-candidate]', {
        event: 'KNOWLEDGE_TABLE_CANDIDATE_TRACED',
        tenantId: input.principal.tenantId,
        knowledgeBaseId: input.principal.knowledgeBaseId ?? document?.knowledgeBaseId,
        documentId: manifest.documentId,
        fileId: document?.fileId,
        revision: manifest.retrievalRevision,
        chunkId: chunk.id,
        sectionId: chunk.sectionId,
        tableId: chunk.tableId,
        page: chunk.pageStart ?? chunk.page,
        evidenceType: 'TABLE',
        resolvedRowCount: resolvedRows?.rowIndexes.length ?? 0,
        resolvedColumnCount: resolvedRows?.columnIndexes.length ?? 0,
        tableIntentScore: resolvedRows?.intentScore ?? 0,
        candidateOrigin,
        vectorRank,
        keywordRank,
        fusedRank,
        finalRank,
        directTableRelevanceScore,
        selected,
        dropReason,
      });
    }
  }
  matches.forEach((match, rank) => {
    if (
      match.evidenceOrigin !== 'RETAINED_PREVIOUS' &&
      match.evidenceOrigin !== 'EXPLICIT_ENTITY_COVERAGE' &&
      !(match.sameSectionRuleCount ?? 0) &&
      !(match.adjacentRuleCount ?? 0)
    )
      return;
    logger.debug?.('[knowledge-evidence]', {
      event: 'KNOWLEDGE_EVIDENCE_SELECTED',
      tenantId: input.principal.tenantId,
      knowledgeBaseId: input.principal.knowledgeBaseId ?? documents[0]?.knowledgeBaseId,
      documentId: match.documentId,
      revision: match.retrievalRevision,
      chunkId: match.chunkId,
      sectionId: match.sectionId,
      tableId: match.tableId,
      page: match.pageStart ?? match.page,
      evidenceType: match.mode,
      evidenceOrigin: match.evidenceOrigin,
      explicitEntityKey: match.explicitEntityKey,
      continuityDepth: match.continuityDepth,
      sameSectionRuleEvidenceCount: match.sameSectionRuleCount,
      crossPageRuleEvidenceCount: match.crossPageRuleCount,
      adjacentRuleEvidenceCount: match.adjacentRuleCount,
      rank,
      score: match.score,
      directTableRelevanceScore: match.directTableRelevanceScore,
    });
  });
  return {
    matches,
    mode,
    diagnostics,
  };
}
