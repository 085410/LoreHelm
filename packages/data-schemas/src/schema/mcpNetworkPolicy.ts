import { Schema } from 'mongoose';
import type { IMCPNetworkPolicy } from '~/types';
import { MCPNetworkPolicyStatuses, MCPNetworkPolicyScopeTypes } from '~/types/mcpNetworkPolicy';

const mcpNetworkPolicySchema: Schema<IMCPNetworkPolicy> = new Schema<IMCPNetworkPolicy>(
  {
    scopeType: {
      type: String,
      enum: MCPNetworkPolicyScopeTypes,
      required: true,
      immutable: true,
    },
    tenantId: {
      type: String,
      trim: true,
      immutable: true,
      required(this: IMCPNetworkPolicy) {
        return this.scopeType === 'TENANT';
      },
      validate: {
        validator(this: IMCPNetworkPolicy, value?: string) {
          return this.scopeType === 'TENANT' ? Boolean(value) : value == null;
        },
        message: 'tenantId must exist only for TENANT network policies',
      },
    },
    host: { type: String, required: true, trim: true, lowercase: true, immutable: true },
    port: { type: Number, required: true, min: 1, max: 65535, immutable: true },
    status: {
      type: String,
      enum: MCPNetworkPolicyStatuses,
      required: true,
      default: 'ACTIVE',
    },
    description: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

mcpNetworkPolicySchema.index(
  { scopeType: 1, host: 1, port: 1 },
  {
    unique: true,
    partialFilterExpression: { scopeType: 'PLATFORM_SHARED' },
    name: 'mcp_network_platform_address_unique',
  },
);
mcpNetworkPolicySchema.index(
  { scopeType: 1, tenantId: 1, host: 1, port: 1 },
  {
    unique: true,
    partialFilterExpression: { scopeType: 'TENANT' },
    name: 'mcp_network_tenant_address_unique',
  },
);
mcpNetworkPolicySchema.index({ status: 1, scopeType: 1, tenantId: 1 });

export default mcpNetworkPolicySchema;
