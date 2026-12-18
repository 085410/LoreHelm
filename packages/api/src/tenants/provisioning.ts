import { randomUUID } from 'node:crypto';
import { SystemRoles } from '@lorehelm/data-provider';
import { logger, tenantStorage } from '@lorehelm/data-schemas';
import type { IUser, ITenant } from '@lorehelm/data-schemas';
import type { Types } from 'mongoose';
import { TenantRepository } from './repository';
import {
  createInitialTenantAdmin,
  openInitialTenantAdmin,
  sealInitialTenantAdmin,
} from './initialAdmin';

const TENANT_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface InitialTenantAdmin {
  name: string;
  username?: string | null;
  email: string;
  password: string;
  confirm_password: string;
}

export interface ProvisionTenantInput {
  slug: string;
  avatar?: string;
  name: string;
  admin?: InitialTenantAdmin;
  createdBy?: string | Types.ObjectId;
}

export interface ProvisionTenantOptions {
  /**
   * Runs after the tenant-local ADMIN exists but before the Tenant becomes
   * ACTIVE. Bootstrap uses this to atomically gate activation on its platform
   * grant without duplicating provisioning logic.
   */
  beforeActivate?: (context: { tenant: ITenant; initialAdmin: IUser }) => Promise<void>;
}

export interface TenantProvisioningDeps {
  repository: TenantRepository;
  initializeRoles: () => Promise<void>;
  findUser: (criteria: { email: string }) => Promise<IUser | null>;
  findInitialAdminEnvelope?: (tenantId: string) => Promise<string | undefined>;
  registerUser: (
    user: InitialTenantAdmin,
    additionalData: { role: string },
    options: { allowProvisioningTenantAdmin: true; requireNewUser?: true },
  ) => Promise<{ status: number; message: string }>;
}

export class TenantProvisioningConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantProvisioningConflictError';
  }
}

export class TenantProvisioningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantProvisioningError';
  }
}

function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

function normalizeName(name: string): string {
  return name.trim();
}

export function isTenantAvatarUrl(value: string): boolean {
  if (/^\/images\/[A-Za-z0-9_/-]+\.(png|jpe?g|webp|gif)(\?manual=(true|false))?$/i.test(value))
    return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export class TenantProvisioningService {
  constructor(private readonly deps: TenantProvisioningDeps) {}

  async provision(
    input: ProvisionTenantInput,
    options: ProvisionTenantOptions = {},
  ): Promise<{ tenant: ITenant; initialAdmin: IUser }> {
    const slug = normalizeSlug(input.slug);
    const name = normalizeName(input.name);
    const avatar = input.avatar?.trim() || undefined;
    if (avatar && (avatar.length > 2048 || !isTenantAvatarUrl(avatar))) {
      throw new TenantProvisioningError('Invalid tenant avatar URL');
    }
    if (!slug || !name || !TENANT_SLUG_PATTERN.test(slug) || name.length > 120) {
      throw new TenantProvisioningError('Tenant slug or name is invalid');
    }

    const existing = await this.deps.repository.findBySlug(slug);
    if (existing?.deletedAt) {
      throw new TenantProvisioningConflictError(
        '永久清理完成后可重新使用该租户 ID。请在租户列表查看清理状态。',
      );
    }
    if (existing && existing.status !== 'PROVISIONING') {
      throw new TenantProvisioningConflictError('Tenant slug already exists');
    }

    let admin = input.admin;
    let envelope: string | undefined;
    if (!admin) {
      if (slug === 'lorehelm') throw new TenantProvisioningError('Reserved tenant slug');
      if (existing) {
        envelope = await this.deps.findInitialAdminEnvelope?.(existing._id);
        if (!envelope)
          throw new TenantProvisioningConflictError('Tenant provisioning requires recovery');
        admin = openInitialTenantAdmin(envelope, slug);
      } else {
        admin = createInitialTenantAdmin(slug, name);
        envelope = sealInitialTenantAdmin(admin, slug);
      }
    }
    const credentials = admin;
    let tenant = existing;
    if (!tenant) {
      try {
        tenant = await this.deps.repository.createProvisioningTenant({
          _id: `tnt_${randomUUID()}`,
          slug,
          name,
          ...(envelope && { initialAdminEnvelope: envelope }),
          ...(avatar ? { avatar } : {}),
          ...(input.createdBy != null && { createdBy: input.createdBy }),
        });
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          throw new TenantProvisioningConflictError('Tenant slug already exists');
        }
        throw error;
      }
    }

    try {
      const initialAdmin = await tenantStorage.run({ tenantId: tenant._id }, async () => {
        await this.deps.initializeRoles();
        const existingAdmin = await this.deps.findUser({ email: credentials.email });
        if (existingAdmin) {
          if (existingAdmin.role !== SystemRoles.ADMIN || existingAdmin.tenantId !== tenant._id) {
            throw new TenantProvisioningConflictError('Initial admin email is already in use');
          }
          return existingAdmin;
        }

        const registration = await this.deps.registerUser(
          credentials,
          { role: SystemRoles.ADMIN },
          { allowProvisioningTenantAdmin: true, ...(envelope && { requireNewUser: true }) },
        );
        if (registration.status === 409 && envelope) {
          const winner = await this.deps.findUser({ email: credentials.email });
          if (winner?.role === SystemRoles.ADMIN && winner.tenantId === tenant._id) return winner;
          throw new TenantProvisioningConflictError('Tenant administrator creation is in progress');
        }
        if (registration.status !== 200) {
          logger.warn('[tenantProvisioning] Initial admin registration rejected', {
            tenantId: tenant._id,
            registrationStatus: registration.status,
            registrationMessage: registration.message,
          });
          throw new TenantProvisioningError(
            `Initial tenant admin could not be created: ${registration.message}`,
          );
        }

        const initialAdmin = await this.deps.findUser({ email: credentials.email });
        if (
          !initialAdmin ||
          initialAdmin.role !== SystemRoles.ADMIN ||
          initialAdmin.tenantId !== tenant._id
        ) {
          throw new TenantProvisioningError('Initial tenant admin could not be verified');
        }
        return initialAdmin;
      });

      await options.beforeActivate?.({ tenant, initialAdmin });

      const activeTenant = await this.deps.repository.activateTenant(tenant._id);
      if (!activeTenant) {
        throw new TenantProvisioningError('Tenant could not be activated');
      }
      logger.info('[tenantProvisioning] Tenant activated', {
        tenantId: activeTenant._id,
        ...(input.createdBy != null && { createdBy: input.createdBy.toString() }),
      });
      return { tenant: activeTenant, initialAdmin };
    } catch (error) {
      logger.error('[tenantProvisioning] Tenant remains in provisioning state', {
        tenantId: tenant._id,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
