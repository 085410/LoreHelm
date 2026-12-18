import type { Model, PipelineStage } from 'mongoose';
import type { ILoginAttempt } from '~/types/loginAttempt';

const FAILURE_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface LoginFailureInput {
  key: string;
  now: Date;
  maxFailures: number;
  lockoutMs: number;
}

export interface LoginAttemptMethods {
  getLoginAttempt: (key: string, now: Date) => Promise<ILoginAttempt | null>;
  recordLoginFailure: (input: LoginFailureInput) => Promise<ILoginAttempt>;
  clearLoginFailures: (key: string) => Promise<void>;
}

export function createLoginAttemptMethods(
  mongoose: typeof import('mongoose'),
): LoginAttemptMethods {
  const LoginAttempt = mongoose.models.LoginAttempt as Model<ILoginAttempt>;
  let indexes: Promise<void> | undefined;
  const ensureIndexes = () =>
    (indexes ??= LoginAttempt.createIndexes().catch((error: Error) => {
      indexes = undefined;
      throw error;
    }));

  async function getLoginAttempt(key: string, now: Date): Promise<ILoginAttempt | null> {
    await ensureIndexes();
    return LoginAttempt.findOne({ _id: key, expiresAt: { $gt: now } }).lean<ILoginAttempt>();
  }

  async function recordLoginFailure({
    key,
    now,
    maxFailures,
    lockoutMs,
  }: LoginFailureInput): Promise<ILoginAttempt> {
    await ensureIndexes();
    const activeBlock = { $gt: [{ $ifNull: ['$blockedUntil', new Date(0)] }, now] };
    const expired = { $lte: [{ $ifNull: ['$expiresAt', new Date(0)] }, now] };
    const pipeline: PipelineStage[] = [
      {
        $set: {
          failures: {
            $cond: [
              activeBlock,
              '$failures',
              { $cond: [expired, 1, { $add: [{ $ifNull: ['$failures', 0] }, 1] }] },
            ],
          },
        },
      },
      {
        $set: {
          blockedUntil: {
            $cond: [
              activeBlock,
              '$blockedUntil',
              {
                $cond: [
                  { $gte: ['$failures', maxFailures] },
                  new Date(now.getTime() + lockoutMs),
                  '$$REMOVE',
                ],
              },
            ],
          },
        },
      },
      {
        $set: {
          expiresAt: { $ifNull: ['$blockedUntil', new Date(now.getTime() + FAILURE_RETENTION_MS)] },
        },
      },
    ];
    try {
      const attempt = await LoginAttempt.findOneAndUpdate({ _id: key }, pipeline, {
        upsert: true,
        new: true,
      }).lean<ILoginAttempt>();
      if (!attempt) throw new Error('Login failure counter could not be updated');
      return attempt;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const attempt = await LoginAttempt.findOneAndUpdate({ _id: key }, pipeline, {
        new: true,
      }).lean<ILoginAttempt>();
      if (!attempt) throw new Error('Login failure counter could not be updated');
      return attempt;
    }
  }

  async function clearLoginFailures(key: string): Promise<void> {
    await LoginAttempt.deleteOne({ _id: key });
  }

  return { getLoginAttempt, recordLoginFailure, clearLoginFailures };
}
