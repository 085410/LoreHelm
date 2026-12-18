import type { ITenant, UserMethods } from '@lorehelm/data-schemas';
import { TenantRepository } from './repository';
import { TenantResolver, TenantResolutionError } from './resolver';

export type TenantAuthMode = { mode: 'tenant'; tenant: ITenant } | { mode: 'legacy' };

export class TenantAuthBootstrapError extends Error {
  constructor(
    public readonly code:
      | 'TENANT_REQUIRED'
      | 'TENANT_INVALID'
      | 'TENANT_DISABLED'
      | 'TENANT_SELECTOR_CONFLICT',
    message: string,
  ) {
    super(message);
    this.name = 'TenantAuthBootstrapError';
  }
}

export class TenantAuthBootstrap {
  constructor(
    private readonly repository: TenantRepository,
    private readonly resolver: TenantResolver,
  ) {}

  async resolveAuthenticatedTenant(tenantId: unknown): Promise<TenantAuthMode> {
    if (typeof tenantId === 'string' && tenantId.trim()) {
      try {
        const tenant = await this.resolver.resolveActiveByCanonicalId(tenantId);
        return { mode: 'tenant', tenant };
      } catch (error) {
        throw this.toAuthError(error);
      }
    }

    if (await this.repository.hasAnyTenant()) {
      throw new TenantAuthBootstrapError(
        'TENANT_REQUIRED',
        'Tenant-bound authentication is required',
      );
    }
    return { mode: 'legacy' };
  }

  async resolvePreAuthSelectors(input: {
    slug?: unknown;
    canonicalId?: unknown;
  }): Promise<TenantAuthMode> {
    const slug = this.normalizeSelector(input.slug);
    const canonicalId = this.normalizeSelector(input.canonicalId);

    if (!slug && !canonicalId) {
      if (await this.repository.hasAnyTenant()) {
        throw new TenantAuthBootstrapError('TENANT_REQUIRED', 'Tenant selector is required');
      }
      return { mode: 'legacy' };
    }

    try {
      const [bySlug, byId] = await Promise.all([
        slug ? this.resolver.resolveActiveBySlug(slug) : Promise.resolve(null),
        canonicalId ? this.resolver.resolveActiveByCanonicalId(canonicalId) : Promise.resolve(null),
      ]);
      if (bySlug && byId && bySlug._id !== byId._id) {
        throw new TenantAuthBootstrapError(
          'TENANT_SELECTOR_CONFLICT',
          'Tenant selectors do not match',
        );
      }
      const tenant = bySlug ?? byId;
      if (!tenant) {
        throw new TenantAuthBootstrapError('TENANT_INVALID', 'Tenant selector is invalid');
      }
      return { mode: 'tenant', tenant };
    } catch (error) {
      if (error instanceof TenantAuthBootstrapError) {
        throw error;
      }
      throw this.toAuthError(error);
    }
  }

  private normalizeSelector(value: unknown): string | undefined {
    if (value == null) {
      return undefined;
    }
    if (typeof value !== 'string') {
      throw new TenantAuthBootstrapError('TENANT_INVALID', 'Tenant selector is invalid');
    }
    const normalized = value.trim();
    return normalized || undefined;
  }

  private toAuthError(error: unknown): TenantAuthBootstrapError {
    if (error instanceof TenantResolutionError) {
      return new TenantAuthBootstrapError(
        error.code === 'TENANT_INACTIVE' ? 'TENANT_DISABLED' : 'TENANT_INVALID',
        'Tenant is unavailable',
      );
    }
    return new TenantAuthBootstrapError('TENANT_INVALID', 'Tenant is unavailable');
  }
}

export function createActiveTenantUserLookup(
  bootstrap: Pick<TenantAuthBootstrap, 'resolveAuthenticatedTenant'>,
  findUser: UserMethods['findUser'],
): UserMethods['findUser'] {
  return async (...args) => {
    const user = await findUser(...args);
    if (!user) return null;
    try {
      await bootstrap.resolveAuthenticatedTenant(user.tenantId);
      return user;
    } catch (error) {
      if (error instanceof TenantAuthBootstrapError) return null;
      throw error;
    }
  };
}
