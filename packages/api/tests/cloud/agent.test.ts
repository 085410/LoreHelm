import { cloudWireContext } from '../../src/cloud/http';
jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/cloud/connection', () => ({
  ...jest.requireActual('../../src/cloud/connection'),
  cloudConnection: jest.fn(),
  listCloudTools: jest.fn(),
}));
import mongoose from 'mongoose';
import net from 'node:net';
import sharp from 'sharp';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Run, Providers, FakeChatModel } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { createModels } from '@lorehelm/data-schemas';
import { readExecutionTrace } from '@lorehelm/data-provider';
import {
  getCloudService,
  prepareCloudTools,
  cloudExecutionTools,
  cloudCapabilityContext,
} from '../../src/cloud/runtime';
import { cloudConnection, listCloudTools } from '../../src/cloud/connection';
import {
  prepareBusinessToolLoading,
  primeBusinessToolSchemas,
  bindBusinessToolLoading,
  createBusinessToolSearch,
} from '../../src/businessSkills/runtime/loading';
import { createToolExecuteHandlers } from '../../src/agents/handlers';
import { startExecutionTrace, finishExecutionTrace, executionTrace } from '../../src/agents/audit';
import type { ServerRequest } from '../../src/types';
import type { ToolEndCallback } from '@librechat/agents';
const alice = { tenantId: 'fixture-cloud-agent', userId: 'alice' };
const bob = { ...alice, userId: 'assistant-author-bob' };
const tool = {
  name: 'read_weather',
  description: 'Read fixture weather data',
  inputSchema: { type: 'object' as const, properties: { city: { type: 'string' } } },
};
let mongo: MongoMemoryServer;
const service = getCloudService();
beforeAll(async () => {
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  await mongoose.connect(mongo.getUri());
}, 30000);
beforeEach(async () => {
  await Promise.all(Object.values(service.models).map((model) => model.deleteMany({})));
  (cloudConnection as jest.Mock).mockImplementation(async (row) => ({
    client: {
      callTool: jest.fn(async () => {
        cloudWireContext.getStore()?.dispatched();
        return {
          content: [{ type: 'text', text: `Fixture personal weather for ${row.userId}: sunny` }],
        };
      }),
    },
    changed: false,
    close: jest.fn().mockResolvedValue(undefined),
  }));
  (listCloudTools as jest.Mock).mockResolvedValue({ tools: [tool], complete: true });
});
afterAll(async () => {
  const port = mongo?.instanceInfo?.port;
  await mongoose.disconnect();
  await mongo?.stop();
  if (port) {
    const probe = net.createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  }
});
async function install(owner = alice) {
  return service.installHosted(owner, {
    name: 'Same fixture cloud',
    endpoint: 'https://public.example.com/mcp',
    transport: 'streamable-http',
    authentication: 'anonymous',
  });
}
test('real Main Agent SDK discovers and binds personal tools with empty business selection; shared assistant uses executing user and restores durable audit', async () => {
  const own = await install();
  await install(bob);
  const req = {
    user: { id: alice.userId, tenantId: alice.tenantId },
    body: { conversationId: 'fixture-chat', text: 'Read weather', ephemeralAgent: { mcp: [] } },
  } as ServerRequest;
  startExecutionTrace(req.body, {
    conversationId: 'fixture-chat',
    messageId: 'cloud-answer',
    emit: async (update) => {
      for (const event of update.data.events)
        if (event.confirmationId) await service.approval(alice, event.confirmationId, true);
    },
  });
  const cloud = await prepareCloudTools(req, true);
  expect(cloud.names.size).toBe(1);
  const name = [...cloud.names][0];
  const loading = prepareBusinessToolLoading({
    definitions: cloud.definitions,
    registry: new Map(cloud.definitions.map((def) => [def.name, def])),
    independentTools: cloud.names,
    independentSources: cloud.sources,
    hasDeferredTools: false,
    auditScope: req.body,
  });
  await primeBusinessToolSchemas(loading.state, 'weather');
  const run = await Run.create({
    runId: 'fixture-cloud-loop',
    graphConfig: {
      type: 'standard',
      agents: [
        {
          agentId: 'shared-empty-assistant',
          provider: Providers.OPENAI,
          toolDefinitions: loading.definitions,
          toolRegistry: loading.registry,
          instructions: 'Fixture only',
          clientOptions: { model: 'fixture' },
        },
      ],
    },
    customHandlers: createToolExecuteHandlers({
      loadTools: async (names) => ({
        loadedTools: [
          ...(names.includes('tool_search') ? [createBusinessToolSearch(loading.state!)] : []),
          ...cloudExecutionTools(req, names, loading.state),
        ],
        configurable: { req, requestBody: req.body, businessToolLoading: loading.state },
      }),
    }),
    returnContent: true,
    skipCleanup: true,
  });
  bindBusinessToolLoading(loading.state!, run.Graph!.agentContexts.get('shared-empty-assistant')!);
  const model = new FakeChatModel({ responses: ['read', 'done'] });
  const original = model._streamResponseChunks.bind(model);
  let round = 0;
  const requests = jest.spyOn(model, '_streamResponseChunks').mockImplementation(async function* (
    messages,
    options,
    ...rest
  ) {
    Object.assign(model, {
      toolCalls: round++ === 0 ? [{ id: 'cloud-call', name, args: { city: 'fixture' } }] : [],
      addedToolCalls: false,
    });
    yield* original(messages, options, ...rest);
  });
  run.Graph!.overrideModel = model;
  await run.processStream(
    { messages: [new HumanMessage('Read fixture weather')] },
    {
      configurable: { thread_id: 'fixture-chat', req, requestBody: req.body },
      version: 'v2',
      recursionLimit: 6,
    },
  );
  expect(requests).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(requests.mock.calls[1][0])).toContain('Fixture personal weather for alice');
  expect(JSON.stringify(requests.mock.calls[1][0])).not.toContain('assistant-author-bob');
  const trace = finishExecutionTrace(req.body, 'COMPLETED')!;
  expect(
    trace.events.filter(
      (event) => event.sourceKind === 'PERSONAL_PUBLIC_MCP' && event.connectionId === own.id,
    ),
  ).not.toHaveLength(0);
  expect(trace.events.some((event) => event.phase === 'SCHEMA_BOUND')).toBe(true);
  expect(trace.events.some((event) => event.phase === 'DISPATCHED')).toBe(true);
  expect(trace.events.some((event) => event.phase === 'ACCEPTED')).toBe(true);
  expect(trace.events.find((event) => event.phase === 'FILTERED')).toMatchObject({
    executed: false,
    entities: [expect.objectContaining({ kind: 'TOOL', name: 'read_weather' })],
    facts: expect.arrayContaining([{ key: 'query', value: 'weather' }]),
  });
  expect(trace.events.find((event) => event.phase === 'SELECTED')).toMatchObject({
    type: 'CANDIDATES',
    status: 'DISCOVERED',
    executed: false,
  });
  expect(trace.events.filter((event) => event.type === 'TOOL')).not.toHaveLength(0);
  expect(trace.events.some((event) => event.type === 'TOOL' && event.phase === 'SELECTED')).toBe(
    false,
  );
  expect(
    trace.events.some((event) => event.type === 'PLUGIN' || /sandbox/i.test(event.title)),
  ).toBe(false);
  const models = createModels(mongoose);
  await models.Message.collection.insertOne({
    messageId: 'cloud-answer',
    tenantId: alice.tenantId,
    user: alice.userId,
    metadata: { executionTrace: trace },
  });
  const saved = await models.Message.collection.findOne({
    messageId: 'cloud-answer',
    user: alice.userId,
    tenantId: alice.tenantId,
  });
  expect(readExecutionTrace(saved!.metadata.executionTrace)).toEqual(trace);
  const executable = cloudExecutionTools(req, [name], loading.state)[0];
  await service.change(alice, own.id, { action: 'disable', configRevision: own.configRevision });
  await expect(
    executable.invoke({ type: 'tool_call', id: 'late-call', name, args: { city: 'fixture' } }),
  ).rejects.toMatchObject({ code: 'CLOUD_CONNECTION_CHANGED' });
}, 30000);

