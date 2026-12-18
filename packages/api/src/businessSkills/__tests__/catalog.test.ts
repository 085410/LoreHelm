import mongoose from 'mongoose';
import { createServer } from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage } from '@lorehelm/data-schemas';
import { PermissionTypes } from '@lorehelm/data-provider';
import type { MCPToolContractSnapshot } from '@lorehelm/data-schemas';
import { createCapabilityCatalogService, fingerprintMCPToolContract } from '../catalog';
import { classifyContractChange } from '../contracts';
import {
  normalizeCapabilityRequirements,
  normalizeSkillResources,
  createBusinessSkillService,
} from '../service';

const actor = {
  userId: new mongoose.Types.ObjectId().toString(),
  ownershipScope: 'PLATFORM' as const,
};
const current = {
  providerName: 'Rate 湖北大气 MCP',
  toolName: 'query_air_quality',
  inputSchema: {
    type: 'object',
    properties: { time_expression: { type: 'string', default: '当前' } },
  },
};
let mongo: MongoMemoryServer;
let sequence = 0;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
}, 30000);

afterAll(async () => {
  const port = Number(new URL(mongo.getUri()).port);
  await mongoose.disconnect();
  await mongo?.stop();
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () => {
      probe.close((error) => (error ? reject(error) : resolve()));
    });
  });
});

async function fixture(status: 'ACTIVE' | 'STALE' | 'DISABLED', changed = true) {
  const provider = await mongoose.models.MCPServiceCatalog.create({
    key: `hubei-${++sequence}`,
    name: `Rate 湖北大气 MCP ${sequence}`,
    connectionTemplate: {},
    createdBy: actor.userId,
    updatedBy: actor.userId,
  });
  const reference = {
    providerKind: 'PLATFORM_CATALOG' as const,
    providerId: String(provider._id),
    toolName: current.toolName,
  };
  const snapshot: Omit<MCPToolContractSnapshot, 'capturedAt'> = changed
    ? {
        ...current,
        inputSchema: {
          type: 'object',
          properties: { time_expression: { type: 'string' } },
        },
      }
    : current;
  const oldMapping = await mongoose.models.CapabilityToolMapping.create({
    capabilityKey: `old-${sequence}`,
    ownershipScope: 'PLATFORM',
    ...reference,
    status,
    contractSnapshot: { ...snapshot, capturedAt: new Date() },
    contractFingerprint: fingerprintMCPToolContract(snapshot, reference),
    createdBy: actor.userId,
    updatedBy: actor.userId,
  });
  const service = createCapabilityCatalogService(mongoose, {
    resolveToolContract: async () => current,
  });
  return { reference, oldMapping, service };
}

test.each(['ACTIVE', 'STALE', 'DISABLED'] as const)(
  'a new one-tool capability validates its own current contract independently of a %s historical mapping',
  async (status) => {
    const data = await fixture(status);
    const created = await data.service.create(
      {
        kind: 'TOOL_BUNDLE',
        name: `湖北能力 ${sequence}`,
        description: '只绑定湖北大气工具',
        mappings: [data.reference],
      },
      actor,
    );
    const mappings = await data.service.listMappings(created.key, actor);
    expect(mappings).toHaveLength(1);
    expect(mappings[0]).toMatchObject({
      toolName: 'query_air_quality',
      status: 'ACTIVE',
      contractFingerprint: fingerprintMCPToolContract(current, data.reference),
    });
    const original = await mongoose.models.CapabilityToolMapping.findById(data.oldMapping._id);
    expect(original).toMatchObject({
      status,
      version: data.oldMapping.version,
      contractFingerprint: data.oldMapping.contractFingerprint,
    });
  },
);

test('new binding still rejects a contract changed since selection without creating partial records', async () => {
  const data = await fixture('ACTIVE');
  const count = await mongoose.models.CapabilityCatalog.countDocuments();
  await expect(
    data.service.create(
      {
        kind: 'TOOL_BUNDLE',
        name: '过期选择',
        description: '不能用旧声明保存',
        mappings: [
          {
            ...data.reference,
            expectedContractFingerprint: data.oldMapping.contractFingerprint,
          },
        ],
      },
      actor,
    ),
  ).rejects.toMatchObject({ code: 'TOOL_CONTRACT_CONFLICT', statusCode: 409 });
  expect(await mongoose.models.CapabilityCatalog.countDocuments()).toBe(count);
});

