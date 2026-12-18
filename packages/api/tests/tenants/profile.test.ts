import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { createMethods, SystemCapabilities } from '@lorehelm/data-schemas';
import type { TenantAdminHandlersDeps } from '../../src/tenants/handlers';
import { createTenantAdminHandlers } from '../../src/tenants/handlers';
import { generateCapabilityCheck } from '../../src/middleware/capabilities';

const callerId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const otherId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const ownAvatar = `/images/${callerId}/avatar-123.png?manual=false`;
const otherAvatar = `/images/${otherId}/avatar-456.png?manual=false`;

function fixture() {
  const existing = { _id: 'tenant-1', name: 'Old', avatar: otherAvatar, status: 'ACTIVE' };
  const findByCanonicalId = jest.fn(async (id: string) => (id === 'tenant-1' ? existing : null));
  const updateTenantProfile = jest.fn(
    async (_id: string, profile: { name: string; avatar?: string }) => ({
      ...existing,
      ...profile,
    }),
  );
  const handlers = createTenantAdminHandlers({
    repository: { findByCanonicalId },
    updateTenantProfile,
  } as unknown as TenantAdminHandlersDeps);
  const capabilities = generateCapabilityCheck({
    getUserPrincipals: jest.fn(async ({ userId }) => [{ id: String(userId) }] as never),
    hasCapabilityForPrincipals: jest.fn(async () => true),
    hasPlatformCapabilityForPrincipals: jest.fn(async ({ principals }) =>
      principals.some((principal) => (principal as { id?: string }).id === callerId),
    ),
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.header('x-test-user');
    if (id)
      Object.assign(req, { user: { id, role: 'ADMIN', tenantId: 'tenant-1' } });
    next();
  });
  app.patch(
    '/tenants/:tenantId/profile',
    capabilities.requirePlatformCapability(SystemCapabilities.MANAGE_TENANTS),
    handlers.updateTenantProfile,
  );
  return { app, updateTenantProfile, findByCanonicalId };
}

describe('platform tenant profile updates', () => {
  it('allows a platform administrator to change only the name and avatar', async () => {
    const { app, updateTenantProfile } = fixture();
    const response = await request(app)
      .patch('/tenants/tenant-1/profile')
      .set('x-test-user', callerId)
      .send({ name: ' New name ', avatar: ownAvatar });
    expect(response.status).toBe(200);
    expect(updateTenantProfile).toHaveBeenCalledWith('tenant-1', {
      name: 'New name',
      avatar: ownAvatar,
    });
  });

  it('removes the avatar when explicitly cleared and keeps an existing avatar from another owner', async () => {
    const { app, updateTenantProfile } = fixture();
    expect(
      (
        await request(app)
          .patch('/tenants/tenant-1/profile')
          .set('x-test-user', callerId)
          .send({ name: 'Name', avatar: null })
      ).status,
    ).toBe(200);
    expect(updateTenantProfile).toHaveBeenLastCalledWith('tenant-1', {
      name: 'Name',
      avatar: undefined,
    });
    expect(
      (
        await request(app)
          .patch('/tenants/tenant-1/profile')
          .set('x-test-user', callerId)
          .send({ name: 'Name', avatar: otherAvatar })
      ).status,
    ).toBe(200);
  });

  it.each([
    { name: 'Name', avatar: null, status: 'DISABLED' },
    { name: 'Name', avatar: null, slug: 'other' },
    { name: 'Name' },
    { name: '  ', avatar: null },
    { name: 'x'.repeat(121), avatar: null },
    { name: 'Name', avatar: 'http://example.com/a.png' },
    { name: 'Name', avatar: `/images/${otherId}/avatar-789.png` },
  ])('rejects invalid or unauthorized fields and avatar paths: %p', async (payload) => {
    const { app, updateTenantProfile } = fixture();
    const response = await request(app)
      .patch('/tenants/tenant-1/profile')
      .set('x-test-user', callerId)
      .send(payload);
    expect(response.status).toBe(400);
    expect(updateTenantProfile).not.toHaveBeenCalled();
  });

  it('denies tenant administrators without platform capability and unauthenticated callers', async () => {
    const { app, updateTenantProfile } = fixture();
    const payload = { name: 'Name', avatar: null };
    expect(
      (
        await request(app)
          .patch('/tenants/tenant-1/profile')
          .set('x-test-user', otherId)
          .send(payload)
      ).status,
    ).toBe(403);
    expect((await request(app).patch('/tenants/tenant-1/profile').send(payload)).status).toBe(401);
    expect(updateTenantProfile).not.toHaveBeenCalled();
  });

  it('returns 404 without changing anything when the tenant is absent', async () => {
    const { app, updateTenantProfile } = fixture();
    const response = await request(app)
      .patch('/tenants/missing/profile')
      .set('x-test-user', callerId)
      .send({ name: 'Name', avatar: null });
    expect(response.status).toBe(404);
    expect(updateTenantProfile).not.toHaveBeenCalled();
  });
});

test('storage updates only the profile of a nondeleted tenant', async () => {
  const lean = jest.fn(async () => ({ _id: 'tenant-1', name: 'New' }));
  const select = jest.fn(() => ({ lean }));
  const findOneAndUpdate = jest.fn(() => ({ select }));
  const testMongoose = new mongoose.Mongoose();
  testMongoose.models.Tenant = { findOneAndUpdate } as never;
  const methods = createMethods(testMongoose as typeof mongoose);

  await methods.updateTenantProfile('tenant-1', { name: 'New', avatar: ownAvatar });
  expect(findOneAndUpdate).toHaveBeenLastCalledWith(
    { _id: 'tenant-1', deletedAt: null },
    { $set: { name: 'New', avatar: ownAvatar } },
    { new: true, runValidators: true },
  );
  await methods.updateTenantProfile('tenant-1', { name: 'New' });
  expect(findOneAndUpdate).toHaveBeenLastCalledWith(
    { _id: 'tenant-1', deletedAt: null },
    { $set: { name: 'New' }, $unset: { avatar: 1 } },
    { new: true, runValidators: true },
  );
});