test('the enabled capability catalog stays bounded and shares metadata space across services', async () => {
  const tools = Array.from({ length: 100 }, (_, index) => ({
    ...tool,
    name: `read_item_${index}`,
    description: '查询数据说明'.repeat(60),
  }));
  jest.mocked(listCloudTools).mockResolvedValue({ tools, complete: true });
  for (const name of ['First service', 'Second service'])
    await service.installHosted(alice, {
      name,
      endpoint: 'https://public.example.com/mcp',
      transport: 'streamable-http',
      authentication: 'anonymous',
    });
  const req = {
    user: { id: alice.userId, tenantId: alice.tenantId },
    body: {},
  } as ServerRequest;
  await prepareCloudTools(req, true);
  const context = cloudCapabilityContext(req);
  const encoded = context.slice(context.indexOf('\n') + 1);
  const catalog = JSON.parse(encoded) as {
    services: Array<{ toolCount: number; tools: Array<{ name: string }> }>;
  };
  expect(Buffer.byteLength(encoded)).toBeLessThanOrEqual(16 * 1024);
  expect(catalog.services).toHaveLength(2);
  for (const source of catalog.services) {
    expect(source.toolCount).toBe(100);
    expect(source.tools.length).toBeGreaterThan(0);
    expect(source.tools.length).toBeLessThan(100);
  }
});
test('empty business MCP selection preserves personal candidates without borrowing another user state', async () => {
  await install();
  const req = (owner: typeof alice) =>
    ({
      user: { id: owner.userId, tenantId: owner.tenantId },
      body: { ephemeralAgent: { mcp: [] } },
    }) as ServerRequest;
  expect((await prepareCloudTools(req(alice), true)).names.size).toBe(1);
  expect((await prepareCloudTools(req(bob), true)).names.size).toBe(0);
});

