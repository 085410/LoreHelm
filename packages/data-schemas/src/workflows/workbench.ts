import { Schema } from 'mongoose';
import type { Model } from 'mongoose';

export interface AgentWorkbenchRecord {
  tenantId: string;
  assistantId: string;
  ownerUserId: string;
  revision: number;
  configJson: string;
  publicationJson?: string;
  legacyConfigJson?: string;
  legacyPublicationJson?: string;
  migrationReason?: string;
  migratedFrom?: 'autonomous' | 'legacy';
  publicationRefs?: { workflowId: string; versionId: string; ownerUserId: string }[];
  createdAt: Date;
  updatedAt: Date;
}

export function createAgentWorkbenchModel(
  mongoose: typeof import('mongoose'),
): Model<AgentWorkbenchRecord> {
  if (mongoose.models.AgentWorkbench) return mongoose.models.AgentWorkbench;
  const schema = new Schema<AgentWorkbenchRecord>(
    {
      tenantId: { type: String, required: true, immutable: true },
      assistantId: { type: String, required: true, immutable: true },
      ownerUserId: { type: String, required: true, immutable: true },
      revision: { type: Number, required: true },
      configJson: { type: String, required: true },
      publicationJson: String,
      legacyConfigJson: String,
      legacyPublicationJson: String,
      migrationReason: String,
      migratedFrom: { type: String, enum: ['autonomous', 'legacy'] },
      publicationRefs: [{ _id: false, workflowId: String, versionId: String, ownerUserId: String }],
    },
    { timestamps: true, strict: 'throw' },
  );
  schema.index({ tenantId: 1, assistantId: 1 }, { unique: true });
  return mongoose.model('AgentWorkbench', schema);
}
