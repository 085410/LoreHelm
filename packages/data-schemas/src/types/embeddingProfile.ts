import type { Document, Types } from 'mongoose';

export const EmbeddingProfileScopes = ['PERSONAL', 'TENANT_SHARED', 'PLATFORM_MANAGED'] as const;
export const EmbeddingProfileProviders = [
  'OPENAI_COMPATIBLE',
  'OLLAMA',
  'HUGGINGFACE_TEI',
] as const;
export const EmbeddingProfileStatuses = ['UNVERIFIED', 'READY', 'ERROR'] as const;
export const EmbeddingProfileRuntimeHealthStatuses = [
  'UNKNOWN',
  'HEALTHY',
  'DEGRADED',
  'ERROR',
] as const;

export type EmbeddingProfileScope = (typeof EmbeddingProfileScopes)[number];
export type EmbeddingProfileProvider = (typeof EmbeddingProfileProviders)[number];
export type EmbeddingProfileStatus = (typeof EmbeddingProfileStatuses)[number];
export type EmbeddingProfileRuntimeHealth = (typeof EmbeddingProfileRuntimeHealthStatuses)[number];

export interface IEmbeddingProfile {
  tenantId: string;
  ownerUserId: Types.ObjectId;
  name: string;
  scope: EmbeddingProfileScope;
  provider: EmbeddingProfileProvider;
  baseUrl: string;
  model: string;
  dimensions?: number | null;
  credentialEncrypted?: string;
  configVersion: number;
  embeddingFingerprint: string;
  status: EmbeddingProfileStatus;
  lastTestedAt?: Date | null;
  runtimeHealth: EmbeddingProfileRuntimeHealth;
  lastRuntimeErrorCode?: string | null;
  lastRuntimeFailedAt?: Date | null;
  lastRuntimeSucceededAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type IEmbeddingProfileDocument = IEmbeddingProfile & Omit<Document<Types.ObjectId>, 'model'>;

export interface EmbeddingProfileDTO {
  id: string;
  name: string;
  scope: EmbeddingProfileScope;
  provider: EmbeddingProfileProvider;
  baseUrl: string;
  model: string;
  dimensions: number | null;
  configVersion: number;
  embeddingFingerprint: string;
  status: EmbeddingProfileStatus;
  hasCredential: boolean;
  lastTestedAt: Date | null;
  runtimeHealth?: EmbeddingProfileRuntimeHealth;
  lastRuntimeErrorCode?: string | null;
  lastRuntimeFailedAt?: Date | null;
  lastRuntimeSucceededAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