test('a capability question supplies enabled map metadata to the real model request without matching schemas or calling a remote tool', async () => {
  const maps = [
    { ...tool, name: 'maps_geo', description: '地址转换为经纬度坐标' },
    { ...tool, name: 'maps_text_search', description: '查询地点和周边设施' },
    { ...tool, name: 'maps_direction_driving', description: '驾车路线规划与距离' },
  ];
  jest.mocked(listCloudTools).mockResolvedValue({ tools: maps, complete: true });
  const active = await service.installHosted(alice, {
    name: '高德地图',
    endpoint: 'https://public.example.com/maps',
    transport: 'streamable-http',
    authentication: 'anonymous',
  });
  const disabled = await service.installHosted(alice, {
    name: 'Closed charts',
    endpoint: 'https://public.example.com/charts',
    transport: 'streamable-http',
    authentication: 'anonymous',
  });
  await service.change(alice, disabled.id, {
    action: 'disable',
    configRevision: disabled.configRevision,
  });
  const req = {
    user: { id: alice.userId, tenantId: alice.tenantId },
    body: { conversationId: 'capability-chat', text: '你有哪些能力', ephemeralAgent: { mcp: [] } },
  } as ServerRequest;
  startExecutionTrace(req.body);
  const cloud = await prepareCloudTools(req, true);
  const context = cloudCapabilityContext(req);
  expect(
    executionTrace(req.body)?.events.find((event) => event.phase === 'CAPABILITIES_PREPARED'),
  ).toMatchObject({
    connectionId: active.id,
    executed: false,
  });
  const loading = prepareBusinessToolLoading({
    definitions: cloud.definitions,
    registry: new Map(cloud.definitions.map((definition) => [definition.name, definition])),
    independentTools: cloud.names,
    independentSources: cloud.sources,
    hasDeferredTools: false,
    auditScope: req.body,
  });
  await primeBusinessToolSchemas(loading.state, '你有哪些能力');
  expect(loading.state!.prepared.size).toBe(0);
  const run = await Run.create({
    runId: 'capability-overview',
    tokenCounter: (message) => Math.ceil(JSON.stringify(message).length / 4),
    graphConfig: {
      type: 'standard',
      agents: [
        {
          agentId: 'capability-agent',
          provider: Providers.OPENAI,
          toolDefinitions: loading.definitions,
          toolRegistry: loading.registry,
          instructions: 'Describe currently enabled capabilities.',
          additional_instructions: context,
          clientOptions: { model: 'fixture' },
        },
      ],
    },
    returnContent: true,
    skipCleanup: true,
  });
  const model = new FakeChatModel({ responses: ['Available map capabilities.'] });
  const requests = jest.spyOn(model, '_streamResponseChunks');
  run.Graph!.overrideModel = model;
  const agentContext = run.Graph!.agentContexts.get('capability-agent')!;
  bindBusinessToolLoading(loading.state!, agentContext);
  /** The SDK's test override bypasses its prompt pipe; compose with its real system runnable. */
  const messages = await agentContext.systemRunnable!.invoke([new HumanMessage('你有哪些能力')]);
  await run.processStream(
    { messages },
    {
      configurable: { thread_id: 'capability-chat', req, requestBody: req.body },
      version: 'v2',
      recursionLimit: 4,
    },
  );
  const visible = JSON.stringify(requests.mock.calls[0][0]);
  expect(visible).toContain('高德地图');
  for (const map of maps) expect(visible).toContain(map.name);
  expect(visible).not.toContain('Closed charts');
  expect(visible).not.toContain('https://public.example.com');
  expect(context).not.toContain('inputSchema');
  const saved = finishExecutionTrace(req.body, 'COMPLETED')!;
  expect(saved.events.some((event) => event.connectionId === disabled.id)).toBe(false);
  expect(saved.events.find((event) => event.phase === 'CAPABILITIES_VISIBLE')).toMatchObject({
    connectionId: active.id,
    executed: false,
  });
  expect(saved.events.some((event) => event.executed === true)).toBe(false);
  expect(
    cloudCapabilityContext({ ...req, user: { ...req.user!, id: bob.userId } } as ServerRequest),
  ).toBe('');
}, 30000);

