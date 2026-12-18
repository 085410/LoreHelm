import type { Document } from 'mongoose';

export interface ILoginAttempt extends Document<string> {
  _id: string;
  failures: number;
  blockedUntil?: Date;
  expiresAt: Date;
}
