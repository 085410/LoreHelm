import { Schema } from 'mongoose';
import { MCP_DIRECTORY_CATEGORIES } from '@lorehelm/data-provider';
import type { IUserMCPPreference } from '~/types';

const userMcpPreferenceSchema: Schema<IUserMCPPreference> = new Schema<IUserMCPPreference>(
  {
    tenantId: { type: String, required: true, trim: true, immutable: true },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    serverId: {
      type: Schema.Types.ObjectId,
      ref: 'MCPServer',
      required: true,
      immutable: true,
    },
    category: { type: String, enum: MCP_DIRECTORY_CATEGORIES },
    serverEnabled: { type: Boolean, required: true, default: true },
    disabledTools: {
      type: [String],
      required: true,
      default: [],
      set: (values: unknown[]) => [
        ...new Set(
          values.filter((value): value is string => typeof value === 'string' && value.length > 0),
        ),
      ],
    },
  },
  { timestamps: true },
);

userMcpPreferenceSchema.index({ tenantId: 1, userId: 1, serverId: 1 }, { unique: true });
userMcpPreferenceSchema.index({ serverId: 1 });

export default userMcpPreferenceSchema;
