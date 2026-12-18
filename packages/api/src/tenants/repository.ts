import type { CreateTenantData, ITenant, TenantStatus } from '@lorehelm/data-schemas';

export interface TenantRepositoryDeps {
  findTenantById: (tenantId: string) => Promise<ITenant | null>;
  findTenantBySlug: (slug: string) => Promise<ITenant | null>;
  createTenant: (data: CreateTenantData) => Promise<ITenant>;
  updateTenantStatus: (tenantId: string, status: TenantStatus) => Promise<ITenant | null>;
  listTenants: (options?: {
    limit?: number;
    offset?: number;
    includeDeleted?: boolean;
  }) => Promise<ITenant[]>;
}

function normalizeIdentifier(value: string): string {
  return value.trim();
}

export class TenantRepository {
  constructor(private readonly deps: TenantRepositoryDeps) {}

  async findByCanonicalId(tenantId: string): Promise<ITenant | null> {
    const normalized = normalizeIdentifier(tenantId);
    if (!normalized) {
      return null;
    }
    return await this.deps.findTenantById(normalized);
  }

  async findActiveByCanonicalId(tenantId: string): Promise<ITenant | null> {
    const tenant = await this.findByCanonicalId(tenantId);
    return tenant?.status === 'ACTIVE' ? tenant : null;
  }

  async findBySlug(slug: string): Promise<ITenant | null> {
    const normalized = normalizeIdentifier(slug).toLowerCase();
    if (!normalized) {
      return null;
    }
    return await this.deps.findTenantBySlug(normalized);
  }

  async findActiveBySlug(slug: string): Promise<ITenant | null> {
    const tenant = await this.findBySlug(slug);
    return tenant?.status === 'ACTIVE' ? tenant : null;
  }

  async createProvisioningTenant(data: Omit<CreateTenantData, 'status'>): Promise<ITenant> {
    return await this.deps.createTenant({ ...data, status: 'PROVISIONING' });
  }

  async activateTenant(tenantId: string): Promise<ITenant | null> {
    return await this.deps.updateTenantStatus(normalizeIdentifier(tenantId), 'ACTIVE');
  }

  async disableTenant(tenantId: string): Promise<ITenant | null> {
    return await this.deps.updateTenantStatus(normalizeIdentifier(tenantId), 'DISABLED');
  }

  async listTenantsForPlatformAdmin(options?: {
    limit?: number;
    offset?: number;
    includeDeleted?: boolean;
  }): Promise<ITenant[]> {
    return await this.deps.listTenants(options);
  }

  async hasAnyTenant(): Promise<boolean> {
    const tenants = await this.deps.listTenants({ limit: 1, offset: 0 });
    return tenants.length > 0;
  }
}
