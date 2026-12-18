import { Schema } from 'mongoose';
import type { IAgent } from '~/types';
import { AgentSourceTypes } from '~/types/agentProduct';
import { agentCatalogMcpDependencySchema } from './agentCatalog';

const agentSchema: Schema<IAgent> = new Schema<IAgent>(
  {
    configVersion: { type: Number, default: 0, min: 0 },
    id: {
      type: String,
      required: true,
    },
    name: {
      type: String,
    },
    description: {
      type: String,
    },
    instructions: {
      type: String,
    },
    greeting: { type: String, maxlength: 8000 },
    ontologySourceIds: { type: [String], default: [] },
    workflowRequired: { type: Boolean, immutable: true },
    builtinTools: { type: [Schema.Types.Mixed], default: undefined },
    defaultWorkflowId: { type: String },
    avatar: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    provider: {
      type: String,
      required: function (this: IAgent): boolean {
        return this.workflowRequired !== true;
      },
    },
    model: {
      type: String,
      required: function (this: IAgent): boolean {
        return this.workflowRequired !== true;
      },
    },
    modelServiceId: { type: Schema.Types.ObjectId, ref: 'ModelService' },
    modelCredentialOwnerUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    modelCredentialOwnerTenantId: { type: String },
    model_parameters: {
      type: Object,
    },
    artifacts: {
      type: String,
    },
    access_level: {
      type: Number,
    },
    recursion_limit: {
      type: Number,
    },
    tools: {
      type: [String],
      default: undefined,
    },
    requestedMcpDependencies: {
      type: [agentCatalogMcpDependencySchema],
      default: undefined,
    },
    /** Tenant-local shared Knowledge Base bindings. Never copied to AgentCatalog. */
    knowledgeBaseIds: {
      type: [Schema.Types.ObjectId],
      ref: 'KnowledgeBase',
      default: [],
    },
    platformKnowledgeCatalogIds: {
      type: [Schema.Types.ObjectId],
      ref: 'KnowledgeCatalog',
      default: [],
    },
    /** LoreHelm Business Skill references. Intentionally separate from LoreHelm `skills`. */
    toolExecutionMode: {
      type: String,
      enum: ['DIRECT_MCP', 'SKILL_DERIVED'],
      default: 'DIRECT_MCP',
    },
    skillBindings: {
      type: [
        {
          skillId: { type: Schema.Types.ObjectId, ref: 'BusinessSkill', required: true },
          revisionId: { type: Schema.Types.ObjectId, ref: 'BusinessSkillRevision' },
          _id: false,
        },
      ],
      default: [],
    },
    skills: {
      type: [String],
      default: undefined,
    },
    skills_enabled: {
      type: Boolean,
      default: undefined,
    },
    tool_kwargs: {
      type: [{ type: Schema.Types.Mixed }],
    },
    actions: {
      type: [String],
      default: undefined,
    },
    author: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: function (this: IAgent) {
        return this.sourceType !== 'PLATFORM_MANAGED';
      },
    },
    authorName: {
      type: String,
      default: undefined,
    },
    hide_sequential_outputs: {
      type: Boolean,
    },
    end_after_tools: {
      type: Boolean,
    },
    /** @deprecated Use edges instead */
    agent_ids: {
      type: [String],
    },
    edges: {
      type: [{ type: Schema.Types.Mixed }],
      default: [],
    },
    conversation_starters: {
      type: [String],
      default: [],
    },
    tool_resources: {
      type: Schema.Types.Mixed,
      default: {},
    },
    versions: {
      type: [Schema.Types.Mixed],
      default: [],
    },
    category: {
      type: String,
      trim: true,
      index: true,
      default: 'general',
    },
    support_contact: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    is_promoted: {
      type: Boolean,
      default: false,
      index: true,
    },
    /** MCP server names extracted from tools for efficient querying */
    mcpServerNames: {
      type: [String],
      default: [],
      index: true,
    },
    /** Per-tool configuration (defer_loading, allowed_callers) */
    tool_options: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    /** Subagent spawning configuration — isolated-context child agents. */
    subagents: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    tenantId: {
      type: String,
      index: true,
    },
    sourceType: {
      type: String,
      enum: AgentSourceTypes,
      default: 'TENANT_MANAGED',
      index: true,
    },
    catalogId: { type: Schema.Types.ObjectId, ref: 'AgentCatalog', index: true },
    entitlementId: { type: Schema.Types.ObjectId, ref: 'TenantAgentEntitlement' },
  },
  {
    timestamps: true,
  },
);

agentSchema.index({ id: 1, tenantId: 1 }, { unique: true });
agentSchema.index({ updatedAt: -1, _id: 1 });
agentSchema.index({ 'edges.to': 1 });
agentSchema.index({ modelServiceId: 1 });
agentSchema.index({ entitlementId: 1 }, { unique: true, sparse: true });

export default agentSchema;
