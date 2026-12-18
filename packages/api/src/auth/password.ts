import { z } from 'zod';
import { logger } from '@lorehelm/data-schemas';
import type { IUser, UserMethods } from '@lorehelm/data-schemas';
import type { RequestHandler } from 'express';

interface UserWithPassword {
  password?: string;
  [key: string]: unknown;
}

export interface ComparePasswordDeps {
  compare: (candidatePassword: string, hash: string) => Promise<boolean>;
}

/** Compares a candidate password against a user's hashed password. */
export async function comparePassword(
  user: UserWithPassword,
  candidatePassword: string,
  deps: ComparePasswordDeps,
): Promise<boolean> {
  if (!user) {
    throw new Error('No user provided');
  }

  if (!user.password) {
    throw new Error('No password, likely an email first registered via Social/OIDC login');
  }

  return deps.compare(candidatePassword, user.password);
}

type ChangePasswordDeps = ComparePasswordDeps &
  Pick<UserMethods, 'getUserById' | 'replaceLocalPassword'> & {
    hash: (password: string, rounds: number) => Promise<string>;
    deleteAllUserSessions: (userId: string) => Promise<{ deletedCount?: number }>;
  };

export function createChangePasswordHandler(deps: ChangePasswordDeps): RequestHandler {
  const minLength = Number.parseInt(process.env.MIN_PASSWORD_LENGTH ?? '', 10) || 8;
  const schema = z
    .object({
      currentPassword: z.string().min(1).max(128),
      newPassword: z
        .string()
        .min(minLength)
        .max(128)
        .refine((password) => password.trim().length > 0 && Buffer.byteLength(password) <= 72),
    })
    .strict();

  return async (req, res) => {
    const requester = req.user as IUser | undefined;
    const userId = requester?.id;
    if (!userId) {
      res.sendStatus(401);
      return;
    }

    const input = schema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ code: 'PASSWORD_INVALID' });
      return;
    }

    try {
      const user = await deps.getUserById(userId, 'provider tenantId +password');
      if (!user?.password || user.provider !== 'local' || user.tenantId !== requester?.tenantId) {
        res.status(403).json({ code: 'PASSWORD_CHANGE_UNAVAILABLE' });
        return;
      }
      const { currentPassword, newPassword } = input.data;
      if (!(await comparePassword({ password: user.password }, currentPassword, deps))) {
        res.status(400).json({ code: 'PASSWORD_CURRENT_INVALID' });
        return;
      }
      if (await comparePassword({ password: user.password }, newPassword, deps)) {
        res.status(400).json({ code: 'PASSWORD_UNCHANGED' });
        return;
      }

      const nextHash = await deps.hash(newPassword, 10);
      if (!(await deps.replaceLocalPassword(userId, user.password, nextHash))) {
        res.status(409).json({ code: 'PASSWORD_CHANGED_CONCURRENTLY' });
        return;
      }

      await deps.deleteAllUserSessions(userId).catch(() => {
        logger.error('[changePassword] Failed to remove previous refresh sessions', { userId });
      });
      res.status(204).end();
    } catch {
      logger.error('[changePassword] Unable to update password', { userId });
      res.status(500).json({ code: 'PASSWORD_CHANGE_FAILED' });
    }
  };
}
