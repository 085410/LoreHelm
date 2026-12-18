jest.mock('@langchain/mistralai', () => ({}));

import express from 'express';
import { Keyv } from 'keyv';
import { z } from 'zod';
import mongoose from 'mongoose';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createModels, createMethods, tenantStorage, getUserId } from '@lorehelm/data-schemas';
import { ConnectionsRepository } from '../../src/mcp/ConnectionsRepository';
import { MCPServersRegistry } from '../../src/mcp/registry/MCPServersRegistry';
import { MCPConnectionFactory } from '../../src/mcp/MCPConnectionFactory';
import { MCPConnection } from '../../src/mcp/connection';
import type { MCPToolCallResponse, ParsedServerConfig } from '../../src/mcp/types';
import { UserConnectionManager } from '../../src/mcp/UserConnectionManager';
import { MCPManager } from '../../src/mcp/MCPManager';
import { FlowStateManager } from '../../src/flow/manager';
import type { MCPOAuthTokens } from '../../src/mcp/oauth';
import { redactServerSecrets } from '../../src/mcp/utils';
import { CapacityQueue } from '../../src/utils/capacity';
import { acquireGenerationCapacity, releaseGenerationCapacity } from '../../src/agents/capacity';
import { agentUpdateSchema } from '../../src/agents/validation';

const indices = Array.from({ length: 20 }, (_, index) => index);
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let mongo: MongoMemoryServer;
let models: ReturnType<typeof createModels>;

function externalConnection() {
  const connection = new MCPConnection({
    serverName: 'external-fixture',
    serverConfig: { type: 'streamable-http', url: 'http://fixture.invalid/mcp' },
  });
  jest.spyOn(connection, 'isConnected').mockResolvedValue(true);
  jest.spyOn(connection, 'isStale').mockReturnValue(false);
  const disconnect = jest.spyOn(connection, 'disconnect').mockResolvedValue(undefined);
  return { connection, disconnect };
}

async function portReleased(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  });
}

beforeAll(async () => {
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  mongo = await MongoMemoryServer.create({
    binary: {
      version: '8.2.1',
    },
  });
  await mongoose.connect(mongo.getUri());
  models = createModels(mongoose);
  await Promise.all([mongoose.models.Agent.init(), mongoose.models.MCPServer.init()]);
}, 30000);

afterAll(async () => {
  const port = Number(new URL(mongo.getUri()).port);
  await mongoose.disconnect();
  await mongo.stop();
  await portReleased(port);
});
afterEach(() => jest.restoreAllMocks());

test('20 administrators saving the same assistant revision yield one success and 19 conflicts', async () => {
  const methods = createMethods(mongoose);
  const users = indices.map(() => String(new mongoose.Types.ObjectId()));
  await tenantStorage.run({ tenantId: 'audit-rate', userId: users[0] }, async () => {
    await methods.createAgent({
      id: 'shared',
      provider: 'openAI',
      model: 'fixture',
      author: users[0],
      name: 'Initial',
      tenantId: 'audit-rate',
    });
  });
  const results = await Promise.allSettled(
    indices.map((index) =>
      tenantStorage.run({ tenantId: 'audit-rate', userId: users[index] }, async () =>
        methods.updateAgent(
          { id: 'shared' },
          { name: `edit-${index}` },
          { updatingUserId: users[index], expectedConfigVersion: 0 },
        ),
      ),
    ),
  );
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const rejected = results.filter((result) => result.status === 'rejected');
  expect(rejected).toHaveLength(19);
  for (const result of rejected)
    expect(result.status === 'rejected' && result.reason).toMatchObject({
      code: 'CONFIGURATION_CONFLICT',
      statusCode: 409,
    });
  const record = await mongoose.models.Agent.collection.findOne({ id: 'shared' });
  expect(record?.configVersion).toBe(1);
  await tenantStorage.run({ tenantId: 'audit-rate', userId: users[0] }, async () => {
    expect(
      await methods.updateAgent(
        { id: 'shared' },
        { description: 'merged' },
        { expectedConfigVersion: 1 },
      ),
    ).toMatchObject({ configVersion: 2 });
    await expect(
      methods.updateAgent({ id: 'shared' }, { name: 'stale' }, { expectedConfigVersion: 0 }),
    ).rejects.toMatchObject({ code: 'CONFIGURATION_CONFLICT' });
  });
});

