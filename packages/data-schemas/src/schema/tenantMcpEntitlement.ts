import { Schema } from 'mongoose';
import type { ITenantMCPEntitlement } from '~/types';
import { MCPProductStatuses } from '~/types/mcpProduct';

const tenantMcpEntitlementSchema: Schema<ITenantMCPEntitlement> = new Schema<ITenantMCPEntitlement>(
  {
    tenantId: { type: String, required: true, trim: true, immutable: true, index: true },
    catalogId: {
      type: Schema.Types.ObjectId,
      ref: 'MCPServiceCatalog',
      required: true,
      immutable: true,
      index: true,
    },
    status: {
      type: String,
      enum: MCPProductStatuses,
      required: true,
      default: 'DISABLED',
    },
    provisionedServerId: { type: Schema.Types.ObjectId, ref: 'MCPServer' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

tenantMcpEntitlementSchema.index({ tenantId: 1, catalogId: 1 }, { unique: true });
tenantMcpEntitlementSchema.index({ catalogId: 1, status: 1, tenantId: 1 });
tenantMcpEntitlementSchema.index({ provisionedServerId: 1 }, { sparse: true });

export default tenantMcpEntitlementSchema;
