import { Schema } from 'mongoose';
import type { IKnowledgeBaseAccessGrantDocument } from '~/types/knowledgeBase';

const knowledgeBaseAccessGrantSchema: Schema<IKnowledgeBaseAccessGrantDocument> = new Schema(
  {
    tenantId: { type: String, required: true, immutable: true },
    knowledgeBaseId: {
      type: Schema.Types.ObjectId,
      ref: 'KnowledgeBase',
      required: true,
      immutable: true,
    },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    grantedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
  },
  { timestamps: true },
);

knowledgeBaseAccessGrantSchema.index(
  { tenantId: 1, knowledgeBaseId: 1, userId: 1 },
  { unique: true },
);
knowledgeBaseAccessGrantSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });

export default knowledgeBaseAccessGrantSchema;