test('native cloud image attachments reach the tool callback without injecting image input into the next text-model round', async () => {
  const png = (
    await sharp({ create: { width: 4, height: 3, channels: 3, background: '#4175c9' } })
      .png()
      .toBuffer()
  ).toString('base64');
  const callTool = jest.fn(async () => {
    cloudWireContext.getStore()?.dispatched();
    return {
      content: [
        { type: 'text', text: 'Fixture chart generated' },
        { type: 'image', mimeType: 'image/png', data: png },
      ],
    };
  });
  (cloudConnection as jest.Mock).mockResolvedValue({
    client: { callTool },
    changed: false,
    close: jest.fn().mockResolvedValue(undefined),
  });
  await install();
  const req = {
    user: { id: alice.userId, tenantId: alice.tenantId },
    body: {
      conversationId: 'fixture-image-chat',
      text: 'Display chart',
      ephemeralAgent: { mcp: [] },
    },
  } as ServerRequest;
  startExecutionTrace(req.body, {
    conversationId: 'fixture-image-chat',
    messageId: 'cloud-image-answer',
    emit: async (update) => {
      for (const event of update.data.events)
        if (event.phase === 'CONFIRMATION_REQUIRED' && event.confirmationId)
          await service.approval(alice, event.confirmationId, true);
    },
  });
  const cloud = await prepareCloudTools(req, true);
  const name = [...cloud.names][0];
  const loading = prepareBusinessToolLoading({
    definitions: cloud.definitions,
    registry: new Map(cloud.definitions.map((def) => [def.name, def])),
    independentTools: cloud.names,
    independentSources: cloud.sources,
    hasDeferredTools: false,
    auditScope: req.body,
  });
  await primeBusinessToolSchemas(loading.state, 'weather');
  const toolEndCallback = jest.fn<ReturnType<ToolEndCallback>, Parameters<ToolEndCallback>>(
    async () => undefined,
  );
  const run = await Run.create({
    runId: 'fixture-cloud-image-loop',
    graphConfig: {
      type: 'standard',
      agents: [
        {
          agentId: 'text-only-fixture',
          provider: Providers.OPENAI,
          toolDefinitions: loading.definitions,
          toolRegistry: loading.registry,
          instructions: 'Fixture only',
          clientOptions: { model: 'text-only-fixture' },
        },
      ],
    },
    customHandlers: createToolExecuteHandlers({
      loadTools: async (names) => ({
        loadedTools: cloudExecutionTools(req, names, loading.state),
        configurable: { req, requestBody: req.body, businessToolLoading: loading.state },
      }),
      toolEndCallback,
    }),
    returnContent: true,
    skipCleanup: true,
  });
  bindBusinessToolLoading(loading.state!, run.Graph!.agentContexts.get('text-only-fixture')!);
  const model = new FakeChatModel({ responses: ['draw', 'Image generated'] });
  const original = model._streamResponseChunks.bind(model);
  let round = 0;
  const requests = jest.spyOn(model, '_streamResponseChunks').mockImplementation(async function* (
    messages,
    options,
    ...rest
  ) {
    Object.assign(model, {
      toolCalls: round++ === 0 ? [{ id: 'cloud-image-call', name, args: { city: 'fixture' } }] : [],
      addedToolCalls: false,
    });
    yield* original(messages, options, ...rest);
  });
  run.Graph!.overrideModel = model;
  await run.processStream(
    { messages: [new HumanMessage('Generate and display the fixture chart')] },
    {
      configurable: { thread_id: 'fixture-image-chat', req, requestBody: req.body },
      version: 'v2',
      recursionLimit: 6,
    },
  );
  expect(requests).toHaveBeenCalledTimes(2);
  expect(callTool).toHaveBeenCalledTimes(1);
  expect(toolEndCallback).toHaveBeenCalledTimes(1);
  const delivered = toolEndCallback.mock.calls[0][0].output;
  if (!delivered || !('artifact' in delivered)) throw new Error('Expected a tool message artifact');
  const artifact = delivered.artifact as {
    content?: object[];
    cloudImages: Array<{ type: string; image_url: { url: string } }>;
  };
  expect(artifact.content).toBeUndefined();
  expect(artifact.cloudImages).toHaveLength(1);
  expect(artifact.cloudImages[0]).toMatchObject({
    type: 'image_url',
    image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) },
  });
  const modelContent = JSON.stringify(requests.mock.calls[1][0].map((message) => message.content));
  expect(modelContent).toContain('Fixture chart generated');
  expect(modelContent).not.toMatch(/data:image|image_url/);
  expect(modelContent).not.toContain(png);
  expect(delivered.content).not.toContain(png);
  const trace = finishExecutionTrace(req.body, 'COMPLETED')!;
  expect(JSON.stringify(trace)).not.toContain(png);
  expect(trace.events.some((event) => event.phase === 'MEDIA')).toBe(true);
}, 30000);
