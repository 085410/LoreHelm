import { Schema } from 'mongoose';
import type { MCPServerDocument } from '~/types';
import { MCPServerSourceTypes } from '~/types/mcpProduct';
import mcpSemanticMetadataSchema from './mcpSemanticMetadata';
import mcpInspectionSchema from './mcpInspection';

const mcpServerSchema: Schema<MCPServerDocument> = new Schema<MCPServerDocument>(
  {
    configVersion: { type: Number, default: 0, min: 0 },
    serverName: {
      type: String,
      index: true,
      required: true,
    },
    config: {
      type: Schema.Types.Mixed,
      required: true,
      // Config contains: title, description, url, oauth, etc.
    },
    /** Instance-level mappings are authoritative only for TENANT_MANAGED servers. */
    semanticMetadata: { type: mcpSemanticMetadataSchema, default: undefined },
    author: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: function (this: MCPServerDocument) {
        return this.sourceType !== 'PLATFORM_MANAGED';
      },
      index: true,
    },
    tenantId: {
      type: String,
      index: true,
    },
    sourceType: {
      type: String,
      enum: MCPServerSourceTypes,
      default: 'TENANT_MANAGED',
      index: true,
    },
    displayNameKey: { type: String, trim: true, select: false },
    status: {
      type: String,
      enum: ['ACTIVE', 'DISABLED'],
      default: 'ACTIVE',
      index: true,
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
    catalogId: { type: Schema.Types.ObjectId, ref: 'MCPServiceCatalog', index: true },
    entitlementId: { type: Schema.Types.ObjectId, ref: 'TenantMCPEntitlement' },
  },
  {
    timestamps: true,
    minimize: false,
  },
);

mcpServerSchema.index({ serverName: 1, tenantId: 1 }, { unique: true });
mcpServerSchema.index(
  { tenantId: 1, displayNameKey: 1 },
  {
    unique: true,
    name: 'mcp_tenant_name_key_unique',
    partialFilterExpression: { displayNameKey: { $type: 'string' } },
  },
);
mcpServerSchema.index({ updatedAt: -1, _id: 1 });
mcpServerSchema.index({ entitlementId: 1 }, { unique: true, sparse: true });

mcpServerSchema.index({ status: 1, 'inspection.nextAt': 1, 'inspection.leaseUntil': 1 });

export default mcpServerSchema;
