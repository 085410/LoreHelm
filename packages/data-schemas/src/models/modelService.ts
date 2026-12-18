import { Model } from 'mongoose';
import type { IModelServiceDocument } from '~/types/modelService';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import modelServiceSchema from '~/schema/modelService';

export function createModelServiceModel(
  mongoose: typeof import('mongoose'),
): Model<IModelServiceDocument> {
  applyTenantIsolation(modelServiceSchema);
  return (
    mongoose.models.ModelService ||
    mongoose.model<IModelServiceDocument>('ModelService', modelServiceSchema)
  );
}
