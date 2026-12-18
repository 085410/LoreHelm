import { Schema } from 'mongoose';
import type { ITenantAgentEntitlement } from '~/types';
import { AgentProductStatuses } from '~/types/agentProduct';

const tenantAgentEntitlementSchema: Schema<ITenantAgentEntitlement> =
  new Schema<ITenantAgentEntitlement>(
    {
      tenantId: { type: String, required: true, trim: true, immutable: true, index: true },
      catalogId: {
        type: Schema.Types.ObjectId,
        ref: 'AgentCatalog',
        required: true,
        immutable: true,
        index: true,
      },
      status: {
        type: String,
        enum: AgentProductStatuses,
        required: true,
        default: 'DISABLED',
      },
      provisionedAgentId: { type: Schema.Types.ObjectId, ref: 'Agent' },
      createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
      updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    },
    { timestamps: true },
  );

tenantAgentEntitlementSchema.index({ tenantId: 1, catalogId: 1 }, { unique: true });
tenantAgentEntitlementSchema.index({ catalogId: 1, status: 1, tenantId: 1 });
tenantAgentEntitlementSchema.index({ provisionedAgentId: 1 }, { sparse: true });

export default tenantAgentEntitlementSchema;
