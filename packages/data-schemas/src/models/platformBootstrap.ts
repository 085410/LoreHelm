import { Model } from 'mongoose';
import type { IPlatformBootstrapState } from '~/types';
import platformBootstrapSchema from '~/schema/platformBootstrap';

/** Global control-plane operational state; never tenant-isolated. */
export function createPlatformBootstrapModel(
  mongoose: typeof import('mongoose'),
): Model<IPlatformBootstrapState> {
  return (
    mongoose.models.PlatformBootstrapState ||
    mongoose.model<IPlatformBootstrapState>('PlatformBootstrapState', platformBootstrapSchema)
  );
}
