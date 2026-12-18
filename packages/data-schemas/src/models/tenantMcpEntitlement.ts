import { Model } from 'mongoose';
import type { ITenantMCPEntitlement } from '~/types';
import tenantMcpEntitlementSchema from '~/schema/tenantMcpEntitlement';

/** Platform control-plane model: tenantId is explicit and queries must scope it deliberately. */
export function createTenantMCPEntitlementModel(
  mongoose: typeof import('mongoose'),
): Model<ITenantMCPEntitlement> {
  return (
    mongoose.models.TenantMCPEntitlement ||
    mongoose.model<ITenantMCPEntitlement>('TenantMCPEntitlement', tenantMcpEntitlementSchema)
  );
}
