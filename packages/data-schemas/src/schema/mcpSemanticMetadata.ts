import { Schema } from 'mongoose';
import type { MCPSemanticMetadata, SemanticScope, ToolCapabilityMapping } from '~/types';
import { capabilityRequirementSchema } from './businessSkill';

const semanticScopeSchema: Schema<SemanticScope> = new Schema(
  {
    type: { type: String, match: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/, required: true },
    values: { type: [String], required: true },
  },
  { _id: false, strict: 'throw' },
);

const toolCapabilityMappingSchema: Schema<ToolCapabilityMapping> = new Schema(
  {
    toolName: { type: String, required: true, trim: true },
    capabilities: { type: [capabilityRequirementSchema], default: [] },
    schemaFingerprint: { type: String, trim: true },
    verifiedAt: Date,
    status: {
      type: String,
      enum: ['ACTIVE', 'STALE', 'DISABLED'],
      default: 'ACTIVE',
      required: true,
    },
  },
  { _id: false, strict: 'throw' },
);

const semanticScopeDescriptorSchema = new Schema(
  {
    type: { type: String, match: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/, required: true },
    value: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, maxlength: 2000, trim: true },
    aliases: { type: [String], default: [] },
    contextDimensionKey: { type: String, trim: true },
    contextValueKey: { type: String, trim: true },
  },
  { _id: false, strict: 'throw' },
);

const mcpSemanticMetadataSchema: Schema<MCPSemanticMetadata> = new Schema(
  {
    // Read compatibility for existing documents. New MCP editors write config.description.
    scopeDescription: { type: String, maxlength: 2000, trim: true },
    scopeMode: { type: String, enum: ['GLOBAL', 'SCOPED'] },
    scopes: { type: [semanticScopeSchema], default: [] },
    scopeDescriptors: { type: [semanticScopeDescriptorSchema], default: [] },
    tools: { type: [toolCapabilityMappingSchema], default: [] },
  },
  { _id: false, strict: 'throw' },
);

export default mcpSemanticMetadataSchema;