test('new binding retains duplicate identity and provider ownership checks', async () => {
  const data = await fixture('ACTIVE');
  const definition = { kind: 'TOOL_BUNDLE', name: '错误选择', description: '范围和唯一性校验' };
  await expect(
    data.service.create({ ...definition, mappings: [data.reference, data.reference] }, actor),
  ).rejects.toMatchObject({ code: 'DUPLICATE_TOOL_MAPPING' });
  await expect(
    data.service.create(
      { ...definition, mappings: [{ ...data.reference, providerKind: 'MCP_SERVER' }] },
      actor,
    ),
  ).rejects.toMatchObject({ code: 'INVALID_PROVIDER_SCOPE' });
});

test('a member can read their own referenced legacy capability without granting edit or MCP access', async () => {
  const userId = new mongoose.Types.ObjectId();
  const peerId = new mongoose.Types.ObjectId();
  const tenantId = 'legacy-capability-tenant';
  const owner = {
    userId: String(userId),
    tenantId,
    ownershipScope: 'TENANT' as const,
    personalCapabilitiesOnly: true,
    toolUser: { id: String(userId), tenantId, role: 'USER' },
  };
  const fields = { ownershipScope: 'TENANT', tenantId, status: 'ACTIVE' };
  const catalog = createCapabilityCatalogService(mongoose, {
    resolveToolContract: async () => current,
  });
  const verifyAs = (actor: typeof owner, fn: () => Promise<void>) =>
    tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, fn);
  let referencedId: string;
  await verifyAs(owner, async () => {
    const capabilities = [
      ['linked', userId],
      ['unlinked', userId],
      ['peer', peerId],
      ['personal', userId],
    ] as const;
    const [linked, , peer] = await mongoose.models.CapabilityCatalog.create(
      capabilities.map(([label, creator]) => ({
        ...fields,
        key: `legacy-${label}`,
        name: label,
        description: 'Legacy fixture',
        kind: 'TOOL_BUNDLE',
        createdBy: creator,
        updatedBy: creator,
        ...(label === 'personal' ? { personal: true } : {}),
      })),
    );
    referencedId = String(linked._id);
    const revisionId = new mongoose.Types.ObjectId();
    const plan = await mongoose.models.BusinessSkill.create({
      ...fields,
      key: 'legacy-plan',
      name: 'Legacy plan',
      createdBy: userId,
      updatedBy: userId,
      publishedRevisionId: revisionId,
    });
    await mongoose.models.BusinessSkillRevision.create({
      _id: revisionId,
      skillId: plan._id,
      revision: 1,
      state: 'PUBLISHED',
      createdBy: userId,
      requiredCapabilities: [{ key: linked.key }, { key: peer.key }],
    });
    const reference = {
      providerKind: 'MCP_SERVER' as const,
      providerId: new mongoose.Types.ObjectId().toString(),
      toolName: current.toolName,
    };
    await mongoose.models.CapabilityToolMapping.create({
      ...fields,
      ...reference,
      capabilityKey: linked.key,
      contractSnapshot: { ...current, capturedAt: new Date() },
      contractFingerprint: fingerprintMCPToolContract(current, reference),
      createdBy: userId,
      updatedBy: userId,
    });
    await mongoose.models.Role.create({
      name: 'USER',
      tenantId,
      permissions: { [PermissionTypes.MCP_SERVERS]: { USE: true } },
    });
    const records = await catalog.list(owner);
    expect(records.map(({ key }) => key).sort()).toEqual(['legacy-linked', 'legacy-personal']);
    expect(records.find(({ key }) => key === linked.key)).toMatchObject({ canEdit: false });
    expect(await catalog.usage(referencedId, owner)).toMatchObject({
      skillNames: ['Legacy plan'],
      mappingCount: 0,
    });
    expect(await catalog.listMappings(linked.key, owner)).toEqual([]);
    await mongoose.models.MCPServer.create({
      _id: reference.providerId,
      author: userId,
      tenantId,
      serverName: 'legacy-fixture',
      sourceType: 'PERSONAL',
      health: { status: 'AVAILABLE', checkedAt: new Date() },
      config: {},
    });
    expect((await catalog.list(owner)).find(({ key }) => key === linked.key)).toMatchObject({
      canEdit: false,
      available: true,
    });
    expect(await catalog.listMappings(linked.key, owner)).toHaveLength(1);
    expect(await catalog.usage(referencedId, owner)).toMatchObject({ mappingCount: 1 });
    await expect(
      catalog.update(referencedId, { name: 'Modified', description: 'Changed', version: 1 }, owner),
    ).rejects.toMatchObject({ code: 'CAPABILITY_NOT_FOUND' });
    await expect(catalog.addMappings(linked.key, [reference], owner)).rejects.toMatchObject({
      code: 'CAPABILITY_NOT_FOUND',
    });
    expect(await mongoose.models.CapabilityCatalog.findById(linked._id).lean()).not.toHaveProperty(
      'personal',
    );
  });
  const peer = { ...owner, userId: String(peerId) };
  await verifyAs(peer, async () => {
    expect(await catalog.list(peer)).toEqual([]);
    await expect(catalog.listMappings('legacy-linked', peer)).rejects.toMatchObject({
      code: 'CAPABILITY_NOT_FOUND',
    });
  });
  const otherTenant = { ...owner, tenantId: 'unrelated-tenant' };
  await verifyAs(otherTenant, async () => {
    expect(await catalog.list(otherTenant)).toEqual([]);
    await expect(catalog.usage(referencedId, otherTenant)).rejects.toMatchObject({
      code: 'CAPABILITY_NOT_FOUND',
    });
  });
});

