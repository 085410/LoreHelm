import type { MCPDirectoryCategory } from '@lorehelm/data-provider';
import type { Document, Types } from 'mongoose';

export type UserMCPPreference = {
  tenantId: string;
  userId: Types.ObjectId;
  serverId: Types.ObjectId;
  category?: MCPDirectoryCategory;
  serverEnabled: boolean;
  disabledTools: string[];
  createdAt: Date;
  updatedAt: Date;
};

export type IUserMCPPreference = UserMCPPreference & Document<Types.ObjectId>;
