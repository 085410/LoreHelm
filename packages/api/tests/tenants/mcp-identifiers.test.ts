import net from 'node:net';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage } from '@lorehelm/data-schemas';
import { ServerConfigsDB } from '../../src/mcp/registry/db/ServerConfigsDB';

process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';

let mongo: MongoMemoryServer;
let mongoPort: number;
const ownerA = new mongoose.Types.ObjectId();
const outsiderA = new mongoose.Types.ObjectId();
const ownerB = new mongoose.Types.ObjectId();
const config = {
  type: 'streamable-http' as const,
  url: 'https://fixture.invalid/mcp',
  title: '湖南空气质量',
};
const inTenant = <T>(tenantId: string, userId: string, operation: () => Promise<T>): Promise<T> =>
  tenantStorage.run({ tenantId, userId }, operation);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { version: '8.2.1' },
  });
  mongoPort = mongo.instanceInfo!.port;
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
  const models = createModels(mongoose);
  await models.User.collection.insertMany([
    {
      _id: ownerA,
      tenantId: 'tenant-a',
      name: 'Owner A',
      email: 'owner-a@fixture.invalid',
      role: 'USER',
    },
    {
      _id: outsiderA,
      tenantId: 'tenant-a',
      name: 'Other A',
      email: 'other-a@fixture.invalid',
      role: 'USER',
    },
    {
      _id: ownerB,
      tenantId: 'tenant-b',
      name: 'Owner B',
      email: 'owner-b@fixture.invalid',
      role: 'USER',
    },
  ]);
}, 30000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  if (!mongoPort) return;
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(mongoPort, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

test('exact tenant identifiers survive display edits and preserve ACL and tenant isolation', async () => {
  const repository = new ServerConfigsDB(mongoose);
  const created = await inTenant('tenant-a', String(ownerA), async () =>
    repository.add('hunan-air-quality', config, String(ownerA)),
  );
  expect(created.serverName).toBe('hunan-air-quality');
  await inTenant('tenant-a', String(outsiderA), async () => {
    expect(await repository.get('hunan-air-quality', String(outsiderA))).toBeUndefined();
  });
  await inTenant('tenant-a', String(ownerA), async () => {
    await repository.update(
      'hunan-air-quality',
      { ...config, title: '湖南业务数据' },
      String(ownerA),
    );
    const stored = await createMethods(mongoose).findMCPServerByServerName('hunan-air-quality');
    expect(stored?.serverName).toBe('hunan-air-quality');
    expect(stored?.config.title).toBe('湖南业务数据');
  });
  await inTenant('tenant-b', String(ownerB), async () => {
    expect(await repository.get('hunan-air-quality', String(ownerA))).toBeUndefined();
    const second = await repository.add('hunan-air-quality', config, String(ownerB));
    expect(second.serverName).toBe('hunan-air-quality');
    expect(second.config.dbId).not.toBe(created.config.dbId);
  });
});

test('missing, invalid and operator-reserved identifiers fail without fallback; races produce one exact winner', async () => {
  const methods = createMethods(mongoose);
  await inTenant('tenant-a', String(ownerA), async () => {
    for (const serverName of [
      '',
      '湖南-air',
      'UPPER',
      'bad_mcp_name',
      'constructor',
      'prototype',
      'then',
    ])
      await expect(
        methods.createMCPServer({ serverName, config, author: ownerA }),
      ).rejects.toMatchObject({ code: 'INVALID_MCP_IDENTIFIER' });
    await expect(
      methods.createMCPServer({
        serverName: 'configured-air',
        config,
        author: ownerA,
        reservedServerNames: ['configured-air'],
      }),
    ).rejects.toMatchObject({ code: 'MCP_IDENTIFIER_CONFLICT' });
    const results = await Promise.allSettled(
      ['并发服务甲', '并发服务乙'].map((title) =>
        methods.createMCPServer({
          serverName: 'concurrent-air',
          config: { ...config, title },
          author: ownerA,
        }),
      ),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: { code: 'MCP_IDENTIFIER_CONFLICT' },
    });
    const rows = await mongoose.models.MCPServer.find({ serverName: /^concurrent-air/ }).lean<
      Array<{ serverName: string }>
    >();
    expect(rows.map(({ serverName }) => serverName)).toEqual(['concurrent-air']);
  });
});
