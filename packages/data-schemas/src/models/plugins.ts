import { Schema } from 'mongoose';
import type { PluginFile, PluginRequirements } from '@lorehelm/data-provider';

export interface PluginPackageRecord {
  source: 'skillhub';
  externalId: string;
  version: string;
  digest: string;
  storageKey: string;
  name: string;
  description: string;
  publisher: string;
  distributionSource: string;
  files: PluginFile[];
  requirements: PluginRequirements;
  verification: 'FILES_VERIFIED';
  signatureStatus: 'NOT_VERIFIED';
  createdAt: Date;
  updatedAt: Date;
}
export interface PluginInstallationRecord {
  tenantId: string;
  userId: string;
  source: 'skillhub';
  externalId: string;
  packageId: string;
  version: string;
  enabled: boolean;
  revision: number;
  installationStatus: 'INSTALLED';
  runtimeStatus: 'INSTRUCTIONS_READY' | 'BLOCKED';
  createdAt: Date;
  updatedAt: Date;
}
const fileSchema = new Schema(
  {
    path: { type: String, required: true },
    size: { type: Number, required: true },
    sha256: { type: String, required: true },
  },
  { _id: false },
);
const requirementsSchema = new Schema(
  {
    mode: { type: String, enum: ['INSTRUCTIONS', 'EXECUTION'], required: true },
    dependencies: [String],
    reasons: [String],
    compatible: { type: Boolean, required: true },
    license: { type: String, default: null },
    licenseStatus: { type: String, enum: ['DECLARED', 'UNKNOWN'], required: true },
  },
  { _id: false },
);
const packageSchema = new Schema<PluginPackageRecord>(
  {
    source: { type: String, enum: ['skillhub'], required: true },
    externalId: { type: String, required: true },
    version: { type: String, required: true },
    digest: { type: String, required: true },
    storageKey: { type: String, required: true, select: false },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    publisher: { type: String, default: '' },
    distributionSource: { type: String, default: '' },
    files: [fileSchema],
    requirements: { type: requirementsSchema, required: true },
    verification: { type: String, enum: ['FILES_VERIFIED'], required: true },
    signatureStatus: { type: String, enum: ['NOT_VERIFIED'], required: true },
  },
  { timestamps: true },
);
packageSchema.index({ source: 1, externalId: 1, version: 1 }, { unique: true });
const installationSchema = new Schema<PluginInstallationRecord>(
  {
    tenantId: { type: String, required: true },
    userId: { type: String, required: true },
    source: { type: String, enum: ['skillhub'], required: true },
    externalId: { type: String, required: true },
    packageId: { type: String, required: true },
    version: { type: String, required: true },
    enabled: { type: Boolean, default: false },
    revision: { type: Number, default: 1 },
    installationStatus: { type: String, enum: ['INSTALLED'], required: true },
    runtimeStatus: { type: String, enum: ['INSTRUCTIONS_READY', 'BLOCKED'], required: true },
  },
  { timestamps: true },
);
installationSchema.index({ tenantId: 1, userId: 1, source: 1, externalId: 1 }, { unique: true });
export function createPluginPackageModel(
  mongoose: typeof import('mongoose'),
): import('mongoose').Model<PluginPackageRecord> {
  return (
    (mongoose.models.PluginPackage as import('mongoose').Model<PluginPackageRecord>) ||
    mongoose.model('PluginPackage', packageSchema)
  );
}
export function createPluginInstallationModel(
  mongoose: typeof import('mongoose'),
): import('mongoose').Model<PluginInstallationRecord> {
  return (
    (mongoose.models.PluginInstallation as import('mongoose').Model<PluginInstallationRecord>) ||
    mongoose.model('PluginInstallation', installationSchema)
  );
}
