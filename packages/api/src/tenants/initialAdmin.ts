import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import type { InitialTenantAdmin } from './provisioning';

function credentialKey() {
  const configured = process.env.CREDS_KEY ?? '';
  if (!/^[\da-f]{64}$/i.test(configured)) throw new Error('Tenant credential key is unavailable');
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(configured, 'hex'), '', 'lorehelm:tenant-initial-admin', 32),
  );
}

export function createInitialTenantAdmin(slug: string, name: string): InitialTenantAdmin {
  const account = `${slug}admin${randomUUID().slice(0, 5)}`;
  const minimum = Number.parseInt(process.env.MIN_PASSWORD_LENGTH ?? '', 10) || 8;
  if (minimum > 72) throw new Error('Tenant password length is incompatible with local login');
  const password =
    `Rc-${randomBytes(Math.max(24, Math.ceil(((minimum - 3) * 3) / 4))).toString('base64url')}`.slice(
      0,
      72,
    );
  return {
    name: `${name.slice(0, 77).trimEnd()}管理员`,
    email: account,
    password,
    confirm_password: password,
  };
}

export function sealInitialTenantAdmin(admin: InitialTenantAdmin, slug: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', credentialKey(), iv);
  cipher.setAAD(Buffer.from(slug));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(admin), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function openInitialTenantAdmin(envelope: string, slug: string): InitialTenantAdmin {
  const data = Buffer.from(envelope, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', credentialKey(), data.subarray(0, 12));
  decipher.setAAD(Buffer.from(slug));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'),
  ) as InitialTenantAdmin;
}
