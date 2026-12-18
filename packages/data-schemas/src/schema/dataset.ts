import { Schema } from 'mongoose';
import type { Model } from 'mongoose';
import type { ResultCell } from '@lorehelm/data-provider';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';

export type Dataset = {
  id: string;
  tenantId: string;
  user: string;
  conversationId: string;
  messageId: string;
  title: string;
  rowCount: number;
  columns: string[];
  rows: ResultCell[][];
  expiredAt?: Date | null;
};
const schema = new Schema<Dataset>(
  {
    id: { type: String, required: true, immutable: true },
    tenantId: { type: String, required: true, immutable: true },
    user: { type: String, required: true, immutable: true },
    conversationId: { type: String, required: true, immutable: true },
    messageId: { type: String, required: true, immutable: true },
    title: { type: String, required: true },
    rowCount: { type: Number, required: true },
    columns: { type: [String], required: true },
    rows: { type: Schema.Types.Mixed, required: true },
    expiredAt: { type: Date, default: null },
  },
  { timestamps: true },
);
schema.index({ tenantId: 1, user: 1, conversationId: 1, messageId: 1, id: 1 }, { unique: true });
schema.index({ expiredAt: 1 }, { expireAfterSeconds: 0 });

export function createDatasetModel(mongoose: typeof import('mongoose')): Model<Dataset> {
  applyTenantIsolation(schema);
  return mongoose.models.Dataset || mongoose.model<Dataset>('Dataset', schema);
}
