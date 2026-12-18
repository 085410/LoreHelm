import { Schema } from 'mongoose';
import type {
  CloudListing,
  CloudTool,
  CloudMarketPage,
  CloudDocument,
  CloudCatalogEntry,
} from '@lorehelm/data-provider';

export interface PublicMCPListingRecord {
  key: string;
  listing: CloudListing | CloudCatalogEntry;
  endpoint?: string;
  admissionVersion?: number;
  admissionFreshUntil?: Date;
  document?: CloudDocument;
  imageSources?: Record<string, string>;
  expiresAt: Date;
}
export interface PublicMCPMarketPageRecord {
  key: string;
  page: CloudMarketPage;
  freshUntil: Date;
  expiresAt: Date;
}
export interface PersonalMCPConnectionRecord {
  tenantId: string;
  userId: string;
  slot: number;
  listingId: string;
  name: string;
  listing: CloudListing;
  secrets: string;
  enabled: boolean;
  disconnected: boolean;
  configRevision: number;
  credentialRevision: number;
  schemaRevision: string;
  authentication: 'PENDING' | 'AUTHENTICATED' | 'ANONYMOUS' | 'REVOKED';
  discovery: 'PENDING' | 'COMPLETE' | 'PARTIAL' | 'FAILED';
  health: 'UNKNOWN' | 'READY' | 'OFFLINE' | 'INCOMPATIBLE';
  reason?: string;
  tools: CloudTool[];
  discoveredAt?: Date;
  principal: 'UNKNOWN' | 'USER' | 'APPLICATION';
  oauthLock?: string;
  oauthLockUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}
