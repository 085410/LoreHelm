import type { Model } from 'mongoose';
import type {
  IKnowledgeBaseAccessGrantDocument,
  IKnowledgeBaseDocument,
  IKnowledgeBaseDocumentDocument,
} from '~/types/knowledgeBase';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import knowledgeBaseSchema from '~/schema/knowledgeBase';
import knowledgeBaseDocumentSchema from '~/schema/knowledgeBaseDocument';
import knowledgeBaseAccessGrantSchema from '~/schema/knowledgeBaseAccessGrant';

export function createKnowledgeBaseModel(
  mongoose: typeof import('mongoose'),
): Model<IKnowledgeBaseDocument> {
  applyTenantIsolation(knowledgeBaseSchema);
  return (
    mongoose.models.KnowledgeBase ||
    mongoose.model<IKnowledgeBaseDocument>('KnowledgeBase', knowledgeBaseSchema)
  );
}

export function createKnowledgeBaseAccessGrantModel(
  mongoose: typeof import('mongoose'),
): Model<IKnowledgeBaseAccessGrantDocument> {
  applyTenantIsolation(knowledgeBaseAccessGrantSchema);
  return (
    mongoose.models.KnowledgeBaseAccessGrant ||
    mongoose.model<IKnowledgeBaseAccessGrantDocument>(
      'KnowledgeBaseAccessGrant',
      knowledgeBaseAccessGrantSchema,
    )
  );
}

export function createKnowledgeBaseDocumentModel(
  mongoose: typeof import('mongoose'),
): Model<IKnowledgeBaseDocumentDocument> {
  applyTenantIsolation(knowledgeBaseDocumentSchema);
  return (
    mongoose.models.KnowledgeBaseDocument ||
    mongoose.model<IKnowledgeBaseDocumentDocument>(
      'KnowledgeBaseDocument',
      knowledgeBaseDocumentSchema,
    )
  );
}
