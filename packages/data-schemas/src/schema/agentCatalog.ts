import { Schema } from 'mongoose';
import { Constants } from '@lorehelm/data-provider';
import type { AgentCatalogMcpDependency, IAgentCatalog } from '~/types';
import { AgentProductStatuses } from '~/types/agentProduct';

const AGENT_CATALOG_KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;

export const agentCatalogMcpDependencySchema: Schema<AgentCatalogMcpDependency> =
  new Schema<AgentCatalogMcpDependency>(
    {
      catalogKey: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
        match: [AGENT_CATALOG_KEY_PATTERN, 'is invalid'],
      },
      tools: {
        type: [String],
        required: true,
        validate: {
          validator(tools: string[]) {
            if (!Array.isArray(tools) || tools.length === 0) {
              return false;
            }
            return tools.every(
              (tool) =>
                typeof tool === 'string' &&
                tool.trim().length > 0 &&
                tool === tool.trim() &&
                !tool.includes(Constants.mcp_delimiter),
            );
          },
          message:
            'mcpDependencies.tools must be non-empty exact MCP tool names, not tenant serialized keys',
        },
      },
    },
    { _id: false },
  );

const agentCatalogSchema: Schema<IAgentCatalog> = new Schema<IAgentCatalog>(
  {
    key: {
      type: String,
      required: true,
      immutable: true,
      trim: true,
      lowercase: true,
      match: [AGENT_CATALOG_KEY_PATTERN, 'is invalid'],
    },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 2000 },
    icon: { type: String, trim: true, maxlength: 2048 },
    status: {
      type: String,
      enum: AgentProductStatuses,
      required: true,
      default: 'ACTIVE',
    },
    orchestrationMode: { type: String, enum: ['rateweave', 'workflow'] },
    greeting: { type: String, default: '', maxlength: 8000 },
    builtinTools: { type: [Schema.Types.Mixed], default: [] },
    workflow: {
      type: new Schema(
        {
          tenantId: { type: String, required: true },
          ownerUserId: { type: String, required: true },
          workflowId: { type: String, required: true },
          versionId: String,
          version: Number,
        },
        { _id: false },
      ),
      default: undefined,
    },
    instructions: { type: String, default: '' },
    modelRequirement: {
      provider: {
        type: String,
        trim: true,
        required: function (this: IAgentCatalog) {
          return this.orchestrationMode !== 'workflow';
        },
      },
      model: {
        type: String,
        trim: true,
        required: function (this: IAgentCatalog) {
          return this.orchestrationMode !== 'workflow';
        },
      },
    },
    modelServiceId: { type: Schema.Types.ObjectId, ref: 'ModelService' },
    modelCredentialOwnerUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    modelCredentialOwnerTenantId: { type: String },
    webSearch: { type: Boolean, required: true, default: false },
    mcpDependencies: { type: [agentCatalogMcpDependencySchema], default: [] },
    platformKnowledgeCatalogIds: {
      type: [Schema.Types.ObjectId],
      ref: 'KnowledgeCatalog',
      default: [],
    },
    /** Platform Business Skill references; catalog validation rejects tenant skills. */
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
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

agentCatalogSchema.index({ key: 1 }, { unique: true });
agentCatalogSchema.index({ status: 1, updatedAt: -1 });

export default agentCatalogSchema;
