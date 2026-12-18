import { createHash } from 'node:crypto';
import { getTenantId } from '@lorehelm/data-schemas';
import type { TLoginCooldown } from '@lorehelm/data-provider';
import type { ILoginAttempt, IUser } from '@lorehelm/data-schemas';
import type { Response, NextFunction } from 'express';
import type { ServerRequest } from '~/types/http';
import { isAccountAccessCode, rejectAccountAccess } from './account';

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCKOUT_SECONDS = 120;

type LoginRequest = ServerRequest<{ email?: string; password?: string }>;
type LoginResult = { user?: IUser; info?: { message?: string; code?: string } };

export interface LoginAuthenticationDeps {
  getLoginAttempt: (key: string, now: Date) => Promise<ILoginAttempt | null>;
  recordLoginFailure: (input: {
    key: string;
    now: Date;
    maxFailures: number;
    lockoutMs: number;
  }) => Promise<ILoginAttempt>;
  clearLoginFailures: (key: string) => Promise<void>;
  authenticate: (req: LoginRequest, res: Response, next: NextFunction) => Promise<LoginResult>;
  now?: () => Date;
}

export function getLoginAttemptKey(tenantId: string | undefined, account: string): string {
  return createHash('sha256')
    .update(JSON.stringify([tenantId ?? 'legacy', account.trim().toLowerCase()]))
    .digest('hex');
}

function cooldown(res: Response, attempt: ILoginAttempt | null, now: Date): boolean {
  const remaining = Math.ceil(((attempt?.blockedUntil?.getTime() ?? 0) - now.getTime()) / 1000);
  if (remaining <= 0) return false;
  res.setHeader('Retry-After', String(remaining));
  const response: TLoginCooldown = {
    code: 'LOGIN_COOLDOWN',
    message: `Too many failed login attempts. Try again in ${remaining} seconds.`,
    retryAfterSeconds: remaining,
    lockoutSeconds: LOGIN_LOCKOUT_SECONDS,
    maxAttempts: LOGIN_MAX_FAILURES,
  };
  res.status(429).json(response);
  return true;
}

export function createLoginAuthenticationMiddleware(
  deps: LoginAuthenticationDeps,
): (req: LoginRequest, res: Response, next: NextFunction) => Promise<void> {
  const now = deps.now ?? (() => new Date());
  return async (req, res, next): Promise<void> => {
    try {
      const account = typeof req.body?.email === 'string' ? req.body.email : '';
      const key = getLoginAttemptKey(getTenantId(), account);
      if (cooldown(res, await deps.getLoginAttempt(key, now()), now())) return;
      const result = await deps.authenticate(req, res, next);
      if (isAccountAccessCode(result.info?.code)) {
        await deps.clearLoginFailures(key);
        rejectAccountAccess(res, result.info.code);
        return;
      }
      if (!result.user) {
        const time = now();
        const attempt = await deps.recordLoginFailure({
          key,
          now: time,
          maxFailures: LOGIN_MAX_FAILURES,
          lockoutMs: LOGIN_LOCKOUT_SECONDS * 1000,
        });
        if (cooldown(res, attempt, time)) return;
        res.status(404).json({ message: result.info?.message ?? 'Invalid credentials.' });
        return;
      }
      await deps.clearLoginFailures(key);
      if (result.info?.message) {
        res.status(422).json({ message: result.info.message });
        return;
      }
      req.user = result.user;
      next();
    } catch (error) {
      next(error);
    }
  };
}
