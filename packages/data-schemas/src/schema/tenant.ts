import { Schema } from 'mongoose';
import type { ITenant, LorePierBinding, TenantOntologyEntry } from '~/types';
import { TenantStatuses } from '~/types/tenant';

const TENANT_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const LorePierBindingSchema = new Schema<LorePierBinding>(
  {
    operationId: { type: String, required: true },
    origin: { type: String, required: true },
    publicOrigin: String,
    memberId: { type: String, required: true },
    memberEmail: String,
    ownerId: String,
    ownerAccount: String,
    ownerPassword: String,
    ownerPasswordExpiresAt: Date,
    wikiCredential: {
      type: new Schema(
        {
          keyId: { type: Number, required: true },
          encryptedKey: { type: String, required: true },
          assetEndpointId: { type: String, required: true },
          encryptedAssetToken: { type: String, required: true },
        },
        { _id: false },
      ),
      default: undefined,
    },
    requestedWorkspaceId: Number,
    workspaceId: Number,
    workspaceName: String,
    workspaceCreationStarted: Boolean,
    leaseId: String,
    leaseUntil: Date,
    openedBy: { type: String, required: true },
    openedAt: Date,
  },
  { _id: false },
);

const ontologyGrantSchema = new Schema(
  {
    type: { type: String, enum: ['user', 'group', 'role'] },
    id: String,
    level: String,
    name: String,
  },
  { _id: false },
);

const ontologyEntrySchema = new Schema<TenantOntologyEntry>(
  {
    id: { type: String, required: true },
    disabled: Boolean,
    grants: { type: [ontologyGrantSchema], default: undefined },
    connection: {
      type: new Schema(
        {
          workspaceId: Number,
          origin: String,
          knowledgeBaseId: String,
          name: String,
          encryptedKey: String,
          keyId: Number,
          assetBridge: {
            type: new Schema({ endpointId: String, encryptedToken: String }, { _id: false }),
            default: undefined,
          },
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  { _id: false },
);

const tenantSchema: Schema<ITenant> = new Schema<ITenant>(
  {
    _id: {
      type: String,
      required: true,
      immutable: true,
    },
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      immutable: true,
      match: [TENANT_SLUG_PATTERN, 'is invalid'],
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    avatar: { type: String, maxlength: 2048 },
    initialAdminEnvelope: { type: String, select: false, immutable: true },
    deletedAt: Date,
    deletionDueAt: { type: Date, select: false },
    deletionLease: { type: String, select: false },
    deletionFailed: Boolean,
    status: {
      type: String,
      enum: TenantStatuses,
      required: true,
      default: 'PROVISIONING',
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      immutable: true,
    },
    LorePier: { type: LorePierBindingSchema, select: false },
    ontology: {
      type: new Schema({ revision: Number, entries: [ontologyEntrySchema] }, { _id: false }),
      select: false,
    },
  },
  { timestamps: true },
);

tenantSchema.index({ slug: 1 }, { unique: true });
tenantSchema.index({ status: 1 });
tenantSchema.index({ deletionDueAt: 1 }, { sparse: true });
tenantSchema.index(
  { 'LorePier.workspaceId': 1 },
  { unique: true, partialFilterExpression: { 'LorePier.workspaceId': { $type: 'number' } } },
);

export default tenantSchema;
