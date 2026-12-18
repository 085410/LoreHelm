import type { Document, Types } from 'mongoose';

export const MCPNetworkPolicyScopeTypes = ['PLATFORM_SHARED', 'TENANT'] as const;
export type MCPNetworkPolicyScopeType = (typeof MCPNetworkPolicyScopeTypes)[number];

export const MCPNetworkPolicyStatuses = ['ACTIVE', 'DISABLED'] as const;
export type MCPNetworkPolicyStatus = (typeof MCPNetworkPolicyStatuses)[number];

export type MCPNetworkPolicy = {
  scopeType: MCPNetworkPolicyScopeType;
  tenantId?: string;
  host: string;
  port: number;
  status: MCPNetworkPolicyStatus;
  description?: string;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type IMCPNetworkPolicy = MCPNetworkPolicy & Document<Types.ObjectId>;
