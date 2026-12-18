import { Model } from 'mongoose';
import type { IMCPNetworkPolicy } from '~/types';
import mcpNetworkPolicySchema from '~/schema/mcpNetworkPolicy';

/** Platform control-plane model: tenant scoping is explicit in each TENANT policy. */
export function createMCPNetworkPolicyModel(
  mongoose: typeof import('mongoose'),
): Model<IMCPNetworkPolicy> {
  return (
    mongoose.models.MCPNetworkPolicy ||
    mongoose.model<IMCPNetworkPolicy>('MCPNetworkPolicy', mcpNetworkPolicySchema)
  );
}
