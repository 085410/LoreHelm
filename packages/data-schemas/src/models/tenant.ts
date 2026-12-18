import { Model } from 'mongoose';
import type { ITenant } from '~/types';
import tenantSchema from '~/schema/tenant';

/** Tenant is a global control-plane model and must never use tenant isolation. */
export function createTenantModel(mongoose: typeof import('mongoose')): Model<ITenant> {
  return mongoose.models.Tenant || mongoose.model<ITenant>('Tenant', tenantSchema);
}
