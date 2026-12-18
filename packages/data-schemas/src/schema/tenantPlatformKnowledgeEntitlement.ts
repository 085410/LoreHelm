import { Schema } from 'mongoose';
import type { ITenantPlatformKnowledgeEntitlementDocument } from '~/types/platformKnowledge';
import {
  PlatformKnowledgeMaterializationStatuses,
  PlatformKnowledgeStatuses,
} from '~/types/platformKnowledge';

const tenantPlatformKnowledgeEntitlementSchema: Schema<ITenantPlatformKnowledgeEntitlementDocument> =
  new Schema(
    {
      tenantId: { type: String, required: true, immutable: true },
      catalogId: {
        type: Schema.Types.ObjectId,
        ref: 'KnowledgeCatalog',
        required: true,
        immutable: true,
      },
      status: {
        type: String,
        enum: PlatformKnowledgeStatuses,
        required: true,
        default: 'DISABLED',
      },
      catalogVersion: { type: Number, required: true, min: 1, validate: Number.isInteger },
      provisionedKnowledgeBaseId: { type: Schema.Types.ObjectId, ref: 'KnowledgeBase' },
      materializationStatus: {
        type: String,
        enum: PlatformKnowledgeMaterializationStatuses,
        default: 'IDLE',
      },
      materializationTargetVersion: { type: Number, min: 1, validate: Number.isInteger },
      materializationErrorCode: { type: String, maxlength: 120, default: null },
      materializationFailedStage: { type: String, maxlength: 80, default: null },
      materializationStartedAt: { type: Date, default: null },
      materializationCompletedAt: { type: Date, default: null },
      createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
      updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    },
    { timestamps: true },
  );

tenantPlatformKnowledgeEntitlementSchema.index({ tenantId: 1, catalogId: 1 }, { unique: true });
tenantPlatformKnowledgeEntitlementSchema.index(
  { provisionedKnowledgeBaseId: 1 },
  { unique: true, sparse: true },
);
tenantPlatformKnowledgeEntitlementSchema.index({ catalogId: 1, status: 1 });

export default tenantPlatformKnowledgeEntitlementSchema;
