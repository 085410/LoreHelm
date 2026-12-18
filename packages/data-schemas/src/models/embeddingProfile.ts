import type { Model } from 'mongoose';
import type { IEmbeddingProfileDocument } from '~/types/embeddingProfile';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import embeddingProfileSchema from '~/schema/embeddingProfile';

export function createEmbeddingProfileModel(
  mongoose: typeof import('mongoose'),
): Model<IEmbeddingProfileDocument> {
  applyTenantIsolation(embeddingProfileSchema);
  return (
    mongoose.models.EmbeddingProfile ||
    mongoose.model<IEmbeddingProfileDocument>('EmbeddingProfile', embeddingProfileSchema)
  );
}
