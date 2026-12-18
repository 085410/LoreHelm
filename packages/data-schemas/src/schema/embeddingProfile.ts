import { Schema } from 'mongoose';
import type { IEmbeddingProfileDocument } from '~/types/embeddingProfile';
import {
  EmbeddingProfileProviders,
  EmbeddingProfileRuntimeHealthStatuses,
  EmbeddingProfileScopes,
  EmbeddingProfileStatuses,
} from '~/types/embeddingProfile';
import { normalizeEmbeddingProfileBaseUrl } from '~/embeddingProfiles';

const embeddingProfileSchema: Schema<IEmbeddingProfileDocument> = new Schema(
  {
    tenantId: {
      type: String,
      required: true,
      immutable: true,
    },
    ownerUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    scope: {
      type: String,
      enum: EmbeddingProfileScopes,
      required: true,
      default: 'PERSONAL',
      immutable: true,
    },
    provider: {
      type: String,
      enum: EmbeddingProfileProviders,
      required: true,
    },
    baseUrl: {
      type: String,
      required: true,
      set: normalizeEmbeddingProfileBaseUrl,
    },
    model: {
      type: String,
      required: true,
      trim: true,
      maxlength: 255,
    },
    dimensions: {
      type: Number,
      default: null,
      min: 1,
      max: 65536,
      validate: {
        validator: (value: number | null | undefined) => value == null || Number.isInteger(value),
        message: 'dimensions must be an integer',
      },
    },
    credentialEncrypted: {
      type: String,
      select: false,
    },
    configVersion: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'configVersion must be an integer',
      },
    },
    embeddingFingerprint: {
      type: String,
      required: true,
      match: /^[a-f0-9]{64}$/,
    },
    status: {
      type: String,
      enum: EmbeddingProfileStatuses,
      required: true,
      default: 'UNVERIFIED',
    },
    lastTestedAt: {
      type: Date,
      default: null,
    },
    runtimeHealth: {
      type: String,
      enum: EmbeddingProfileRuntimeHealthStatuses,
      required: true,
      default: 'UNKNOWN',
    },
    lastRuntimeErrorCode: { type: String, default: null, maxlength: 120 },
    lastRuntimeFailedAt: { type: Date, default: null },
    lastRuntimeSucceededAt: { type: Date, default: null },
  },
  { timestamps: true },
);

embeddingProfileSchema.index({ tenantId: 1, ownerUserId: 1, updatedAt: -1 });
embeddingProfileSchema.index({ tenantId: 1, scope: 1, updatedAt: -1 });

export default embeddingProfileSchema;
