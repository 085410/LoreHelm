import type { Document, Types } from 'mongoose';
import type {
  TKnowledgeProcessingSettings,
  TKnowledgeParsedMetadata,
  TKnowledgeIndexingState,
} from '@lorehelm/data-provider';

export const KnowledgeBaseScopes = ['PERSONAL', 'TENANT_SHARED', 'PLATFORM_MANAGED'] as const;
export const KnowledgeBaseStatuses = ['READY', 'STALE', 'REINDEXING', 'DELETING', 'ERROR'] as const;
export const KnowledgeBaseDocumentStatuses = ['PENDING', 'INDEXING', 'READY', 'ERROR'] as const;

export type KnowledgeBaseScope = (typeof KnowledgeBaseScopes)[number];
export type KnowledgeBaseStatus = (typeof KnowledgeBaseStatuses)[number];
export type KnowledgeBaseDocumentStatus = (typeof KnowledgeBaseDocumentStatuses)[number];

export interface IKnowledgeBase {
  processingSettings?: TKnowledgeProcessingSettings;
  tenantId: string;
  ownerUserId: Types.ObjectId;
  scope: KnowledgeBaseScope;
  name: string;
  description?: string;
  embeddingProfileId: Types.ObjectId;
  embeddingFingerprint: string;
  chunkSize: number;
  chunkOverlap: number;
  status: KnowledgeBaseStatus;
  lastIndexedAt?: Date | null;
  lastErrorCode?: string | null;
  indexVersion: number;
  /** Platform catalog provenance. Present only on tenant-local official knowledge copies. */
  platformCatalogId?: Types.ObjectId;
  platformCatalogVersion?: number;
  platformSourceKnowledgeBaseId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export type IKnowledgeBaseDocument = IKnowledgeBase & Document<Types.ObjectId>;

export interface IKnowledgeBaseDocumentRecord extends TKnowledgeIndexingState {
  platformCatalogVersion?: number;
  platformSourceDocumentId?: Types.ObjectId;
  platformSourceRetrievalRevision?: string;
  parsedMetadata?: TKnowledgeParsedMetadata;
  retrievalRevision?: string | null;
  artifactRef?: string | null;
  pendingArtifactRefs?: string[];
  lexicalIndexStatus?: 'PENDING' | 'READY' | 'ERROR' | null;
  tenantId: string;
  ownerUserId: Types.ObjectId;
  knowledgeBaseId: Types.ObjectId;
  fileId: string;
  status: KnowledgeBaseDocumentStatus;
  chunkCount: number;
  indexedFingerprint?: string | null;
  indexedAt?: Date | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type IKnowledgeBaseDocumentDocument = IKnowledgeBaseDocumentRecord &
  Document<Types.ObjectId>;

export interface KnowledgeBaseDTO {
  processingSettings?: TKnowledgeProcessingSettings;
  id: string;
  ownerUserId: string;
  scope: KnowledgeBaseScope;
  name: string;
  description: string;
  embeddingProfileId: string;
  embeddingFingerprint: string;
  chunkSize: number;
  chunkOverlap: number;
  status: KnowledgeBaseStatus;
  lastIndexedAt: Date | null;
  lastErrorCode: string | null;
  indexVersion: number;
  platformCatalogId?: string;
  platformCatalogVersion?: number;
  platformSourceKnowledgeBaseId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IKnowledgeBaseAccessGrant {
  tenantId: string;
  knowledgeBaseId: Types.ObjectId;
  userId: Types.ObjectId;
  grantedByUserId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export type IKnowledgeBaseAccessGrantDocument = IKnowledgeBaseAccessGrant &
  Document<Types.ObjectId>;

export interface KnowledgeBaseAccessGrantDTO {
  id: string;
  knowledgeBaseId: string;
  userId: string;
  grantedByUserId: string;
  createdAt: Date;
}

export interface KnowledgeBaseDocumentDTO extends TKnowledgeIndexingState {
  platformCatalogVersion?: number;
  platformSourceDocumentId?: string;
  platformSourceRetrievalRevision?: string;
  availabilityStatus?: 'READY' | 'UNAVAILABLE';
  parsedMetadata?: TKnowledgeParsedMetadata;
  retrievalRevision?: string | null;
  artifactRef?: string | null;
  pendingArtifactRefs?: string[];
  lexicalIndexStatus?: 'PENDING' | 'READY' | 'ERROR' | null;
  id: string;
  knowledgeBaseId: string;
  fileId: string;
  status: KnowledgeBaseDocumentStatus;
  chunkCount: number;
  indexedFingerprint: string | null;
  indexedAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}
