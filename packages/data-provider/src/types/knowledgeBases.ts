import type { TEmbeddingProfileRuntimeHealth } from './embeddingProfiles';

export function isKnowledgeBasePdf(document: { filename: string; type: string }): boolean {
  return (
    document.type.split(';')[0].trim().toLowerCase() === 'application/pdf' ||
    /\.pdf$/i.test(document.filename)
  );
}

export type TKnowledgeBaseStatus = 'READY' | 'STALE' | 'REINDEXING' | 'DELETING' | 'ERROR';
export type TKnowledgeBaseDocumentStatus = 'PENDING' | 'INDEXING' | 'READY' | 'ERROR';

export const KnowledgeIndexingStages = [
  'PENDING',
  'PARSING',
  'CHUNKING',
  'EMBEDDING',
  'INDEXING',
  'COMMITTING',
  'CANCEL_REQUESTED',
  'CANCELLING',
  'CANCELLED',
  'READY',
  'ERROR',
] as const;
export type TKnowledgeIndexingProgress = {
  indexingRunId: string;
  stage: (typeof KnowledgeIndexingStages)[number];
  current?: number | null;
  total?: number | null;
  percent?: number | null;
  message?: string | null;
  startedAt: string;
  updatedAt: string;
};
export type TKnowledgeIndexingState = {
  indexingStatus?:
    | 'IDLE'
    | 'RUNNING'
    | 'CANCEL_REQUESTED'
    | 'CANCELLING'
    | 'CANCELLED'
    | 'READY'
    | 'ERROR';
  indexingRunId?: string | null;
  indexingProgress?: TKnowledgeIndexingProgress | null;
  pendingRevision?: string | null;
  indexingStartedAt?: string | null;
  indexingHeartbeatAt?: string | null;
  cancelRequestedAt?: string | null;
  deleteRequestedAt?: string | null;
  deleteRunId?: string | null;
  deleteReason?: 'USER_CANCELLED' | 'DOCUMENT_DELETED' | 'KNOWLEDGE_BASE_DELETED' | null;
  invalidatedIndexingRunId?: string | null;
  cleanupStatus?: 'IDLE' | 'PENDING' | 'RUNNING' | 'CLEANED' | 'RETRY_REQUIRED' | null;
  cleanupUpdatedAt?: string | null;
  cleanupErrorCode?: string | null;
  indexingTerminalAt?: string | null;
  indexingConfigurationFingerprint?: string | null;
  failedStage?: 'PENDING' | 'PARSING' | 'CHUNKING' | 'EMBEDDING' | 'INDEXING' | 'COMMITTING' | null;
};

export type TKnowledgeIndexingRun = {
  documentId: string;
  runId: string;
  status: 'PENDING';
};

export type TKnowledgeProcessingSettings = {
  /** Enables the best available structure-aware parser for supported formats. */
  enhancedParsing?: boolean;
  enhancedRetrieval: boolean;
  knowledgeTokenLimit: number;
};

export const KNOWLEDGE_BASE_NUMERIC_LIMITS = {
  chunkSize: { min: 1, max: 10000 },
  chunkOverlap: { min: 0, max: 9999 },
  knowledgeTokenLimit: { min: 512, max: 100000 },
} as const;

export type TKnowledgeParsedMetadata = {
  parserName?: string;
  parserCapabilities?: {
    headings?: boolean;
    lists?: boolean;
    code?: boolean;
    physicalPages?: boolean;
    tableStructure?: boolean;
    ocrUsed?: boolean;
    ocrPageCount?: number;
    nativeTextPageCount?: number;
  };
  sourceHash: string;
  parserVersion: string;
  chunkingVersion: string;
  capabilities: string[];
  limitations: string[];
};

export type TKnowledgeBase = {
  processingSettings?: TKnowledgeProcessingSettings;
  id: string;
  ownerUserId: string;
  scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED';
  name: string;
  description: string;
  embeddingProfileId: string;
  embeddingFingerprint: string;
  chunkSize: number;
  chunkOverlap: number;
  status: TKnowledgeBaseStatus;
  lastIndexedAt: string | null;
  lastErrorCode: string | null;
  indexVersion: number;
  documentCount: number;
  canManage: boolean;
  canUse: boolean;
  embeddingModel?: string;
  embeddingDimensions?: number | null;
  embeddingRuntimeHealth?: TEmbeddingProfileRuntimeHealth;
  embeddingRuntimeErrorCode?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TKnowledgeBaseDocument = TKnowledgeIndexingState & {
  platformCatalogVersion?: number;
  platformSourceDocumentId?: string;
  platformSourceRetrievalRevision?: string;
  availabilityStatus?: 'READY' | 'UNAVAILABLE';
  parsedMetadata?: TKnowledgeParsedMetadata;
  lexicalIndexStatus?: 'PENDING' | 'READY' | 'ERROR' | null;
  retrievalRevision?: string | null;
  id: string;
  knowledgeBaseId?: string;
  fileId: string;
  filename: string;
  type: string;
  bytes: number;
  status: TKnowledgeBaseDocumentStatus;
  chunkCount: number;
  indexedFingerprint: string | null;
  indexedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TCreateKnowledgeBaseRequest = {
  processingSettings?: TKnowledgeProcessingSettings;
  name: string;
  description?: string;
  embeddingProfileId: string;
  chunkSize?: number;
  chunkOverlap?: number;
};

export type TUpdateKnowledgeBaseRequest = Partial<TCreateKnowledgeBaseRequest>;

export type TChangeKnowledgeBaseEmbeddingProfileRequest = {
  embeddingProfileId: string;
  reindex: boolean;
};

export type TKnowledgeBaseSearchRequest = {
  query: string;
  topK?: number;
};

export type TKnowledgeBaseSearchResult = {
  mode?: 'CHUNK' | 'SECTION' | 'TABLE' | 'FULL_DOCUMENT';
  methods?: Array<'KEYWORD' | 'SEMANTIC'>;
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

export type TKnowledgeBaseSearchResponse = {
  results: TKnowledgeBaseSearchResult[];
  retrievalMode?: 'VECTOR' | 'HYBRID' | 'VECTOR_FALLBACK' | 'LEXICAL_FALLBACK';
  budget?: {
    limit: number;
    estimatedTokens: number;
    counting: 'ESTIMATED';
    purpose: 'RETRIEVAL_TEST';
  };
};

export type TKnowledgeBaseAccessGrant = {
  id: string;
  knowledgeBaseId: string;
  userId: string;
  grantedByUserId?: string;
  name?: string;
  email?: string;
  username?: string;
  createdAt?: string;
};

export type TKnowledgeBaseManagement = { canManage: boolean; canManageCatalog?: boolean };

export type TKnowledgeBaseUsage = {
  assistantNames: string[];
  tenantCount: number;
};

export type TKnowledgeCatalog = {
  id: string;
  key: string;
  name: string;
  description: string;
  platformKnowledgeBaseId: string;
  status: 'ACTIVE' | 'DISABLED';
  version: number;
  createdAt: string;
  updatedAt: string;
  materializations?: Array<{
    tenantId: string;
    tenantName: string;
    currentVersion: number;
    targetVersion: number;
    status: 'IDLE' | 'SYNCING' | 'SYNCED' | 'FAILED';
    errorCode?: string | null;
    failedStage?: string | null;
    updatedAt?: string;
  }>;
};

export type TAgentKnowledgeBaseSummary = {
  id: string;
  name: string;
  status: TKnowledgeBaseStatus;
  embeddingModel: string;
  dimensions: number | null;
};
