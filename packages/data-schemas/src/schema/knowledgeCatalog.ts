import { Schema } from 'mongoose';
import type { IKnowledgeCatalogDocument } from '~/types/platformKnowledge';
import { PlatformKnowledgeStatuses } from '~/types/platformKnowledge';

const CATALOG_KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;

const knowledgeCatalogSchema: Schema<IKnowledgeCatalogDocument> = new Schema(
  {
    key: {
      type: String,
      required: true,
      immutable: true,
      trim: true,
      lowercase: true,
      match: [CATALOG_KEY_PATTERN, 'is invalid'],
    },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 2000, default: '' },
    platformKnowledgeBaseId: {
      type: Schema.Types.ObjectId,
      ref: 'KnowledgeBase',
      required: true,
      immutable: true,
    },
    status: {
      type: String,
      enum: PlatformKnowledgeStatuses,
      required: true,
      default: 'ACTIVE',
    },
    version: { type: Number, required: true, default: 1, min: 1, validate: Number.isInteger },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

knowledgeCatalogSchema.index({ key: 1 }, { unique: true });
knowledgeCatalogSchema.index({ platformKnowledgeBaseId: 1 }, { unique: true });
knowledgeCatalogSchema.index({ status: 1, updatedAt: -1 });

export default knowledgeCatalogSchema;
