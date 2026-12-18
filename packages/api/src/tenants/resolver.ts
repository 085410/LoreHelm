import type { ITenant } from '@lorehelm/data-schemas';
import { TenantRepository } from './repository';

export class TenantResolutionError extends Error {
  constructor(
    public readonly code: 'TENANT_NOT_FOUND' | 'TENANT_INACTIVE',
    message: string,
  ) {
    super(message);
    this.name = 'TenantResolutionError';
  }
}

export class TenantResolver {
  constructor(private readonly repository: TenantRepository) {}

  async resolveActiveBySlug(slug: string): Promise<ITenant> {
    const tenant = await this.repository.findBySlug(slug);
    return this.resolveActiveTenant(tenant);
  }

  async resolveActiveByCanonicalId(tenantId: string): Promise<ITenant> {
    const tenant = await this.repository.findByCanonicalId(tenantId);
    return this.resolveActiveTenant(tenant);
  }

  private resolveActiveTenant(tenant: ITenant | null): ITenant {
    if (!tenant) {
      throw new TenantResolutionError('TENANT_NOT_FOUND', 'Tenant does not exist');
    }
    if (tenant.status !== 'ACTIVE') {
      throw new TenantResolutionError('TENANT_INACTIVE', 'Tenant is not active');
    }
    return tenant;
  }
}
