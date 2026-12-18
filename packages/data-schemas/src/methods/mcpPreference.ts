import type { MCPDirectoryCategory } from '@lorehelm/data-provider';
import type { Model, Types } from 'mongoose';
import type { IUserMCPPreference } from '~/types';

export type UserMCPPreferenceIdentity = {
  tenantId: string;
  userId: string | Types.ObjectId;
  serverId: string | Types.ObjectId;
};

export interface UserMCPPreferenceMethods {
  findUserMCPPreference: (
    identity: UserMCPPreferenceIdentity,
  ) => Promise<IUserMCPPreference | null>;
  setUserMCPPreference: (
    identity: UserMCPPreferenceIdentity & {
      serverEnabled: boolean;
      disabledTools: string[];
    },
  ) => Promise<IUserMCPPreference>;
  setUserMCPDirectoryCategory: (
    identity: UserMCPPreferenceIdentity & { category: MCPDirectoryCategory },
  ) => Promise<IUserMCPPreference>;
  deleteDefaultUserMCPPreference: (identity: UserMCPPreferenceIdentity) => Promise<boolean>;
  deleteUserMCPPreferencesByServerId: (serverId: string | Types.ObjectId) => Promise<number>;
}

export function createUserMCPPreferenceMethods(
  mongoose: typeof import('mongoose'),
): UserMCPPreferenceMethods {
  const preferences = () => mongoose.models.UserMCPPreference as Model<IUserMCPPreference>;

  async function findUserMCPPreference(
    identity: UserMCPPreferenceIdentity,
  ): Promise<IUserMCPPreference | null> {
    return await preferences().findOne(identity).lean<IUserMCPPreference>();
  }

  async function setUserMCPPreference(
    data: UserMCPPreferenceIdentity & {
      serverEnabled: boolean;
      disabledTools: string[];
    },
  ): Promise<IUserMCPPreference> {
    const disabledTools = [...new Set(data.disabledTools.filter((name) => name.length > 0))];
    const result = await preferences().findOneAndUpdate(
      {
        tenantId: data.tenantId,
        userId: data.userId,
        serverId: data.serverId,
      },
      {
        $setOnInsert: {
          tenantId: data.tenantId,
          userId: data.userId,
          serverId: data.serverId,
        },
        $set: {
          serverEnabled: data.serverEnabled,
          disabledTools,
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return result.toObject() as IUserMCPPreference;
  }

  async function setUserMCPDirectoryCategory(
    data: UserMCPPreferenceIdentity & { category: MCPDirectoryCategory },
  ): Promise<IUserMCPPreference> {
    const { category, ...identity } = data;
    const result = await preferences().findOneAndUpdate(
      identity,
      { $set: { category }, $setOnInsert: identity },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return result.toObject() as IUserMCPPreference;
  }

  async function deleteDefaultUserMCPPreference(
    identity: UserMCPPreferenceIdentity,
  ): Promise<boolean> {
    const result = await preferences().deleteOne({
      ...identity,
      serverEnabled: true,
      disabledTools: { $size: 0 },
      $or: [{ category: { $exists: false } }, { category: 'OTHER' }],
    });
    return result.deletedCount === 1;
  }

  async function deleteUserMCPPreferencesByServerId(
    serverId: string | Types.ObjectId,
  ): Promise<number> {
    const result = await preferences().deleteMany({ serverId });
    return result.deletedCount;
  }

  return {
    findUserMCPPreference,
    setUserMCPPreference,
    setUserMCPDirectoryCategory,
    deleteDefaultUserMCPPreference,
    deleteUserMCPPreferencesByServerId,
  };
}
