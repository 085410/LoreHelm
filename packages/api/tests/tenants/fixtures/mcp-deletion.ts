import net from 'node:net';
import mongoose from 'mongoose';
import { MongoMemoryServer, MongoMemoryReplSet } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage } from '@lorehelm/data-schemas';
import type { MCPServerDocument } from '@lorehelm/data-schemas';
import type { CapabilityToolReference } from '../../../src/businessSkills/catalog';
import type { BusinessSkillActor } from '../../../src/businessSkills/service';
import { createCapabilityCatalogService } from '../../../src/businessSkills/catalog';
import { planMCPCapabilityOrphans } from '../../../src/businessSkills/orphans';
import { ServerConfigsDB } from '../../../src/mcp/registry/db/ServerConfigsDB';

process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.TENANT_ISOLATION_STRICT = 'true';

export function registerMCPCascadeTests(replicaSet: boolean): void {
  const actor: BusinessSkillActor = {
    userId: String(new mongoose.Types.ObjectId()),
    ownershipScope: 'TENANT',
    tenantId: 'tenant-a',
  };
  const platform: BusinessSkillActor = { userId: actor.userId, ownershipScope: 'PLATFORM' };
  let mongo: MongoMemoryServer | MongoMemoryReplSet;
  let ports: number[];
  let sequence = 0;
  const scoped = <T>(operation: () => Promise<T>): Promise<T> =>
    tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, operation);
  const methods = createMethods(mongoose);
  const repository = new ServerConfigsDB(mongoose);
  const contract = async (reference: CapabilityToolReference, access: BusinessSkillActor) => {
    const provider =
      reference.providerKind === 'MCP_SERVER'
        ? await mongoose.models.MCPServer.findOne({
            _id: reference.providerId,
            tenantId: access.tenantId,
          }).lean<MCPServerDocument>()
        : await mongoose.models.MCPServiceCatalog.findById(reference.providerId).lean<{
            name: string;
          }>();
    if (!provider) throw new Error('Fixture provider is missing');
    return {
      providerName: '气象 MCP',
      toolName: reference.toolName,
      inputSchema: { type: 'object' },
    };
  };
  const service = createCapabilityCatalogService(mongoose, { resolveToolContract: contract });
  const server = async (label: string): Promise<MCPServerDocument> => {
    const serverName = `rate-${label}-${++sequence}`;
    await repository.add(
      serverName,
      {
        type: 'streamable-http',
        url: 'https://fixture.invalid/mcp',
        title: serverName,
      },
      actor.userId,
    );
    const stored = await methods.findMCPServerByServerName(serverName);
    if (!stored) throw new Error('Fixture server was not created');
    return stored;
  };
  const reference = (provider: MCPServerDocument, toolName = 'weather') => ({
    providerKind: 'MCP_SERVER' as const,
    providerId: String(provider._id),
    toolName,
  });
  const capability = async (provider: MCPServerDocument) =>
    service.create(
      {
        kind: 'TOOL_BUNDLE',
        name: `高值业务 ${++sequence}`,
        description: '高值来源能力',
        mappings: [reference(provider)],
      },
      actor,
    );

  beforeAll(async () => {
    const binary = { systemBinary: process.env.MONGOMS_SYSTEM_BINARY };
    mongo = replicaSet
      ? await MongoMemoryReplSet.create({ binary, replSet: { count: 1 } })
      : await MongoMemoryServer.create({ binary });
    ports =
      mongo instanceof MongoMemoryReplSet
        ? mongo.servers.map((instance) => instance.instanceInfo!.port)
        : [mongo.instanceInfo!.port];
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    createModels(mongoose);
    await mongoose.models.User.collection.insertOne({
      _id: new mongoose.Types.ObjectId(actor.userId),
      tenantId: actor.tenantId,
      name: 'Owner',
      email: 'owner@fixture.invalid',
      role: 'USER',
    });
    await mongoose.models.CapabilityToolMapping.init();
  }, 30000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
    for (const port of ports ?? []) {
      const probe = net.createServer();
      await new Promise<void>((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(port, '127.0.0.1', resolve);
      });
      await new Promise<void>((resolve) => probe.close(() => resolve()));
    }
  });

  test('tenant deletion cascades every mapping status while preserving the capability, new bindings and other tenants', async () => {
    await scoped(async () => {
      const old = await server('old');
      const current = await server('new');
      const cap = await capability(old);
      await service.addMappings(
        cap.key,
        [reference(old, 'stale'), reference(old, 'disabled'), reference(current)],
        actor,
      );
      await mongoose.models.CapabilityToolMapping.updateOne(
        { providerId: old._id, toolName: 'stale' },
        { $set: { status: 'STALE' } },
      );
      await mongoose.models.CapabilityToolMapping.updateOne(
        { providerId: old._id, toolName: 'disabled' },
        { $set: { status: 'DISABLED' } },
      );
      const other = await tenantStorage.run(
        { tenantId: 'tenant-b', userId: actor.userId },
        async () => {
          const stored = await methods.createMCPServer({
            serverName: old.serverName,
            author: actor.userId,
            config: {
              type: 'streamable-http',
              url: 'https://fixture.invalid/mcp',
              title: '另一租户气象',
            },
          });
          const otherActor = { ...actor, tenantId: 'tenant-b' };
          await service.create(
            { name: '另一租户高值', description: '来源能力', mappings: [reference(stored)] },
            otherActor,
          );
          return stored;
        },
      );
      expect(
        await mongoose.models.AclEntry.countDocuments({ resourceId: old._id }),
      ).toBeGreaterThan(0);
      await repository.remove(old.serverName, actor.userId);
      expect(await mongoose.models.AclEntry.countDocuments({ resourceId: old._id })).toBe(0);
      expect(await mongoose.models.MCPServer.exists({ _id: old._id })).toBeNull();
      expect(
        await mongoose.models.CapabilityToolMapping.countDocuments({ providerId: old._id }),
      ).toBe(0);
      expect(await service.listMappings(cap.key, actor)).toEqual([
        expect.objectContaining({ providerId: current._id, status: 'ACTIVE' }),
      ]);
      expect(await mongoose.models.CapabilityCatalog.exists({ _id: cap._id })).not.toBeNull();
      expect(
        await mongoose.models.CapabilityToolMapping.countDocuments({ providerId: other._id }),
      ).toBe(1);
      await repository.remove(old.serverName, actor.userId);
      expect(await service.listMappings(cap.key, actor)).toHaveLength(1);
    });
  });

  test('catalog deletion removes platform mappings without crossing provider kind or tenant scope', async () => {
    const catalog = await methods.createMCPServiceCatalog({
      key: `rate-catalog-${++sequence}`,
      name: '官方气象',
      connectionTemplate: { type: 'streamable-http', url: 'https://fixture.invalid/mcp' },
      actorId: actor.userId,
    });
    const cap = await service.create(
      {
        name: '官方高值',
        description: '来源能力',
        mappings: [
          {
            providerKind: 'PLATFORM_CATALOG',
            providerId: String(catalog._id),
            toolName: 'weather',
          },
        ],
      },
      platform,
    );
    await scoped(async () => {
      const tenantServer = await mongoose.models.MCPServer.create({
        _id: catalog._id,
        serverName: `rate-kind-${sequence}`,
        config: {
          type: 'streamable-http',
          url: 'https://fixture.invalid/mcp',
          title: '同 ID 实例',
        },
        author: actor.userId,
      });
      await capability(tenantServer);
    });
    await methods.deleteMCPServiceCatalog(catalog._id);
    expect(await service.listMappings(cap.key, platform)).toHaveLength(0);
    expect(
      await mongoose.models.CapabilityToolMapping.countDocuments({
        providerKind: 'MCP_SERVER',
        providerId: catalog._id,
      }),
    ).toBe(1);
    expect(await mongoose.models.CapabilityCatalog.exists({ _id: cap._id })).not.toBeNull();
  });

  test('recreating the same identifier requires a fresh binding and never inherits deleted provider mappings', async () => {
    await scoped(async () => {
      const old = await server('same-name');
      const cap = await capability(old);
      await repository.remove(old.serverName, actor.userId);
      const replacement = await methods.createMCPServer({
        serverName: old.serverName,
        config: old.config,
        author: actor.userId,
      });
      expect(String(replacement._id)).not.toBe(String(old._id));
      expect(await service.listMappings(cap.key, actor)).toHaveLength(0);
      await service.addMapping(cap.key, reference(replacement), actor);
      expect(await service.listMappings(cap.key, actor)).toEqual([
        expect.objectContaining({ providerId: replacement._id }),
      ]);
      expect(
        await mongoose.models.CapabilityToolMapping.countDocuments({ providerId: old._id }),
      ).toBe(0);
    });
  });

  test('platform instance removal preserves provenance checks and does not remove logical catalog bindings', async () => {
    const catalog = await methods.createMCPServiceCatalog({
      key: `rate-managed-${++sequence}`,
      name: '官方气象分发',
      connectionTemplate: { type: 'streamable-http', url: 'https://fixture.invalid/mcp' },
      actorId: actor.userId,
    });
    const cap = await service.create(
      {
        name: '平台高值分发',
        description: '来源能力',
        mappings: [
          {
            providerKind: 'PLATFORM_CATALOG',
            providerId: String(catalog._id),
            toolName: 'weather',
          },
        ],
      },
      platform,
    );
    await scoped(async () => {
      const entitlementId = new mongoose.Types.ObjectId();
      const instance = await mongoose.models.MCPServer.create({
        serverName: `rate-instance-${sequence}`,
        sourceType: 'PLATFORM_MANAGED',
        tenantId: actor.tenantId,
        catalogId: catalog._id,
        entitlementId,
        config: {
          type: 'streamable-http',
          url: 'https://fixture.invalid/mcp',
          title: '官方租户实例',
        },
      });
      const local = await capability(instance);
      const provenance = {
        serverId: String(instance._id),
        tenantId: actor.tenantId!,
        catalogId: String(catalog._id),
        entitlementId: String(entitlementId),
      };
      await expect(
        repository.removePlatformManaged(instance.serverName, {
          ...provenance,
          catalogId: String(new mongoose.Types.ObjectId()),
        }),
      ).rejects.toThrow('PROVENANCE_MISMATCH');
      expect(await service.listMappings(local.key, actor)).toHaveLength(1);
      await repository.removePlatformManaged(instance.serverName, provenance);
      expect(await service.listMappings(local.key, actor)).toHaveLength(0);
    });
    expect(await service.listMappings(cap.key, platform)).toHaveLength(1);
  });

  test('a provider deleted during discovery cannot be rebound to an existing capability', async () => {
    await scoped(async () => {
      const retained = await server('retained');
      const old = await server('racing');
      const cap = await capability(retained);
      const racing = createCapabilityCatalogService(mongoose, {
        resolveToolContract: async (ref, access) => {
          const snapshot = await contract(ref, access);
          await repository.remove(old.serverName, actor.userId);
          return snapshot;
        },
      });
      await expect(racing.addMapping(cap.key, reference(old), actor)).rejects.toMatchObject({
        code: 'TOOL_NOT_FOUND',
      });
      expect(await service.listMappings(cap.key, actor)).toHaveLength(1);
      expect(
        await mongoose.models.CapabilityToolMapping.countDocuments({ providerId: old._id }),
      ).toBe(0);
    });
  });

  test('a new capability is rolled back if its provider is deleted while creating bindings', async () => {
    await scoped(async () => {
      const old = await server('creation-racing');
      const previous = await mongoose.models.CapabilityCatalog.countDocuments();
      const racing = createCapabilityCatalogService(mongoose, {
        resolveToolContract: async (ref, access) => {
          const snapshot = await contract(ref, access);
          await repository.remove(old.serverName, actor.userId);
          return snapshot;
        },
      });
      await expect(
        racing.create(
          { name: '竞争中的业务能力', description: '来源能力', mappings: [reference(old)] },
          actor,
        ),
      ).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND' });
      expect(await mongoose.models.CapabilityCatalog.countDocuments()).toBe(previous);
      expect(
        await mongoose.models.CapabilityToolMapping.countDocuments({ providerId: old._id }),
      ).toBe(0);
    });
  });

  test('historical orphan dry-run identifies old IDs, preserves the new service and inventories immutable revisions without writes', async () => {
    await scoped(async () => {
      const old = await server('historical');
      const current = await server('replacement');
      const cap = await capability(old);
      const [oldMapping] = await service.listMappings(cap.key, actor);
      const [newMapping] = await service.addMappings(cap.key, [reference(current)], actor);
      const skill = await mongoose.models.BusinessSkill.create({
        key: `skill-${++sequence}`,
        name: '高值',
        ownershipScope: 'TENANT',
        tenantId: actor.tenantId,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      const revision = await mongoose.models.BusinessSkillRevision.create({
        skillId: skill._id,
        revision: 1,
        state: 'PUBLISHED',
        toolMembers: [
          {
            mappingId: String(oldMapping._id),
            contractFingerprint: oldMapping.contractFingerprint,
          },
        ],
        createdBy: actor.userId,
      });
      await mongoose.models.MCPServer.collection.deleteOne({ _id: old._id });
      const count = await mongoose.models.CapabilityToolMapping.countDocuments();
      const plan = await planMCPCapabilityOrphans(
        mongoose.connection.db!,
        'TENANT',
        actor.tenantId,
      );
      expect(plan.orphanMappings).toEqual([
        expect.objectContaining({
          mappingId: String(oldMapping._id),
          providerId: String(old._id),
          reason: 'PROVIDER_MISSING',
        }),
      ]);
      expect(plan.preservedMappingIds).toContain(String(newMapping._id));
      expect(plan.affectedFixedRevisions).toEqual([
        expect.objectContaining({ revisionId: String(revision._id), state: 'PUBLISHED' }),
      ]);
      expect(await mongoose.models.CapabilityToolMapping.countDocuments()).toBe(count);
      expect(
        (await planMCPCapabilityOrphans(mongoose.connection.db!, 'TENANT', actor.tenantId))
          .planDigest,
      ).toBe(plan.planDigest);
      await expect(planMCPCapabilityOrphans(mongoose.connection.db!, 'TENANT')).rejects.toThrow(
        'tenant id',
      );
    });
  });

  if (replicaSet) {
    test('a mapping cleanup error rolls back both the provider deletion and its bindings in a replica set', async () => {
      await scoped(async () => {
        const old = await server('rollback');
        const cap = await capability(old);
        const failure = jest
          .spyOn(mongoose.models.CapabilityToolMapping, 'deleteMany')
          .mockImplementationOnce(() => {
            throw new Error('Injected cleanup failure');
          });
        try {
          await expect(repository.remove(old.serverName, actor.userId)).rejects.toThrow(
            'Injected cleanup failure',
          );
        } finally {
          failure.mockRestore();
        }
        expect(await methods.findMCPServerByServerName(old.serverName)).not.toBeNull();
        expect(await service.listMappings(cap.key, actor)).toHaveLength(1);
      });
    });
  }
}