export interface CloudOAuthAttemptRecord {
  stateHash: string;
  tenantId: string;
  userId: string;
  connectionId: string;
  configRevision: number;
  credentialRevision: number;
  browserHash: string;
  encrypted: string;
  status: 'PENDING' | 'RECEIVED' | 'CONSUMED' | 'CANCELLED';
  expiresAt: Date;
}
export interface CloudApprovalRecord {
  tenantId: string;
  userId: string;
  connectionId: string;
  configRevision: number;
  credentialRevision: number;
  schemaRevision: string;
  toolName: string;
  argumentHash: string;
  summary: string;
  target: string;
  status: 'PENDING' | 'APPROVED' | 'DENIED' | 'CONSUMED';
  expiresAt: Date;
  autoApproveAt?: Date;
}
const listingSchema = new Schema<PublicMCPListingRecord>(
  {
    key: { type: String, required: true, unique: true },
    listing: { type: Schema.Types.Mixed, required: true },
    endpoint: { type: String, select: false },
    admissionVersion: Number,
    admissionFreshUntil: Date,
    document: { type: Schema.Types.Mixed, select: false },
    imageSources: { type: Schema.Types.Mixed, select: false },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, strict: 'throw' },
);
const marketPageSchema = new Schema<PublicMCPMarketPageRecord>(
  {
    key: { type: String, required: true, unique: true },
    page: { type: Schema.Types.Mixed, required: true },
    freshUntil: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { strict: 'throw' },
);
marketPageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const connectionSchema = new Schema<PersonalMCPConnectionRecord>(
  {
    tenantId: { type: String, required: true, immutable: true },
    userId: { type: String, required: true, immutable: true },
    slot: { type: Number, required: true, min: 0, max: 19, select: false },
    listingId: { type: String, required: true, immutable: true },
    name: { type: String, required: true, maxlength: 160 },
    listing: { type: Schema.Types.Mixed, required: true },
    secrets: { type: String, required: true, select: false },
    enabled: { type: Boolean, default: false },
    disconnected: { type: Boolean, default: false },
    configRevision: { type: Number, default: 1 },
    credentialRevision: { type: Number, default: 1 },
    schemaRevision: { type: String, default: '' },
    authentication: {
      type: String,
      enum: ['PENDING', 'AUTHENTICATED', 'ANONYMOUS', 'REVOKED'],
      default: 'PENDING',
    },
    discovery: {
      type: String,
      enum: ['PENDING', 'COMPLETE', 'PARTIAL', 'FAILED'],
      default: 'PENDING',
    },
    health: {
      type: String,
      enum: ['UNKNOWN', 'READY', 'OFFLINE', 'INCOMPATIBLE'],
      default: 'UNKNOWN',
    },
    reason: String,
    tools: { type: Schema.Types.Mixed, default: [] },
    discoveredAt: Date,
    principal: { type: String, enum: ['UNKNOWN', 'USER', 'APPLICATION'], default: 'UNKNOWN' },
    oauthLock: { type: String, select: false },
    oauthLockUntil: { type: Date, select: false },
  },
  { timestamps: true, strict: 'throw', minimize: false },
);
connectionSchema.index({ tenantId: 1, userId: 1, enabled: 1 });
connectionSchema.index({ tenantId: 1, userId: 1, slot: 1 }, { unique: true });
const attemptSchema = new Schema<CloudOAuthAttemptRecord>(
  {
    stateHash: { type: String, required: true, unique: true },
    tenantId: { type: String, required: true },
    userId: { type: String, required: true },
    connectionId: { type: String, required: true },
    configRevision: { type: Number, required: true },
    credentialRevision: { type: Number, required: true },
    browserHash: { type: String, required: true },
    encrypted: { type: String, required: true, select: false },
    status: {
      type: String,
      enum: ['PENDING', 'RECEIVED', 'CONSUMED', 'CANCELLED'],
      default: 'PENDING',
    },
    expiresAt: { type: Date, required: true },
  },
  { strict: 'throw' },
);
attemptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
attemptSchema.index({ tenantId: 1, userId: 1, connectionId: 1 });
const approvalSchema = new Schema<CloudApprovalRecord>(
  {
    tenantId: { type: String, required: true },
    userId: { type: String, required: true },
    connectionId: { type: String, required: true },
    configRevision: Number,
    credentialRevision: Number,
    schemaRevision: String,
    toolName: String,
    argumentHash: String,
    summary: String,
    target: String,
    status: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'DENIED', 'CONSUMED'],
      default: 'PENDING',
    },
    expiresAt: { type: Date, required: true },
    autoApproveAt: Date,
  },
  { strict: 'throw' },
);
approvalSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export function createCloudModels(mongoose: typeof import('mongoose')): {
  listings: import('mongoose').Model<PublicMCPListingRecord>;
  pages: import('mongoose').Model<PublicMCPMarketPageRecord>;
  connections: import('mongoose').Model<PersonalMCPConnectionRecord>;
  attempts: import('mongoose').Model<CloudOAuthAttemptRecord>;
  approvals: import('mongoose').Model<CloudApprovalRecord>;
} {
  return {
    pages:
      (mongoose.models
        .PublicMCPMarketPage as import('mongoose').Model<PublicMCPMarketPageRecord>) ||
      mongoose.model('PublicMCPMarketPage', marketPageSchema),
    listings:
      (mongoose.models.PublicMCPListing as import('mongoose').Model<PublicMCPListingRecord>) ||
      mongoose.model('PublicMCPListing', listingSchema),
    connections:
      (mongoose.models
        .PersonalMCPConnection as import('mongoose').Model<PersonalMCPConnectionRecord>) ||
      mongoose.model('PersonalMCPConnection', connectionSchema),
    attempts:
      (mongoose.models.CloudOAuthAttempt as import('mongoose').Model<CloudOAuthAttemptRecord>) ||
      mongoose.model('CloudOAuthAttempt', attemptSchema),
    approvals:
      (mongoose.models.CloudMCPApproval as import('mongoose').Model<CloudApprovalRecord>) ||
      mongoose.model('CloudMCPApproval', approvalSchema),
  };
}
