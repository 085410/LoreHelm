import type { Model } from 'mongoose';
import type { IPlatformBootstrapState } from '~/types';
import { PLATFORM_BOOTSTRAP_STATE_ID } from '~/types/platformBootstrap';

export function createPlatformBootstrapMethods(mongoose: typeof import('mongoose')): {
  findPlatformBootstrapState: () => Promise<IPlatformBootstrapState | null>;
  acquirePlatformBootstrapLock: (
    lockToken: string,
    lockExpiresAt: Date,
  ) => Promise<IPlatformBootstrapState | null>;
  recordPlatformBootstrapTarget: (params: {
    lockToken: string;
    tenantId: string;
    initialAdminEmail: string;
  }) => Promise<IPlatformBootstrapState | null>;
  completePlatformBootstrap: (lockToken: string) => Promise<IPlatformBootstrapState | null>;
  releasePlatformBootstrapLock: (lockToken: string) => Promise<void>;
} {
  const PlatformBootstrapState = mongoose.models
    .PlatformBootstrapState as Model<IPlatformBootstrapState>;

  async function findPlatformBootstrapState(): Promise<IPlatformBootstrapState | null> {
    return await PlatformBootstrapState.findById(
      PLATFORM_BOOTSTRAP_STATE_ID,
    ).lean<IPlatformBootstrapState>();
  }

  async function acquirePlatformBootstrapLock(
    lockToken: string,
    lockExpiresAt: Date,
  ): Promise<IPlatformBootstrapState | null> {
    const now = new Date();
    const acquiredExisting = await PlatformBootstrapState.findOneAndUpdate(
      {
        _id: PLATFORM_BOOTSTRAP_STATE_ID,
        status: 'PROVISIONING',
        $or: [
          { lockExpiresAt: { $exists: false } },
          { lockExpiresAt: null },
          { lockExpiresAt: { $lte: now } },
        ],
      },
      { $set: { lockToken, lockExpiresAt } },
      { new: true },
    ).lean<IPlatformBootstrapState>();
    if (acquiredExisting) {
      return acquiredExisting;
    }

    const existing = await findPlatformBootstrapState();
    if (existing) {
      return null;
    }

    try {
      const state = await PlatformBootstrapState.create({
        _id: PLATFORM_BOOTSTRAP_STATE_ID,
        status: 'PROVISIONING',
        lockToken,
        lockExpiresAt,
      });
      return state.toObject() as IPlatformBootstrapState;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        return null;
      }
      throw error;
    }
  }

  async function recordPlatformBootstrapTarget({
    lockToken,
    tenantId,
    initialAdminEmail,
  }: {
    lockToken: string;
    tenantId: string;
    initialAdminEmail: string;
  }): Promise<IPlatformBootstrapState | null> {
    return await PlatformBootstrapState.findOneAndUpdate(
      { _id: PLATFORM_BOOTSTRAP_STATE_ID, status: 'PROVISIONING', lockToken },
      {
        $set: {
          tenantId,
          initialAdminEmail: initialAdminEmail.trim().toLowerCase(),
        },
      },
      { new: true },
    ).lean<IPlatformBootstrapState>();
  }

  async function completePlatformBootstrap(
    lockToken: string,
  ): Promise<IPlatformBootstrapState | null> {
    return await PlatformBootstrapState.findOneAndUpdate(
      { _id: PLATFORM_BOOTSTRAP_STATE_ID, status: 'PROVISIONING', lockToken },
      { $set: { status: 'COMPLETE' }, $unset: { lockToken: 1, lockExpiresAt: 1 } },
      { new: true },
    ).lean<IPlatformBootstrapState>();
  }

  async function releasePlatformBootstrapLock(lockToken: string): Promise<void> {
    await PlatformBootstrapState.updateOne(
      { _id: PLATFORM_BOOTSTRAP_STATE_ID, status: 'PROVISIONING', lockToken },
      { $unset: { lockToken: 1, lockExpiresAt: 1 } },
    );
  }

  return {
    findPlatformBootstrapState,
    acquirePlatformBootstrapLock,
    recordPlatformBootstrapTarget,
    completePlatformBootstrap,
    releasePlatformBootstrapLock,
  };
}

export type PlatformBootstrapMethods = ReturnType<typeof createPlatformBootstrapMethods>;
