import { Schema } from 'mongoose';
import type { ICapabilityCatalog } from '~/types';

const capabilityCatalogSchema: Schema<ICapabilityCatalog> = new Schema<ICapabilityCatalog>(
  {
    key: { type: String, required: true, immutable: true, trim: true, lowercase: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    ownershipScope: { type: String, enum: ['PLATFORM', 'TENANT'], required: true, immutable: true },
    tenantId: { type: String, immutable: true },
    kind: { type: String, enum: ['SEMANTIC', 'TOOL_BUNDLE'], default: 'SEMANTIC', immutable: true },
    qualifierDefinitions: {
      type: [
        new Schema(
          {
            key: { type: String, required: true, match: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/ },
            name: { type: String, required: true, maxlength: 160 },
            description: { type: String, maxlength: 2000 },
            valueType: { type: String, enum: ['SET'], required: true },
            match: { type: String, enum: ['ALL'], required: true },
            values: {
              type: [
                new Schema(
                  {
                    key: { type: String, required: true, maxlength: 128 },
                    name: { type: String, required: true, maxlength: 160 },
                  },
                  { _id: false, strict: 'throw' },
                ),
              ],
              required: true,
            },
          },
          { _id: false, strict: 'throw' },
        ),
      ],
      default: [],
    },
    status: { type: String, enum: ['ACTIVE', 'DISABLED'], default: 'ACTIVE', required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    personal: { type: Boolean, immutable: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    version: { type: Number, default: 1, min: 1, required: true },
    mappingWriteToken: { type: String, select: false },
    mappingWriteExpiresAt: { type: Date, select: false },
    /** Legacy cleanup discriminator only; new records never set it. */
    builtIn: { type: Boolean, required: false, immutable: true, select: false },
  },
  { timestamps: true },
);

capabilityCatalogSchema.index({ key: 1 }, { unique: true });
capabilityCatalogSchema.index({ ownershipScope: 1, tenantId: 1, status: 1, name: 1 });
capabilityCatalogSchema.index(
  { ownershipScope: 1, tenantId: 1, name: 1 },
  { unique: true, collation: { locale: 'zh', strength: 2 } },
);

export default capabilityCatalogSchema;
