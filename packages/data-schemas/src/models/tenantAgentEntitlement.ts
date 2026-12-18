import { Model } from 'mongoose';
import type { ITenantAgentEntitlement } from '~/types';
import tenantAgentEntitlementSchema from '~/schema/tenantAgentEntitlement';

/** Platform control-plane model: tenantId is explicit and queries must scope it deliberately. */
export function createTenantAgentEntitlementModel(
  mongoose: typeof import('mongoose'),
): Model<ITenantAgentEntitlement> {
  return (
    mongoose.models.TenantAgentEntitlement ||
    mongoose.model<ITenantAgentEntitlement>('TenantAgentEntitlement', tenantAgentEntitlementSchema)
  );
}
