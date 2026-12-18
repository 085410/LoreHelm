import type { Model } from 'mongoose';
import type { ILoginAttempt } from '~/types/loginAttempt';
import loginAttemptSchema from '~/schema/loginAttempt';

/** Authentication counters use a hashed, canonical tenant/account key before authentication. */
export function createLoginAttemptModel(mongoose: typeof import('mongoose')): Model<ILoginAttempt> {
  return (
    mongoose.models.LoginAttempt ||
    mongoose.model<ILoginAttempt>('LoginAttempt', loginAttemptSchema)
  );
}
