import type { Document, Types } from 'mongoose';
import type { MCPOptions, TMCPPermissionDiscoveredTool } from '@lorehelm/data-provider';
import type { MCPSemanticMetadata } from './businessSkill';

export const MCPProductStatuses = ['ACTIVE', 'DISABLED'] as const;
export type MCPProductStatus = (typeof MCPProductStatuses)[number];

export const MCPHealthStatuses = ['UNKNOWN', 'AVAILABLE', 'UNAVAILABLE'] as const;
export type MCPHealthStatus = (typeof MCPHealthStatuses)[number];
export type MCPInspectionState = {
  checkedAt?: Date;
  nextAt?: Date;
  leaseUntil?: Date;
  leaseOwner?: string;
  status?: 'SUCCESS' | 'FAILED' | 'MANUAL_REQUIRED';
  reasonCode?: string;
};
export type MCPHealthSnapshot = {
  status: MCPHealthStatus;
  checkedAt: Date;
  reasonCode?: string;
};

export const MCPServerSourceTypes = ['PLATFORM_MANAGED', 'TENANT_MANAGED', 'PERSONAL'] as const;
export type MCPServerSourceType = (typeof MCPServerSourceTypes)[number];

export type MCPServiceCatalog = {
  key: string;
  name: string;
  /** Internal normalized comparison key; never exposed as display metadata. */
  nameKey?: string;
  description?: string;
  icon?: string;
  status: MCPProductStatus;
  /** Encrypted-at-rest logical input; it is reprocessed when provisioning a tenant server. */
  connectionTemplate: MCPOptions;
  /** Authoritative, platform-owned Builder inventory refreshed by an explicit connection test. */
  toolInventory?: {
    connectionFingerprint: string;
    tools: TMCPPermissionDiscoveredTool[];
    refreshedAt: Date;
  };
  /** Last bounded connection check; independent from the manual lifecycle status. */
  health?: MCPHealthSnapshot;
  inspection?: MCPInspectionState;
  semanticMetadata?: MCPSemanticMetadata;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type IMCPServiceCatalog = MCPServiceCatalog & Document<Types.ObjectId>;

export type TenantMCPEntitlement = {
  tenantId: string;
  catalogId: Types.ObjectId;
  status: MCPProductStatus;
  provisionedServerId?: Types.ObjectId;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type ITenantMCPEntitlement = TenantMCPEntitlement & Document<Types.ObjectId>;
