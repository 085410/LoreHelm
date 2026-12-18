import type { Document, Types } from 'mongoose';

export const PlatformKnowledgeStatuses = ['ACTIVE', 'DISABLED'] as const;
export type PlatformKnowledgeStatus = (typeof PlatformKnowledgeStatuses)[number];
export const PlatformKnowledgeMaterializationStatuses = [
  'IDLE',
  'SYNCING',
  'SYNCED',
  'FAILED',
] as const;
export type PlatformKnowledgeMaterializationStatus =
  (typeof PlatformKnowledgeMaterializationStatuses)[number];

export interface IKnowledgeCatalog {
  key: string;
  name: string;
  description?: string;
  platformKnowledgeBaseId: Types.ObjectId;
  status: PlatformKnowledgeStatus;
  version: number;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export type IKnowledgeCatalogDocument = IKnowledgeCatalog & Document<Types.ObjectId>;

export interface ITenantPlatformKnowledgeEntitlement {
  tenantId: string;
  catalogId: Types.ObjectId;
  status: PlatformKnowledgeStatus;
  catalogVersion: number;
  provisionedKnowledgeBaseId?: Types.ObjectId;
  materializationStatus?: PlatformKnowledgeMaterializationStatus;
  materializationTargetVersion?: number;
  materializationErrorCode?: string | null;
  materializationFailedStage?: string | null;
  materializationStartedAt?: Date | null;
  materializationCompletedAt?: Date | null;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export type ITenantPlatformKnowledgeEntitlementDocument = ITenantPlatformKnowledgeEntitlement &
  Document<Types.ObjectId>;