test('a member creates and immediately lists a personal capability with 27 tools in one batch', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const tenantId = 'personal-capability-tenant';
  const member = {
    userId,
    tenantId,
    ownershipScope: 'TENANT' as const,
    personalCapabilitiesOnly: true,
  };
  await tenantStorage.run({ tenantId, userId }, async () => {
    const server = await mongoose.models.MCPServer.create({
      tenantId,
      author: userId,
      serverName: 'fixture-mcp',
      config: {},
    });
    const service = createCapabilityCatalogService(mongoose, {
      resolveToolContract: async ({ toolName }) => ({ ...current, toolName }),
    });
    const references = Array.from({ length: 27 }, (_, index) => ({
      providerKind: 'MCP_SERVER',
      providerId: String(server._id),
      toolName: `query_${index + 1}`,
    }));
    const batch = jest.spyOn(mongoose.models.CapabilityToolMapping.collection, 'insertMany');
    const created = await service
      .create(
        {
          kind: 'TOOL_BUNDLE',
          name: 'Member capability',
          description: 'Personal fixture',
          mappings: references,
        },
        member,
      )
      .finally(() => {
        const writes = batch.mock.calls.map(([documents]) => documents.length);
        batch.mockRestore();
        expect(writes).toEqual([27]);
      });
    expect(created).toMatchObject({ personal: true, tenantId });
    expect((await service.list(member)).map(({ key }) => key)).toEqual([created.key]);
    expect(await service.listMappings(created.key, member)).toHaveLength(27);
    expect(
      await service.list({ ...member, userId: new mongoose.Types.ObjectId().toString() }),
    ).toEqual([]);
  });
});

test('the reported Hubei default drift identifies the changed keyword and both values', () => {
  const result = classifyContractChange(
    {
      ...current,
      inputSchema: { type: 'object', properties: { time_expression: { type: 'string' } } },
    },
    current,
  );
  expect(result).toEqual({
    compatible: false,
    diffs: [
      {
        kind: 'UNKNOWN',
        breaking: true,
        path: 'input.time_expression.default',
        before: '未声明',
        after: '"当前"',
      },
    ],
  });
});