test('20 MCP edits are conditional; health writes do not invalidate configuration versions', async () => {
  const methods = createMethods(mongoose);
  const owner = String(new mongoose.Types.ObjectId());
  await tenantStorage.run({ tenantId: 'audit-rate', userId: owner }, async () => {
    await methods.createMCPServer({
      serverName: 'shared-mcp',
      author: owner,
      config: { type: 'streamable-http', url: 'http://fixture.invalid/mcp' },
    });
    const results = await Promise.allSettled(
      indices.map((index) =>
        methods.updateMCPServer(
          'shared-mcp',
          { config: { type: 'streamable-http', url: `http://fixture.invalid/${index}` } },
          { expectedConfigVersion: 0 },
        ),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(19);
    expect(
      await methods.updateMCPServer('shared-mcp', {
        health: { status: 'AVAILABLE', checkedAt: new Date() },
      }),
    ).toMatchObject({ configVersion: 1 });
    expect(
      await methods.updateMCPServer(
        'shared-mcp',
        { config: { type: 'streamable-http', url: 'http://fixture.invalid/merged' } },
        { expectedConfigVersion: 1 },
      ),
    ).toMatchObject({ configVersion: 2 });
  });
});

test('legacy records without a stored version accept exactly one version-zero edit; tenant boundaries remain', async () => {
  const methods = createMethods(mongoose);
  await mongoose.models.Agent.collection.insertMany(
    ['audit-rate', 'another-tenant'].map((tenantId) => ({
      id: 'legacy-shared-id',
      tenantId,
      name: 'Legacy',
      provider: 'openAI',
      model: 'fixture',
      author: new mongoose.Types.ObjectId(),
    })),
  );
  await tenantStorage.run({ tenantId: 'audit-rate' }, async () => {
    expect(
      await methods.updateAgent(
        { id: 'legacy-shared-id' },
        { name: 'Changed' },
        { expectedConfigVersion: 0 },
      ),
    ).toMatchObject({ configVersion: 1, tenantId: 'audit-rate' });
    await expect(
      methods.updateAgent(
        { id: 'legacy-shared-id' },
        { name: 'Stale' },
        { expectedConfigVersion: 0 },
      ),
    ).rejects.toMatchObject({ code: 'CONFIGURATION_CONFLICT' });
  });
  expect(
    (
      await mongoose.models.Agent.collection.findOne({
        id: 'legacy-shared-id',
        tenantId: 'another-tenant',
      })
    )?.name,
  ).toBe('Legacy');
});

test('20 independent assistant edits are not serialized behind one shared write lock', async () => {
  const methods = createMethods(mongoose);
  await Promise.all(
    indices.map((index) =>
      tenantStorage.run(
        { tenantId: 'audit-rate', userId: String(new mongoose.Types.ObjectId()) },
        async () => {
          const owner = getUserId();
          const id = `independent-${index}`;
          await methods.createAgent({
            id,
            tenantId: 'audit-rate',
            author: owner,
            name: id,
            provider: 'openAI',
            model: 'fixture',
          });
          expect(
            await methods.updateAgent(
              { id },
              { instructions: `instruction-${index}` },
              { expectedConfigVersion: 0 },
            ),
          ).toMatchObject({ instructions: `instruction-${index}`, configVersion: 1 });
        },
      ),
    ),
  );
});

test('request validation keeps the expected revision separate from persisted agent properties', () => {
  expect(
    agentUpdateSchema.parse({ name: 'Draft', expectedConfigVersion: 3, configVersion: 999 }),
  ).toMatchObject({ name: 'Draft', expectedConfigVersion: 3 });
  expect(agentUpdateSchema.parse({ name: 'Draft', configVersion: 999 })).not.toHaveProperty(
    'configVersion',
  );
  expect(() => agentUpdateSchema.parse({ expectedConfigVersion: -1 })).toThrow();
});

test('history restoration increments the current version and old drafts remain stale', async () => {
  const methods = createMethods(mongoose);
  const owner = String(new mongoose.Types.ObjectId());
  await tenantStorage.run({ tenantId: 'audit-rate', userId: owner }, async () => {
    await methods.createAgent({
      id: 'history',
      tenantId: 'audit-rate',
      author: owner,
      provider: 'openAI',
      model: 'fixture',
      name: 'Original',
    });
    await methods.updateAgent({ id: 'history' }, { name: 'Changed' }, { expectedConfigVersion: 0 });
    expect(await methods.revertAgentVersion({ id: 'history' }, 0, 1)).toMatchObject({
      name: 'Original',
      configVersion: 2,
    });
    await expect(
      methods.updateAgent({ id: 'history' }, { name: 'Stale' }, { expectedConfigVersion: 0 }),
    ).rejects.toMatchObject({ code: 'CONFIGURATION_CONFLICT' });
  });
});

test('MCP safe API responses include versions while preserving secret redaction', () => {
  const response = redactServerSecrets({
    type: 'streamable-http',
    url: 'http://fixture.invalid',
    configVersion: 7,
    oauth: { client_secret: 'fixture-secret' },
  });
  expect(response.configVersion).toBe(7);
  expect(JSON.stringify(response)).not.toContain('fixture-secret');
});

test('capacity queues preserve 20 users, enforce per-resource limits and recover after failures', async () => {
  const queue = new CapacityQueue({ total: 4, perKey: 2 });
  let active = 0,
    peak = 0;
  const values = await Promise.all(
    indices.map((index) =>
      queue.run(`source-${index % 2}`, async () => {
        active++;
        peak = Math.max(peak, active);
        await wait(5);
        active--;
        return index;
      }),
    ),
  );
  expect(values).toEqual(indices);
  expect(peak).toBe(4);
  await expect(
    queue.run('failed', async () => {
      throw new Error('fixture failure');
    }),
  ).rejects.toThrow('fixture failure');
  expect(await queue.run('failed', async () => 'recovered')).toBe('recovered');
});

test('waiting cancellation releases queue entries and per-user fairness keeps another user moving', async () => {
  const queue = new CapacityQueue({ total: 2, perKey: 1, maxQueued: 20 });
  const first = await queue.acquire('user-a');
  const controller = new AbortController();
  const cancelled = queue.acquire('user-a', controller.signal);
  const cancellation = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  const second = await queue.acquire('user-b');
  controller.abort();
  await cancellation;
  first();
  first();
  second();
  const next = await queue.acquire('user-a');
  next();
});

test('20 generation request slots can coexist, and every released or stopped slot can be reused', async () => {
  const requests = indices.map(() => ({}));
  await Promise.all(
    indices.map((index) =>
      tenantStorage.run({ tenantId: 'audit-rate', userId: `user-${index}` }, async () =>
        acquireGenerationCapacity(requests[index], `user-${index}`, new AbortController().signal),
      ),
    ),
  );
  const waiting = {};
  const controller = new AbortController();
  const rejected = acquireGenerationCapacity(waiting, 'twenty-first', controller.signal);
  const check = expect(rejected).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await check;
  for (const request of requests) {
    releaseGenerationCapacity(request);
    releaseGenerationCapacity(request);
  }
  await acquireGenerationCapacity(waiting, 'replacement', new AbortController().signal);
  releaseGenerationCapacity(waiting);
});

test('20 cold MCP requests reuse one real SDK HTTP connection and multiplex tool results correctly', async () => {
  const app = express();
  app.use(express.json());
  const sdk = new McpServer({ name: 'concurrency-fixture', version: '1' });
  let activeTools = 0,
    peakTools = 0;
  sdk.registerTool(
    'echo',
    { description: 'Isolated fixture response', inputSchema: { index: z.number() } },
    async ({ index }) => {
      activeTools++;
      peakTools = Math.max(peakTools, activeTools);
      try {
        await wait(((20 - index) % 5) + 8);
        return { content: [{ type: 'text', text: `fixture-${index}` }] };
      } finally {
        activeTools--;
      }
    },
  );
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  await sdk.connect(transport);
  app.all('/mcp', async (req, res) => {
    await transport.handleRequest(req, res, req.body);
  });
  const http = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => http.once('listening', resolve));
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('Fixture address missing');
  const registry = MCPServersRegistry.createInstance(mongoose);
  jest.spyOn(registry, 'getServerConfig').mockResolvedValue({
    source: 'yaml',
    type: 'streamable-http',
    url: `http://127.0.0.1:${address.port}/mcp`,
    requiresOAuth: false,
    updatedAt: 1,
  });
  jest.spyOn(registry, 'resolveAllowlists').mockResolvedValue({
    useSSRFProtection: false,
    allowedAddresses: [`127.0.0.1:${address.port}`],
    allowedDomains: ['127.0.0.1'],
  });
  const create = jest.spyOn(MCPConnectionFactory, 'create');
  const repository = new ConnectionsRepository();
  try {
    const connections = await Promise.all(indices.map(() => repository.get('isolated-http-mcp')));
    expect(create).toHaveBeenCalledTimes(1);
    expect(new Set(connections).size).toBe(1);
    const connection = connections[0];
    if (!connection) throw new Error('No fixture MCP connection');
    const replies = await Promise.all(
      indices.map((index) => connection.client.callTool({ name: 'echo', arguments: { index } })),
    );
    for (const [index, reply] of replies.entries())
      expect(reply.content).toEqual([{ type: 'text', text: `fixture-${index}` }]);
    const manager = new MCPManager();
    const previous = manager.appConnections;
    manager.appConnections = repository;
    const runtimeUsers = indices.map(
      (index) =>
        new models.User({
          username: `runtime-user-${index}`,
          email: `runtime-${index}@fixture.invalid`,
          provider: 'local',
          role: 'ADMIN',
        }),
    );
    const flowManager = new FlowStateManager<MCPOAuthTokens | null>(new Keyv(), {
      ci: true,
      ttl: 10000,
    });
    peakTools = 0;
    try {
      const callbacks = indices.map(() => ({
        order: [] as string[],
        upstream: [] as Array<MCPToolCallResponse['content']>,
        guarded: [] as Array<MCPToolCallResponse['content']>,
      }));
      const runtimeReplies = await Promise.all(
        indices.map((index) =>
          manager.callTool({
            serverName: 'isolated-http-mcp',
            toolName: 'echo',
            toolArguments: { index },
            provider: 'openai',
            user: runtimeUsers[index],
            requestBody: {},
            toolCallId: `runtime-call-${index}`,
            flowManager,
            onUpstreamResult: (result) => {
              callbacks[index].order.push('upstream');
              callbacks[index].upstream.push(structuredClone(result.content));
            },
            onResult: (result) => {
              callbacks[index].order.push('guarded');
              callbacks[index].guarded.push(structuredClone(result.content));
            },
          }),
        ),
      );
      expect(runtimeReplies).toHaveLength(20);
      for (const [index, reply] of runtimeReplies.entries()) {
        const content = [{ type: 'text', text: `fixture-${index}` }];
        expect(callbacks[index].order).toEqual(['upstream', 'guarded']);
        expect(callbacks[index].upstream).toEqual([content]);
        expect(callbacks[index].guarded).toHaveLength(1);
        const guarded = callbacks[index].guarded[0];
        expect(guarded).toHaveLength(2);
        expect(guarded[0]).toEqual(content[0]);
        const policy = guarded[1];
        if (policy.type !== 'text') throw new Error('Guarded fixture policy missing');
        expect(JSON.parse(policy.text)).toEqual({
          lorehelmResultPolicy: expect.objectContaining({
            toolCallId: `runtime-call-${index}`,
            policyAppliedBy: 'LOREHELM',
            state: 'FULL',
            reasonCode: 'ADMITTED',
          }),
        });
        expect(reply).toEqual([`fixture-${index}\n\n${policy.text}`, undefined]);
      }
      expect(peakTools).toBeGreaterThan(1);
      expect(peakTools).toBeLessThanOrEqual(8);
    } finally {
      await Promise.all(
        runtimeUsers.map((user) => manager.disconnectUserConnections(String(user._id))),
      );
      manager.appConnections = previous;
    }
    const disconnect = jest.spyOn(connection, 'disconnect');
    await Promise.all(repository.disconnectAll());
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(repository.getConnectionCount()).toBe(0);
  } finally {
    await Promise.all(repository.disconnectAll());
    await sdk.close();
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await portReleased(address.port);
  }
}, 30000);

test('MCP creation failures release the pending lock, and shutdown prevents late connection publication', async () => {
  const registry = MCPServersRegistry.createInstance(mongoose);
  jest.spyOn(registry, 'getServerConfig').mockResolvedValue({
    source: 'yaml',
    type: 'streamable-http',
    url: 'http://fixture.invalid/mcp',
    requiresOAuth: false,
  });
  jest.spyOn(registry, 'resolveAllowlists').mockResolvedValue({ useSSRFProtection: false });
  const create = jest
    .spyOn(MCPConnectionFactory, 'create')
    .mockRejectedValueOnce(new Error('fixture transport failure'));
  const repository = new ConnectionsRepository();
  const failures = await Promise.allSettled(indices.map(() => repository.get('failed')));
  expect(failures.every((result) => result.status === 'rejected')).toBe(true);
  expect(create).toHaveBeenCalledTimes(1);
  const { connection, disconnect } = externalConnection();
  let resolve: (value: MCPConnection) => void = () => {};
  create.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = repository.get('failed');
  await wait(5);
  const shutdown = Promise.all(repository.disconnectAll());
  resolve(connection);
  expect(await pending).toBeNull();
  await shutdown;
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(repository.getConnectionCount()).toBe(0);
});

test('20 forced same-account MCP reconnections coalesce and close the superseded connection', async () => {
  class Probe extends UserConnectionManager {
    constructor() {
      super();
      this.appConnections = new ConnectionsRepository();
    }
  }
  const manager = new Probe();
  const registry = MCPServersRegistry.createInstance(mongoose);
  const config: ParsedServerConfig = {
    source: 'yaml',
    type: 'stdio',
    command: 'external-fixture',
    args: [],
    requiresOAuth: false,
    customUserVars: { TOKEN: { title: 'Fixture', description: 'Fixture' } },
  };
  jest.spyOn(registry, 'getServerConfig').mockResolvedValue(config);
  jest.spyOn(registry, 'resolveAllowlists').mockResolvedValue({ useSSRFProtection: false });
  const { connection, disconnect } = externalConnection();
  const create = jest.spyOn(MCPConnectionFactory, 'create').mockImplementation(async () => {
    await wait(10);
    return connection;
  });
  const user = new models.User({
    username: 'forced-user',
    email: 'forced@fixture.invalid',
    role: 'ADMIN',
    provider: 'local',
  });
  const userId = String(user._id);
  await tenantStorage.run({ tenantId: 'audit-rate', userId }, async () => {
    const options = { serverName: 'forced-server', serverConfig: config, user, forceNew: true };
    const first = await Promise.all(indices.map(() => manager.getUserConnection(options)));
    expect(new Set(first).size).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
    const second = await Promise.all(indices.map(() => manager.getUserConnection(options)));
    expect(new Set(second).size).toBe(1);
    expect(create).toHaveBeenCalledTimes(2);
    expect(disconnect).toHaveBeenCalledTimes(1);
    await manager.disconnectUserConnections(userId);
    expect(disconnect).toHaveBeenCalledTimes(2);
    let finish: (value: MCPConnection) => void = () => {};
    create.mockImplementationOnce(
      () =>
        new Promise((done) => {
          finish = done;
        }),
    );
    const pending = manager.getUserConnection(options);
    const cancellation = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await wait(5);
    const closing = manager.disconnectUserConnections(userId);
    finish(connection);
    await cancellation;
    await closing;
    expect(disconnect).toHaveBeenCalledTimes(3);
    expect(manager.getUserConnections(userId)?.size ?? 0).toBe(0);
  });
});

test('stale user connections reconnect without awaiting their own pending lock; closing during health checks prevents publication', async () => {
  class Probe extends UserConnectionManager {
    constructor() {
      super();
      this.appConnections = new ConnectionsRepository();
    }
  }
  const manager = new Probe();
  const registry = MCPServersRegistry.createInstance(mongoose);
  const config: ParsedServerConfig = {
    source: 'yaml',
    type: 'stdio',
    command: 'external-fixture',
    args: [],
    requiresOAuth: false,
    updatedAt: 1,
    customUserVars: { TOKEN: { title: 'Fixture', description: 'Fixture' } },
  };
  jest.spyOn(registry, 'getServerConfig').mockResolvedValue(config);
  jest.spyOn(registry, 'resolveAllowlists').mockResolvedValue({ useSSRFProtection: false });
  const first = externalConnection();
  const second = externalConnection();
  const create = jest
    .spyOn(MCPConnectionFactory, 'create')
    .mockResolvedValueOnce(first.connection)
    .mockResolvedValue(second.connection);
  const user = new models.User({
    username: 'stale-user',
    email: 'stale@fixture.invalid',
    role: 'ADMIN',
    provider: 'local',
  });
  const userId = String(user._id);
  await tenantStorage.run({ tenantId: 'audit-rate', userId }, async () => {
    const options = { serverName: 'stale-server', serverConfig: config, user };
    try {
      await manager.getUserConnection(options);
      jest.spyOn(first.connection, 'isStale').mockReturnValue(true);
      const reconnected = await Promise.all(indices.map(() => manager.getUserConnection(options)));
      expect(new Set(reconnected)).toEqual(new Set([second.connection]));
      expect(create).toHaveBeenCalledTimes(2);
      expect(first.disconnect).toHaveBeenCalledTimes(1);
      await manager.disconnectUserConnections(userId);
      let finishHealth: (value: boolean) => void = () => {};
      let healthStarted: () => void = () => {};
      const started = new Promise<void>((done) => {
        healthStarted = done;
      });
      jest.spyOn(second.connection, 'isConnected').mockImplementationOnce(() => {
        healthStarted();
        return new Promise<boolean>((done) => {
          finishHealth = done;
        });
      });
      const pending = manager.getUserConnection(options);
      const cancellation = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await started;
      const closing = manager.disconnectUserConnections(userId);
      finishHealth(true);
      await cancellation;
      await closing;
      expect(manager.getUserConnections(userId)?.size ?? 0).toBe(0);
      expect(second.disconnect).toHaveBeenCalledTimes(2);
    } finally {
      await manager.disconnectUserConnections(userId);
    }
  });
});
