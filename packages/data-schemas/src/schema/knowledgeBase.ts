import { Schema } from 'mongoose';
import { KNOWLEDGE_BASE_NUMERIC_LIMITS } from '@lorehelm/data-provider';
import type { IKnowledgeBaseDocument } from '~/types/knowledgeBase';
import { KnowledgeBaseScopes, KnowledgeBaseStatuses } from '~/types/knowledgeBase';

const knowledgeBaseSchema: Schema<IKnowledgeBaseDocument> = new Schema(
  {
    processingSettings: {
      enhancedParsing: { type: Boolean, default: false },
      enhancedRetrieval: { type: Boolean, default: true },
      knowledgeTokenLimit: {
        type: Number,
        min: KNOWLEDGE_BASE_NUMERIC_LIMITS.knowledgeTokenLimit.min,
        max: KNOWLEDGE_BASE_NUMERIC_LIMITS.knowledgeTokenLimit.max,
        default: 12000,
        validate: Number.isInteger,
      },
    },
    tenantId: { type: String, required: true, immutable: true },
    ownerUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    scope: {
      type: String,
      enum: KnowledgeBaseScopes,
      required: true,
      default: 'PERSONAL',
      immutable: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    embeddingProfileId: {
      type: Schema.Types.ObjectId,
      ref: 'EmbeddingProfile',
      required: true,
    },
    embeddingFingerprint: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    chunkSize: {
      type: Number,
      required: true,
      min: KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkSize.min,
      max: KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkSize.max,
      default: 1000,
      validate: Number.isInteger,
    },
    chunkOverlap: {
      type: Number,
      required: true,
      min: KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkOverlap.min,
      max: KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkOverlap.max,
      default: 100,
      validate: {
        validator(
          this: IKnowledgeBaseDocument & {
            getUpdate?: () => {
              chunkSize?: number;
              $set?: { chunkSize?: number };
            };
          },
          value: number,
        ) {
          const queryUpdate = this.getUpdate?.();
          const candidateChunkSize =
            queryUpdate?.$set?.chunkSize ?? queryUpdate?.chunkSize ?? this.chunkSize;
          /** Cross-field validation is authoritative in the service, where the
           * current document and partial update are both available. Mongoose
           * update validators expose a Query rather than the document, so an
           * omitted chunkSize must not make an otherwise valid update fail. */
          return (
            Number.isInteger(value) &&
            (typeof candidateChunkSize !== 'number' || value < candidateChunkSize)
          );
        },
        message: 'chunkOverlap must be an integer smaller than chunkSize',
      },
    },
    status: {
      type: String,
      enum: KnowledgeBaseStatuses,
      required: true,
      default: 'READY',
    },
    lastIndexedAt: { type: Date, default: null },
    lastErrorCode: { type: String, maxlength: 120, default: null },
    indexVersion: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: Number.isInteger,
    },
    platformCatalogId: { type: Schema.Types.ObjectId, ref: 'KnowledgeCatalog', immutable: true },
    platformCatalogVersion: { type: Number, min: 1, validate: Number.isInteger },
    platformSourceKnowledgeBaseId: {
      type: Schema.Types.ObjectId,
      ref: 'KnowledgeBase',
      immutable: true,
    },
  },
  { timestamps: true },
);

knowledgeBaseSchema.index({ tenantId: 1, ownerUserId: 1, updatedAt: -1 });
knowledgeBaseSchema.index({ tenantId: 1, ownerUserId: 1, embeddingProfileId: 1 });
knowledgeBaseSchema.index({ tenantId: 1, scope: 1, updatedAt: -1 });
knowledgeBaseSchema.index(
  { tenantId: 1, platformCatalogId: 1 },
  { unique: true, partialFilterExpression: { platformCatalogId: { $exists: true } } },
);

export default knowledgeBaseSchema;