async function providerFixture(count: number) {
  const references = [];
  for (let i = 0; i < count; i++) {
    const provider = await mongoose.models.MCPServiceCatalog.create({
      key: `limit-${++sequence}`,
      name: `来源 ${sequence}`,
      connectionTemplate: {},
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
    references.push({
      providerKind: 'PLATFORM_CATALOG' as const,
      providerId: String(provider._id),
      toolName: current.toolName,
    });
  }
  const service = createCapabilityCatalogService(mongoose, {
    resolveToolContract: async (reference) => ({ ...current, toolName: reference.toolName }),
  });
  return { references, service };
}

test('four servers are rejected at creation, while many tools on three servers are allowed', async () => {
  const { references, service } = await providerFixture(4);
  const definition = { kind: 'TOOL_BUNDLE', name: `上限 ${sequence}`, description: '来源数限制' };
  await expect(
    service.create({ ...definition, mappings: references }, actor),
  ).rejects.toMatchObject({ code: 'CAPABILITY_SERVER_LIMIT' });
  const created = await service.create({ ...definition, mappings: references.slice(0, 3) }, actor);
  await service.addMapping(created.key, { ...references[0], toolName: 'second_tool' }, actor);
  expect(await service.listMappings(created.key, actor)).toHaveLength(4);
  await expect(service.addMapping(created.key, references[3], actor)).rejects.toMatchObject({
    code: 'CAPABILITY_SERVER_LIMIT',
  });
  expect(await service.listMappings(created.key, actor)).toHaveLength(4);
});

test('concurrent server additions cannot exceed three servers and release the database lock', async () => {
  const { references, service } = await providerFixture(4);
  const capability = await service.create(
    {
      kind: 'TOOL_BUNDLE',
      name: `并发 ${sequence}`,
      description: '并发来源限制',
      mappings: references.slice(0, 2),
    },
    actor,
  );
  const results = await Promise.allSettled(
    references.slice(2).map((reference) => service.addMapping(capability.key, reference, actor)),
  );
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const mappings = await service.listMappings(capability.key, actor);
  expect(new Set(mappings.map((mapping) => String(mapping.providerId))).size).toBe(3);
  const locked = await mongoose.models.CapabilityCatalog.exists({
    key: capability.key,
    mappingWriteToken: { $exists: true },
  });
  expect(locked).toBeNull();
  await service.addMapping(capability.key, { ...references[0], toolName: 'after_lock' }, actor);
});

test('disabled and stale bindings still occupy a server slot until explicitly removed', async () => {
  const { references, service } = await providerFixture(4);
  const capability = await service.create(
    {
      kind: 'TOOL_BUNDLE',
      name: `状态 ${sequence}`,
      description: '失效来源保留占位',
      mappings: references.slice(0, 3),
    },
    actor,
  );
  const mappings = await service.listMappings(capability.key, actor);
  await mongoose.models.CapabilityToolMapping.updateOne(
    { _id: mappings[0]._id },
    { $set: { status: 'DISABLED' } },
  );
  await expect(service.addMapping(capability.key, references[3], actor)).rejects.toMatchObject({
    code: 'CAPABILITY_SERVER_LIMIT',
  });
  await service.removeMapping(String(mappings[0]._id), mappings[0].version, actor);
  await service.addMapping(capability.key, references[3], actor);
  expect(await service.listMappings(capability.key, actor)).toHaveLength(3);
});

test('shared and scenario configurations reject a second capability; assistants reject a fourth Skill', async () => {
  expect(() => normalizeCapabilityRequirements([{ key: 'cap.hn' }, { key: 'cap.hb' }])).toThrow(
    'at most one',
  );
  expect(() =>
    normalizeSkillResources([
      {
        resourceKey: 'hn',
        name: '湖南',
        content: '查询',
        conditions: [{ dimensionKey: 'region', values: ['hn'] }],
        requiredCapabilities: [{ key: 'cap.hn' }, { key: 'cap.weather' }],
      },
    ]),
  ).toThrow('at most one');
  const service = createBusinessSkillService(mongoose);
  await expect(
    service.validateBindings(
      Array.from({ length: 4 }, () => new mongoose.Types.ObjectId().toString()),
      actor,
    ),
  ).rejects.toMatchObject({ code: 'ASSISTANT_SKILL_LIMIT' });
});
