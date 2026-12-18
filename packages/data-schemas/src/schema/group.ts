import { Schema } from 'mongoose';
import type { IGroup } from '~/types';
import { ROLE_LABEL_UNIQUE_INDEX } from '~/methods/roleLabels';

const groupSchema: Schema<IGroup> = new Schema<IGroup>(
  {
    name: {
      type: String,
      required: true,
      index: true,
    },
    description: {
      type: String,
      required: false,
    },
    email: {
      type: String,
      required: false,
      index: true,
    },
    avatar: {
      type: String,
      required: false,
    },
    memberIds: [
      {
        type: String,
        required: false,
      },
    ],
    source: {
      type: String,
      enum: ['local', 'entra'],
      default: 'local',
    },
    tenantRoleLabel: {
      type: String,
      enum: ['default', 'custom'],
      immutable: true,
    },
    roleLabelKey: String,
    roleLabelParentId: { type: Schema.Types.ObjectId, immutable: true },
    roleLabelChildRevision: Number,
    /** External ID (e.g., Entra ID) */
    idOnTheSource: {
      type: String,
      sparse: true,
      index: true,
      required: function (this: IGroup) {
        return this.source !== 'local';
      },
    },
    tenantId: {
      type: String,
      index: true,
    },
  },
  { timestamps: true },
);

groupSchema.index(
  { idOnTheSource: 1, source: 1, tenantId: 1 },
  {
    unique: true,
    partialFilterExpression: { idOnTheSource: { $exists: true } },
  },
);
groupSchema.index({ memberIds: 1 });
groupSchema.index(ROLE_LABEL_UNIQUE_INDEX.key, ROLE_LABEL_UNIQUE_INDEX.options);

export default groupSchema;
