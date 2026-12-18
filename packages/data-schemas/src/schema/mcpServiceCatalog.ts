import { Schema } from 'mongoose';
import type { IMCPServiceCatalog } from '~/types';
import { MCPProductStatuses } from '~/types/mcpProduct';
import mcpSemanticMetadataSchema from './mcpSemanticMetadata';
import mcpInspectionSchema from './mcpInspection';

const MCP_CATALOG_KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;

const mcpServiceCatalogSchema: Schema<IMCPServiceCatalog> = new Schema<IMCPServiceCatalog>(
  {
    key: {
      type: String,
      required: true,
      immutable: true,
      trim: true,
      lowercase: true,
      match: [MCP_CATALOG_KEY_PATTERN, 'is invalid'],
    },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    nameKey: { type: String, trim: true, select: false },
    description: { type: String, trim: true, maxlength: 2000 },
    icon: { type: String, trim: true, maxlength: 2048 },
    status: {
      type: String,
      enum: MCPProductStatuses,
      required: true,
      default: 'ACTIVE',
    },
    connectionTemplate: { type: Schema.Types.Mixed, required: true },
    toolInventory: {
      type: new Schema(
        {
          connectionFingerprint: { type: String, required: true, trim: true },
          tools: { type: [Schema.Types.Mixed], default: [] },
          refreshedAt: { type: Date, required: true },
        },
        { _id: false, strict: 'throw', minimize: false },
      ),
      default: undefined,
    },
    inspection: { type: mcpInspectionSchema, default: undefined },
    health: {
      type: new Schema(
        {
          status: {
            type: String,
            enum: ['UNKNOWN', 'AVAILABLE', 'UNAVAILABLE'],
            required: true,
          },
          checkedAt: { type: Date, required: true },
          reasonCode: { type: String, trim: true, maxlength: 120 },
        },
        { _id: false, strict: 'throw' },
      ),
      default: undefined,
    },
    semanticMetadata: { type: mcpSemanticMetadataSchema, default: undefined },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, minimize: false },
);

mcpServiceCatalogSchema.index({ key: 1 }, { unique: true });
mcpServiceCatalogSchema.index(
  { nameKey: 1 },
  {
    unique: true,
    name: 'mcp_catalog_name_key_unique',
    partialFilterExpression: { nameKey: { $type: 'string' } },
  },
);
mcpServiceCatalogSchema.index({ status: 1, updatedAt: -1 });

mcpServiceCatalogSchema.index({ status: 1, 'inspection.nextAt': 1, 'inspection.leaseUntil': 1 });

export default mcpServiceCatalogSchema;
