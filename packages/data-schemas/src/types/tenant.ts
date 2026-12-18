import type { Document, Types } from 'mongoose';
import type { OntologyGrant } from '@lorehelm/data-provider';

export const TenantStatuses = ['PROVISIONING', 'ACTIVE', 'DISABLED'] as const;

export type TenantStatus = (typeof TenantStatuses)[number];

export type LorePierBinding = {
  operationId: string;
  origin: string;
  publicOrigin?: string;
  memberId: string;
  memberEmail?: string;
  ownerId?: string;
  ownerAccount?: string;
  ownerPassword?: string;
  ownerPasswordExpiresAt?: Date;
  wikiCredential?: {
    keyId: number;
    encryptedKey: string;
    assetEndpointId: string;
    encryptedAssetToken: string;
  };
  requestedWorkspaceId?: number;
  workspaceId?: number;
  workspaceName?: string;
  workspaceCreationStarted?: boolean;
  leaseId?: string;
  leaseUntil?: Date;
  openedBy: string;
  openedAt?: Date;
};

export type TenantOntologyEntry = {
  id: string;
  disabled?: boolean;
  grants?: OntologyGrant[];
  connection?: {
    workspaceId: number;
    origin: string;
    knowledgeBaseId: string;
    name: string;
    encryptedKey: string;
    keyId: number;
    assetBridge?: { endpointId: string; encryptedToken: string };
  };
};

export type TenantOntology = {
  revision: number;
  entries: TenantOntologyEntry[];
};

export type Tenant = {
  _id: string;
  slug: string;
  name: string;
  avatar?: string;
  initialAdminEnvelope?: string;
  deletedAt?: Date;
  deletionDueAt?: Date;
  deletionLease?: string;
  deletionFailed?: boolean;
  status: TenantStatus;
  createdBy?: Types.ObjectId;
  LorePier?: LorePierBinding;
  ontology?: TenantOntology;
  createdAt: Date;
  updatedAt: Date;
};

export type ITenant = Tenant & Document;

export type CreateTenantData = {
  _id: string;
  slug: string;
  name: string;
  avatar?: string;
  initialAdminEnvelope?: string;
  status?: TenantStatus;
  createdBy?: string | Types.ObjectId;
};
