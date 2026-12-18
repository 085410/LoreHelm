import { tenantStorage } from '@lorehelm/data-schemas';
import type { CreateTenantData, ITenant, IUser } from '@lorehelm/data-schemas';
import { TenantRepository } from '../../src/tenants/repository';
import type { InitialTenantAdmin } from '../../src/tenants/provisioning';
import { TenantProvisioningService, isTenantAvatarUrl } from '../../src/tenants/provisioning';

jest.mock('@lorehelm/data-schemas', () => ({
  tenantStorage: new (jest.requireActual('node:async_hooks').AsyncLocalStorage)(),
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

function fixture() {
  let tenant: ITenant | null = null;
  let admin: IUser | null = null;
  const createTenant = jest.fn(async (data: CreateTenantData) => {
    tenant = { ...data, createdAt: new Date(), updatedAt: new Date() } as ITenant;
    return tenant;
  });
  const repository = new TenantRepository({
    findTenantById: jest.fn(async () => tenant),
    findTenantBySlug: jest.fn(async () => tenant),
    createTenant,
    updateTenantStatus: jest.fn(async (_id, status) => {
      tenant = { ...tenant, status } as ITenant;
      return tenant;
    }),
    listTenants: jest.fn(async () => (tenant ? [tenant] : [])),
  });
  const registerUser = jest.fn(
    async (input: InitialTenantAdmin, additionalData: { role: string }) => {
      admin = {
        _id: 'admin-fixture',
        name: input.name,
        email: input.email,
        role: additionalData.role,
        tenantId: tenantStorage.getStore()?.tenantId,
      } as IUser;
      return { status: 200, message: 'ok' };
    },
  );
  const service = new TenantProvisioningService({
    repository,
    initializeRoles: jest.fn(async () => undefined),
    findUser: jest.fn(async () => admin),
    registerUser,
  });
  const input = {
    slug: 'enterprise-fixture',
    name: 'Example Enterprise',
    admin: {
      name: 'Test Admin',
      email: 'fixture@example.test',
      password: 'fixture-only-password',
      confirm_password: 'fixture-only-password',
    },
  };
  return { service, input, createTenant, registerUser };
}

describe('tenant avatar provisioning', () => {
  it('persists the enterprise avatar and creates the administrator inside the new tenant', async () => {
    const { service, input, createTenant, registerUser } = fixture();
    const avatar = '/images/platform-user/avatar-123.png?manual=false';
    const result = await service.provision({ ...input, avatar });
    expect(result.tenant.avatar).toBe(avatar);
    expect(result.tenant.status).toBe('ACTIVE');
    expect(result.initialAdmin.tenantId).toBe(result.tenant._id);
    expect(result.initialAdmin.role).toBe('ADMIN');
    expect(createTenant).toHaveBeenCalledWith(
      expect.objectContaining({ avatar, status: 'PROVISIONING' }),
    );
    expect(registerUser).toHaveBeenCalledWith(
      input.admin,
      { role: 'ADMIN' },
      { allowProvisioningTenantAdmin: true },
    );
    expect(tenantStorage.getStore()).toBeUndefined();
  });

  it('keeps the avatar optional for existing clients and default initials', async () => {
    const { service, input } = fixture();
    const result = await service.provision(input);
    expect(result.tenant.avatar).toBeUndefined();
    expect(result.initialAdmin.avatar).toBeUndefined();
  });

  it.each([
    'javascript:alert(1)',
    'data:image/svg+xml,unsafe',
    '//example.test/image.png',
    '/images/../private/file.png',
  ])('rejects unsafe avatar URL %s before creating any tenant', async (avatar) => {
    const { service, input, createTenant, registerUser } = fixture();
    await expect(service.provision({ ...input, avatar })).rejects.toThrow(
      'Invalid tenant avatar URL',
    );
    expect(createTenant).not.toHaveBeenCalled();
    expect(registerUser).not.toHaveBeenCalled();
  });

  it('accepts HTTPS storage URLs and rejects embedded credentials', () => {
    expect(isTenantAvatarUrl('https://cdn.example.test/avatar.png?signature=fixture')).toBe(true);
    expect(isTenantAvatarUrl('https://user:secret@cdn.example.test/avatar.png')).toBe(false);
  });
});
