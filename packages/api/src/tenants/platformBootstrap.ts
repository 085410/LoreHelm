import { randomUUID } from 'node:crypto';
import { PrincipalType } from '@lorehelm/data-provider';
import { PlatformOnlyCapabilities } from '@lorehelm/data-schemas';
import type {
  IPlatformBootstrapState,
  ITenant,
  IUser,
  SystemCapability,
} from '@lorehelm/data-schemas';
import { TenantRepository } from './repository';
import {
  TenantProvisioningConflictError,
  TenantProvisioningService,
  type InitialTenantAdmin,
} from './provisioning';

const BOOTSTRAP_LOCK_MS = 5 * 60 * 1000;

export interface PlatformBootstrapInput {
  slug: string;
  name: string;
  admin: InitialTenantAdmin;
}

export interface PlatformBootstrapStateStore {
  findPlatformBootstrapState: () => Promise<IPlatformBootstrapState | null>;
  acquirePlatformBootstrapLock: (
    lockToken: string,
    lockExpiresAt: Date,
  ) => Promise<IPlatformBootstrapState | null>;
  recordPlatformBootstrapTarget: (params: {
    lockToken: string;
    tenantId: string;
    initialAdminEmail: string;
  }) => Promise<IPlatformBootstrapState | null>;
  completePlatformBootstrap: (lockToken: string) => Promise<IPlatformBootstrapState | null>;
  releasePlatformBootstrapLock: (lockToken: string) => Promise<void>;
}

export interface PlatformBootstrapDeps {
  repository: TenantRepository;
  provisioning: TenantProvisioningService;
  stateStore: PlatformBootstrapStateStore;
  grantCapability: (params: {
    principalType: PrincipalType;
    principalId: string | IUser['_id'];
    capability: SystemCapability;
    tenantId?: string;
    grantedBy?: string | IUser['_id'];
  }) => Promise<{ grant: unknown; created: boolean }>;
}

function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export class PlatformBootstrapConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlatformBootstrapConflictError';
  }
}

/**
 * Explicit first-deployment bootstrap only. The lock is a global operational
 * state record, not a special Tenant. The first Tenant remains an ordinary
 * real Tenant and its initial ADMIN is a normal tenant-bound User.
 */
export class PlatformBootstrapService {
  constructor(private readonly deps: PlatformBootstrapDeps) {}

  async bootstrap(input: PlatformBootstrapInput): Promise<{
    tenant: ITenant;
    initialAdmin: IUser;
  }> {
    const existingState = await this.deps.stateStore.findPlatformBootstrapState();
    if (existingState?.status === 'COMPLETE') {
      throw new PlatformBootstrapConflictError('LoreHelm platform bootstrap has already completed');
    }

    const lockToken = randomUUID();
    const state = await this.deps.stateStore.acquirePlatformBootstrapLock(
      lockToken,
      new Date(Date.now() + BOOTSTRAP_LOCK_MS),
    );
    if (!state) {
      throw new PlatformBootstrapConflictError(
        'LoreHelm platform bootstrap is already running or has completed',
      );
    }

    let complete = false;
    try {
      const slug = normalizeSlug(input.slug);
      const email = normalizeEmail(input.admin.email);
      if (state.tenantId) {
        if (state.initialAdminEmail !== email) {
          throw new PlatformBootstrapConflictError(
            'Bootstrap recovery must use the original initial-admin email',
          );
        }
        const target = await this.deps.repository.findByCanonicalId(state.tenantId);
        if (!target || target.status !== 'PROVISIONING' || target.slug !== slug) {
          throw new PlatformBootstrapConflictError(
            'Bootstrap state does not match a recoverable provisioning tenant',
          );
        }
      } else if (await this.deps.repository.hasAnyTenant()) {
        throw new PlatformBootstrapConflictError(
          'Tenant data already exists; bootstrap will not create a second environment',
        );
      }

      const result = await this.deps.provisioning.provision(
        {
          slug: input.slug,
          name: input.name,
          admin: input.admin,
        },
        {
          beforeActivate: async ({ tenant, initialAdmin }) => {
            if (!state.tenantId) {
              const recorded = await this.deps.stateStore.recordPlatformBootstrapTarget({
                lockToken,
                tenantId: tenant._id,
                initialAdminEmail: normalizeEmail(initialAdmin.email),
              });
              if (!recorded) {
                throw new Error('Bootstrap lock was lost before platform grant creation');
              }
            }
            for (const capability of PlatformOnlyCapabilities) {
              const grant = await this.deps.grantCapability({
                principalType: PrincipalType.USER,
                principalId: initialAdmin._id,
                capability,
                grantedBy: initialAdmin._id,
              });
              if (!grant.grant) {
                throw new Error(`Platform ${capability} grant could not be created`);
              }
            }
          },
        },
      );

      const completedState = await this.deps.stateStore.completePlatformBootstrap(lockToken);
      if (!completedState) {
        throw new Error('Bootstrap lock was lost before completion');
      }
      complete = true;
      return result;
    } catch (error) {
      if (error instanceof TenantProvisioningConflictError) {
        throw new PlatformBootstrapConflictError('LoreHelm platform bootstrap already exists');
      }
      throw error;
    } finally {
      if (!complete) {
        await this.deps.stateStore.releasePlatformBootstrapLock(lockToken);
      }
    }
  }
}
