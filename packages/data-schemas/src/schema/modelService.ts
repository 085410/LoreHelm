import { Schema } from 'mongoose';
import { modelServiceSettingsSchema, modelMetadataMapSchema } from '@lorehelm/data-provider';
import { ModelServiceProviderTypes } from '~/types/modelService';
import type { IModelServiceDocument } from '~/types/modelService';

const modelServiceSchema: Schema<IModelServiceDocument> = new Schema(
  {
    tenantId: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    providerId: { type: String, required: true, maxlength: 64 },
    providerType: {
      type: String,
      enum: ModelServiceProviderTypes,
      default: 'builtin',
      required: true,
    },
    displayName: { type: String, required: true, maxlength: 80 },
    enabled: { type: Boolean, default: false, required: true },
    baseURL: { type: String, required: true, maxlength: 2048 },
    iconURL: { type: String, maxlength: 120000 },
    encryptedApiKey: { type: String, select: false },
    apiKeyHash: { type: String, select: false },
    connectionStatus: {
      type: String,
      enum: ['unchecked', 'connected', 'error'],
      default: 'unchecked',
      required: true,
    },
    lastCheckedAt: { type: Date },
    lastError: { type: String, maxlength: 500 },
    discoveredModels: { type: [String], default: [] },
    discoveredModelIcons: { type: Map, of: String, default: {} },
    enabledModels: { type: [String], default: [] },
    manualModels: { type: [String], default: [] },
    modelLabels: { type: Map, of: String, default: {} },
    modelSettings: {
      type: Schema.Types.Mixed,
      validate: (value: object) => modelServiceSettingsSchema.safeParse(value).success,
    },
    modelMetadata: {
      type: Schema.Types.Mixed,
      validate: (value: object) => modelMetadataMapSchema.safeParse(value).success,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

modelServiceSchema.index({ tenantId: 1, userId: 1, providerId: 1 }, { unique: true });

export default modelServiceSchema;
