import type { Document, Types } from 'mongoose';
import type { AgentSkillBinding } from './businessSkill';
import type { WorkflowToolReference } from '@lorehelm/data-provider';

export type AgentCatalogWorkflow = {
  tenantId: string;
  ownerUserId: string;
  workflowId: string;
  versionId?: string;
  version?: number;
};

export const AgentProductStatuses = ['ACTIVE', 'DISABLED'] as const;
export type AgentProductStatus = (typeof AgentProductStatuses)[number];

export const AgentSourceTypes = ['PLATFORM_MANAGED', 'TENANT_MANAGED', 'PERSONAL'] as const;
export type AgentSourceType = (typeof AgentSourceTypes)[number];

export type AgentCatalogModelRequirement = {
  provider: string;
  model: string;
};

export type AgentCatalogMcpDependency = {
  catalogKey: string;
  tools: string[];
};

export type AgentCatalog = {
  key: string;
  name: string;
  description?: string;
  icon?: string;
  status: AgentProductStatus;
  orchestrationMode?: 'rateweave' | 'workflow';
  greeting?: string;
  builtinTools?: WorkflowToolReference[];
  workflow?: AgentCatalogWorkflow;
  instructions: string;
  modelRequirement: AgentCatalogModelRequirement;
  modelServiceId?: Types.ObjectId;
  modelCredentialOwnerUserId?: Types.ObjectId;
  modelCredentialOwnerTenantId?: string;
  webSearch: boolean;
  mcpDependencies: AgentCatalogMcpDependency[];
  /** Platform KnowledgeCatalog dependencies. Never contains tenant KnowledgeBase IDs. */
  platformKnowledgeCatalogIds: Types.ObjectId[];
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  skillBindings: AgentSkillBinding[];
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type IAgentCatalog = AgentCatalog & Document<Types.ObjectId>;

export type TenantAgentEntitlement = {
  tenantId: string;
  catalogId: Types.ObjectId;
  status: AgentProductStatus;
  provisionedAgentId?: Types.ObjectId;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type ITenantAgentEntitlement = TenantAgentEntitlement & Document<Types.ObjectId>;
