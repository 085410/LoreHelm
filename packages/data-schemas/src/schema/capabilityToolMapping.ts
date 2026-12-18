import { Schema } from 'mongoose';
import type { ICapabilityToolMapping } from '~/types';

const capabilityToolMappingSchema: Schema<ICapabilityToolMapping> =
  new Schema<ICapabilityToolMapping>(
    {
      capabilityKey: { type: String, required: true, trim: true, lowercase: true, immutable: true },
      ownershipScope: {
        type: String,
        enum: ['PLATFORM', 'TENANT'],
        required: true,
        immutable: true,
      },
      tenantId: { type: String, immutable: true },
      providerKind: {
        type: String,
        enum: ['PLATFORM_CATALOG', 'MCP_SERVER'],
        required: true,
        immutable: true,
      },
      providerId: { type: Schema.Types.ObjectId, required: true, immutable: true },
      toolName: { type: String, required: true, trim: true, maxlength: 256, immutable: true },
      qualifiers: { type: Schema.Types.Mixed, default: {} },
      qualifierSource: { type: String, maxlength: 2000 },
      status: {
        type: String,
        enum: ['ACTIVE', 'STALE', 'DISABLED'],
        default: 'ACTIVE',
        required: true,
      },
      contractSnapshot: {
        providerName: { type: String, required: true, maxlength: 256 },
        providerDescription: { type: String, maxlength: 2000 },
        coverageDescription: { type: String, maxlength: 2000 },
        toolName: { type: String, required: true, maxlength: 256 },
        description: { type: String, maxlength: 8000 },
        inputSchema: { type: Schema.Types.Mixed, required: true },
        outputSchema: { type: Schema.Types.Mixed },
        capturedAt: { type: Date, required: true },
      },
      contractFingerprint: { type: String, required: true, minlength: 64, maxlength: 64 },
      createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
      updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      version: { type: Number, default: 1, min: 1, required: true },
    },
    { timestamps: true, strict: 'throw', minimize: false },
  );

capabilityToolMappingSchema.index(
  {
    ownershipScope: 1,
    tenantId: 1,
    providerKind: 1,
    providerId: 1,
    toolName: 1,
    capabilityKey: 1,
  },
  { unique: true },
);
capabilityToolMappingSchema.index({ capabilityKey: 1, status: 1 });
capabilityToolMappingSchema.index({ providerKind: 1, providerId: 1, toolName: 1, status: 1 });

export default capabilityToolMappingSchema;
