import { Document, Types } from 'mongoose';
import type {
  GraphEdge,
  AgentToolOptions,
  AgentToolResources,
  AgentSubagentsConfig,
} from '@lorehelm/data-provider';
import type { AgentCatalogMcpDependency, AgentSourceType } from './agentProduct';
import type { AgentSkillBinding } from './businessSkill';

export interface ISupportContact {
  name?: string;
  email?: string;
}

export interface IAgent extends Omit<Document, 'model'> {
  id: string;
  configVersion?: number;
  name?: string;
  description?: string;
  instructions?: string;
  ontologySourceIds?: string[];
  greeting?: string;
  workflowRequired?: boolean;
  builtinTools?: import('@lorehelm/data-provider').WorkflowToolReference[];
  defaultWorkflowId?: string;
  avatar?: {
    filepath: string;
    source: string;
  };
  provider: string;
  model: string;
  modelServiceId?: Types.ObjectId;
  modelCredentialOwnerUserId?: Types.ObjectId;
  modelCredentialOwnerTenantId?: string;
  model_parameters?: Record<string, unknown>;
  artifacts?: string;
  access_level?: number;
  recursion_limit?: number;
  tools?: string[];
  requestedMcpDependencies?: AgentCatalogMcpDependency[];
  /** Tenant-local TENANT_SHARED Knowledge Base bindings. */
  knowledgeBaseIds?: Types.ObjectId[];
  /** Official catalog dependencies copied from AgentCatalog onto a tenant-local materialized Agent. */
  platformKnowledgeCatalogIds?: Types.ObjectId[];
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  skillBindings?: AgentSkillBinding[];
  skills?: string[];
  skills_enabled?: boolean;
  tool_kwargs?: Array<unknown>;
  actions?: string[];
  author?: Types.ObjectId;
  authorName?: string;
  hide_sequential_outputs?: boolean;
  end_after_tools?: boolean;
  /** @deprecated Use edges instead */
  agent_ids?: string[];
  edges?: GraphEdge[];
  conversation_starters?: string[];
  tool_resources?: AgentToolResources;
  versions?: Omit<IAgent, 'versions'>[];
  category: string;
  support_contact?: ISupportContact;
  is_promoted?: boolean;
  /** MCP server names extracted from tools for efficient querying */
  mcpServerNames?: string[];
  /** Per-tool configuration (defer_loading, allowed_callers) */
  tool_options?: AgentToolOptions;
  /** Subagent spawning configuration — isolated-context child agents. */
  subagents?: AgentSubagentsConfig;
  tenantId?: string;
  sourceType?: AgentSourceType;
  catalogId?: Types.ObjectId;
  entitlementId?: Types.ObjectId;
}
