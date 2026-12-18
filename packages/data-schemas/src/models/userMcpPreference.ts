import type { Model } from 'mongoose';
import type { IUserMCPPreference } from '~/types';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import userMcpPreferenceSchema from '~/schema/userMcpPreference';

export function createUserMCPPreferenceModel(
  mongoose: typeof import('mongoose'),
): Model<IUserMCPPreference> {
  applyTenantIsolation(userMcpPreferenceSchema);
  return (
    mongoose.models.UserMCPPreference ||
    mongoose.model<IUserMCPPreference>('UserMCPPreference', userMcpPreferenceSchema)
  );
}
