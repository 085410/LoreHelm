import mongoose from 'mongoose';
import type { IUser } from '@lorehelm/data-schemas';
import type { Response } from 'express';

export type AccountAccessCode = 'ACCOUNT_EXPIRED' | 'ACCOUNT_SUSPENDED' | 'TENANT_UNAVAILABLE';
type AccountState = Pick<IUser, 'accountExpiresAt' | 'suspendedAt'>;
type AccountExpiryReceipt = { userId: string; tenantId: string; expiresAt: Date };

export function accountAccessCode(user?: AccountState | null): AccountAccessCode | undefined {
  if (user?.accountExpiresAt && user.accountExpiresAt.getTime() <= Date.now()) {
    return 'ACCOUNT_EXPIRED';
  }
  if (user?.suspendedAt) return 'ACCOUNT_SUSPENDED';
}

export function accountAccessFailure(code: AccountAccessCode): {
  code: AccountAccessCode;
  message: string;
  status: 401;
} {
  return {
    code,
    message: {
      ACCOUNT_EXPIRED: 'Your account has expired.',
      ACCOUNT_SUSPENDED: 'Your account is suspended.',
      TENANT_UNAVAILABLE: 'The tenant is unavailable.',
    }[code],
    status: 401,
  };
}

export function isAccountAccessCode(code: unknown): code is AccountAccessCode {
  return (
    code === 'ACCOUNT_EXPIRED' || code === 'ACCOUNT_SUSPENDED' || code === 'TENANT_UNAVAILABLE'
  );
}

export function rejectAccountAccess(res: Response, code: AccountAccessCode): Response {
  const { status, ...body } = accountAccessFailure(code);
  res.clearCookie('refreshToken');
  res.clearCookie('token_provider');
  res.clearCookie('openid_user_id');
  res.clearCookie('openid_access_token');
  res.clearCookie('openid_id_token');
  return res.status(status).json(body);
}

export function accountExpiryReceipts(): mongoose.mongo.Collection<AccountExpiryReceipt> {
  return mongoose.connection.collection<AccountExpiryReceipt>('accountexpiryreceipts');
}

export async function wasAccountExpired(userId: string, tenantId?: string): Promise<boolean> {
  if (!tenantId) return false;
  return Boolean(
    await accountExpiryReceipts().findOne({
      userId,
      tenantId,
      expiresAt: { $gt: new Date() },
    }),
  );
}
