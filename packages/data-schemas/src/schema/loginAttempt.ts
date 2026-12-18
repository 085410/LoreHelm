import { Schema } from 'mongoose';
import type { ILoginAttempt } from '~/types/loginAttempt';

const loginAttemptSchema: Schema<ILoginAttempt> = new Schema<ILoginAttempt>({
  _id: { type: String, required: true },
  failures: { type: Number, required: true, min: 0 },
  blockedUntil: { type: Date },
  expiresAt: { type: Date, required: true },
});

loginAttemptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default loginAttemptSchema;
