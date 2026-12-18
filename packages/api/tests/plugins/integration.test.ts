jest.mock('@langchain/mistralai', () => ({}));
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Run, Providers, FakeChatModel } from '@librechat/agents';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { z } from 'zod';
import { createModels } from '@lorehelm/data-schemas';
import { readExecutionTrace, executionTraceSchema } from '@lorehelm/data-provider';
import type { Agent, ExecutionTraceUpdate } from '@lorehelm/data-provider';
import type { LCTool, ToolExecuteResult } from '@librechat/agents';
import { PersonalPluginService, pluginOwner } from '../../src/plugins/service';
import { SkillHubMarket } from '../../src/plugins/market';
import { PluginStorage } from '../../src/plugins/storage';
import { createPluginRouter } from '../../src/plugins/routes';
import { injectPersonalPluginCatalog, handlePersonalPluginCall } from '../../src/plugins/runtime';
import { createToolExecuteHandler, createToolExecuteHandlers } from '../../src/agents/handlers';
import { recordOrchestrationKnowledgeState } from '../../src/agents/orchestration';
import {
  startExecutionTrace,
  executionTrace,
  finishExecutionTrace,
  flushExecutionTrace,
} from '../../src/agents/audit';
import { fixturePackage } from './fixture';
import { health } from '../sandbox/fixtures';

const alice = { tenantId: 'fixture-tenant-a', userId: 'fixture-alice' };
const bob = { tenantId: 'fixture-tenant-a', userId: 'fixture-bob' };
const otherTenant = { tenantId: 'fixture-tenant-b', userId: 'fixture-alice' };
let mongo: MongoMemoryServer;
let root: string;
let service: PersonalPluginService;
beforeAll(async () => {
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  await mongoose.connect(mongo.getUri());
  root = await mkdtemp(path.join(os.tmpdir(), 'lorehelm-plugin-fixture-'));
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage()).transport),
    new PluginStorage(root),
  );
}, 30000);
beforeEach(async () => {
  await service.installations.deleteMany({});
  await service.packages.deleteMany({});
});
afterAll(async () => {
  const port = mongo?.instanceInfo?.port;
  await mongoose.disconnect();
  await mongo?.stop();
  await rm(root, { recursive: true, force: true });
  if (port) {
    const probe = net.createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  }
});
async function installed(owner = alice, version = '1.0.0') {
  const row = await service.install(owner, 'fixture-plugin', version);
  return service.enable(owner, row.id, row.revision, true);
}

test('real Mongo ownership, unique concurrent install, shared immutable bytes and independent enable flags', async () => {
  const records = await Promise.all(
    Array.from({ length: 4 }, () => service.install(alice, 'fixture-plugin', '1.0.0')),
  );
  expect(new Set(records.map((r) => r.id)).size).toBe(1);
  const peer = await service.install(bob, 'fixture-plugin', '1.0.0');
  await service.enable(alice, records[0].id, records[0].revision, true);
  expect((await service.view(bob, peer.id)).enabled).toBe(false);
  expect(await service.packages.countDocuments()).toBe(1);
  await expect(service.enable(bob, records[0].id, 1, true)).rejects.toMatchObject({
    code: 'PLUGIN_NOT_FOUND',
  });
  await expect(service.installation(otherTenant, records[0].id)).rejects.toMatchObject({
    code: 'PLUGIN_NOT_FOUND',
  });
  expect(await service.candidates(bob)).toEqual([]);
});
test('router ignores forged owner fields and never exposes package storage paths', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, {
      tenantId: alice.tenantId,
      user: { id: alice.userId, tenantId: alice.tenantId },
    });
    next();
  });
  app.use(createPluginRouter(service));
  const result = await request(app).post('/installed').send({
    externalId: 'fixture-plugin',
    version: '1.0.0',
    userId: bob.userId,
    tenantId: 'evil',
    owner: bob,
  });
  expect(result.status).toBe(201);
  expect((await service.installations.findOne())!.userId).toBe(alice.userId);
  expect(result.text).not.toMatch(/storageKey|plugin-fixture-|tenantId|userId/);
  expect(
    (await request(app).get('/installed/' + result.body.id + '/skill?version=9.0.0')).status,
  ).toBe(409);
  const document = await request(app).get('/installed/' + result.body.id + '/skill?version=1.0.0');
  expect(document.status).toBe(200);
  expect(document.body.body).toContain('Fixture domain instructions');
  const peer = await service.install(bob, 'fixture-plugin', '1.0.0');
  expect((await request(app).get('/installed/' + peer.id)).status).toBe(404);
  const statuses = await request(app).get('/installed/status?externalIds=fixture-plugin');
  expect(statuses.status).toBe(200);
  expect(statuses.body).toEqual([
    {
      externalId: 'fixture-plugin',
      version: '1.0.0',
      enabled: false,
      runtimeStatus: 'INSTRUCTIONS_READY',
    },
  ]);
  expect(await service.summaries(otherTenant, ['fixture-plugin'])).toEqual([]);
  expect(
    (
      await request(app)
        .delete('/installed/' + peer.id)
        .send({ revision: peer.revision })
    ).status,
  ).toBe(404);
  expect(pluginOwner({ user: { id: 'shared-assistant-executor', tenantId: 'tenant' } })).toEqual({
    tenantId: 'tenant',
    userId: 'shared-assistant-executor',
  });
});
test('personal pagination and local catalog search retain older enabled installations without owner leakage', async () => {
  const target = await installed();
  const original = await service.package((await service.installation(alice, target.id)).packageId);
  for (let i = 0; i < 21; i++) {
    const { _id: _packageId, createdAt: _createdAt, updatedAt: _updatedAt, ...fields } = original;
    const pack = await service.packages.create({
      ...fields,
      externalId: 'fixture-extra-' + i,
      name: 'Extra fixture ' + i,
      description: 'Pagination fixture',
      storageKey: original.digest,
    });
    await service.installations.create({
      ...alice,
      source: 'skillhub',
      externalId: pack.externalId,
      packageId: String(pack._id),
      version: pack.version,
      enabled: true,
      revision: 1,
      installationStatus: 'INSTALLED',
      runtimeStatus: 'INSTRUCTIONS_READY',
    });
  }
  expect((await service.list(alice)).total).toBe(22);
  expect((await service.list(alice)).installations).toHaveLength(20);
  expect((await service.list(alice, false, 2)).installations.map((row) => row.id)).toContain(
    target.id,
  );
  expect((await service.lookup(alice, 'fixture-plugin'))!.id).toBe(target.id);
  expect(await service.lookup(bob, 'fixture-plugin')).toBeNull();
  expect((await service.catalog(alice, 'Pagination fixture', 1, 20)).hasMore).toBe(true);
  expect((await service.catalog(bob, '', 1, 20)).items).toEqual([]);
  const scope = {};
  startExecutionTrace(scope, {
    requestId: 'fixture-pagination',
    conversationId: 'fixture-conversation',
  });
  await injectPersonalPluginCatalog({
    service,
    req: { tenantId: alice.tenantId, user: { id: alice.userId } },
    scope,
    agent: { additional_instructions: '' } as Agent,
    toolDefinitions: [],
    contextWindowTokens: 16000,
  });
  const found = await handlePersonalPluginCall({
    service,
    req: { tenantId: alice.tenantId, user: { id: alice.userId } },
    scope,
    tc: {
      id: 'lookup-old',
      name: 'skill',
      args: {
        skillName: 'plugin:catalog',
        args: JSON.stringify({ query: original.name, page: 1 }),
      },
    },
  });
  expect(
    JSON.parse(found.content!).items.map((row: { reference: string }) => row.reference),
  ).toContain('plugin:' + target.id);
  const activated = await handlePersonalPluginCall({
    service,
    req: { tenantId: alice.tenantId, user: { id: alice.userId } },
    scope,
    tc: { id: 'activate-old', name: 'skill', args: { skillName: 'plugin:' + target.id } },
  });
  expect(activated.status).toBe('success');
  expect(JSON.stringify(activated.injectedMessages)).toContain('Fixture domain instructions');
});
test('failed update and immutable-version drift retain the exact previous installation; uninstall keeps shared package', async () => {
  const old = await installed();
  const peer = await service.install(bob, 'fixture-plugin', '1.0.0');
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage('2.0.0')).transport),
    new PluginStorage(root),
  );
  await expect(service.update(alice, old.id, old.revision, '9.0.0')).rejects.toMatchObject({
    code: 'VERSION_NOT_LISTED',
  });
  expect((await service.view(alice, old.id)).digest).toBe(old.digest);
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage('1.0.0', true)).transport),
    new PluginStorage(root),
  );
  await expect(service.update(alice, old.id, old.revision, '1.0.0')).rejects.toMatchObject({
    code: 'VERSION_CONTENT_CHANGED',
  });
  expect((await service.view(alice, old.id)).version).toBe('1.0.0');
  await service.uninstall(alice, old.id, old.revision);
  expect((await service.view(bob, peer.id)).version).toBe('1.0.0');
  expect(await service.packages.countDocuments()).toBe(1);
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage()).transport),
    new PluginStorage(root),
  );
});
test('real host tool dispatcher loads verified local SKILL.md and reference; pins update snapshot; disable revokes reads', async () => {
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage()).transport),
    new PluginStorage(root),
  );
  const installation = await installed();
  const req = {
    user: { id: alice.userId, tenantId: alice.tenantId },
    tenantId: alice.tenantId,
    body: {},
  };
  startExecutionTrace(req.body);
  const agent = {
    id: 'shared-assistant',
    author: bob.userId,
    additional_instructions: 'Agent Orchestration remains independent.',
  } as Agent;
  const registry = new Map<string, LCTool>();
  const definitions = await injectPersonalPluginCatalog({
    service,
    req,
    scope: req.body,
    agent,
    toolDefinitions: [],
    toolRegistry: registry,
    contextWindowTokens: 32000,
  });
  expect(definitions.map((d) => d.name)).toEqual(expect.arrayContaining(['skill', 'read_file']));
  expect(definitions.map((d) => d.name)).not.toContain('bash_tool');
  expect(agent.additional_instructions).not.toContain('Use the reference to structure');
  const handler = createToolExecuteHandler({
    personalPlugins: service,
    loadTools: async () => ({ loadedTools: [], configurable: { req } }),
  });
  const dispatch = (id: string, name: string, args: object) =>
    new Promise<ToolExecuteResult[]>((resolve, reject) => {
      void handler.handle('on_tool_execute', {
        toolCalls: [{ id, name, args }],
        configurable: { req, requestBody: req.body },
        resolve,
        reject,
      });
    });
  const target = 'plugin:' + installation.id;
  const environment = jest.spyOn(service, 'backendHealth').mockResolvedValue(health);
  const result = await dispatch('activate', 'skill', { skillName: target });
  environment.mockRestore();
  expect(result[0].status).toBe('success');
  expect(result[0].content).toContain('docx=1.2.0');
  expect(result[0].content).toContain('/usr/bin/libreoffice');
  expect(result[0].injectedMessages?.[0].content).toContain('Fixture domain instructions');
  expect(result[0].injectedMessages?.[0].content).toContain(
    "The user's instructions take precedence",
  );
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage('2.0.0')).transport),
    new PluginStorage(root),
  );
  const updated = await service.update(alice, installation.id, installation.revision, '2.0.0');
  expect(
    (await dispatch('reference', 'read_file', { path: target + '/references/method.md' }))[0]
      .content,
  ).toContain('1.0.0');
  expect(
    (
      await dispatch('custom-reference', 'read_file', {
        path: target + '/elements-of-style/composition.md',
        start_line: 1,
        end_line: 3,
      })
    )[0].content,
  ).toContain('Fixture custom reference folder. 1.0.0');
  const page = (
    await dispatch('reference-page', 'read_file', {
      path: target + '/elements-of-style/composition.md',
      start_line: 110,
      end_line: 115,
    })
  )[0];
  expect(page.content).toContain('lines 110-115 of 151');
  expect(page.content).toContain('Line 110:');
  expect(page.content).not.toContain('Line 109:');
  expect(page.content).not.toContain('Line 116:');
  expect(
    (
      await dispatch('reference-page', 'read_file', {
        path: target + '/elements-of-style/composition.md',
        start_line: 120,
        end_line: 125,
      })
    )[0].errorMessage,
  ).toBe('PLUGIN_CALL_ID_REUSED');
  expect(
    (
      await dispatch('invalid-page', 'read_file', {
        path: target + '/elements-of-style/composition.md',
        start_line: 0,
      })
    )[0].errorMessage,
  ).toBe('PLUGIN_RESOURCE_RANGE_INVALID');
  expect(
    (await dispatch('host-file', 'read_file', { path: target + '/.env' }))[0].errorMessage,
  ).toBe('PLUGIN_RESOURCE_NOT_READABLE');
  expect(
    (await dispatch('escape', 'read_file', { path: target + '/references/../../private' }))[0]
      .status,
  ).toBe('error');
  await service.enable(alice, updated.id, updated.revision, false);
  expect(
    (await dispatch('after-disable', 'read_file', { path: target + '/references/method.md' }))[0]
      .errorMessage,
  ).toBe('PLUGIN_DISABLED');
  expect((await dispatch('activate', 'skill', { skillName: target }))[0].errorMessage).toBe(
    'PLUGIN_DISABLED',
  );
  const trace = executionTrace(req.body)!;
  expect(trace.events.filter((e) => e.id === 'plugin:activate:ACTIVATION')).toHaveLength(1);
  expect(trace.events.filter((e) => e.plugin?.stage === 'EXECUTION' && e.executed)).toHaveLength(0);
  expect(JSON.stringify(trace)).not.toContain(root);
  const peerReq = { user: { id: bob.userId, tenantId: bob.tenantId }, body: {} };
  await injectPersonalPluginCatalog({
    service,
    req: peerReq,
    scope: peerReq.body,
    agent: {} as Agent,
    toolDefinitions: [],
    contextWindowTokens: 32000,
  });
  expect(await service.candidates(bob)).toEqual([]);
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage()).transport),
    new PluginStorage(root),
  );
});
test('a new request distinguishes a disabled own installation without exposing foreign installations', async () => {
  const row = await installed();
  await service.enable(alice, row.id, row.revision, false);
  for (const [owner, expected] of [
    [alice, 'PLUGIN_DISABLED'],
    [bob, 'PLUGIN_NOT_FOUND'],
    [otherTenant, 'PLUGIN_NOT_FOUND'],
  ] as const) {
    const req = { user: { id: owner.userId, tenantId: owner.tenantId }, body: {} };
    startExecutionTrace(req.body, { requestId: owner.tenantId + owner.userId });
    const definitions = await injectPersonalPluginCatalog({
      service,
      req,
      scope: req.body,
      agent: {} as Agent,
      toolDefinitions: [],
      contextWindowTokens: 32000,
    });
    expect(definitions).toEqual([]);
    const result = await handlePersonalPluginCall({
      service,
      req,
      scope: req.body,
      tc: { id: 'disabled-request', name: 'skill', args: { skillName: 'plugin:' + row.id } },
    });
    expect(result.errorMessage).toBe(expected);
    expect(result.injectedMessages).toBeUndefined();
    const events = executionTrace(req.body)!.events;
    expect(events.find((event) => event.plugin?.stage === 'ACTIVATION')?.plugin?.reason).toBe(
      expected,
    );
    expect(events.some((event) => event.executed)).toBe(false);
  }
});
test('script instructions load independently; only an actual execution request records an execution block', async () => {
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage('1.0.0', true)).transport),
    new PluginStorage(root),
  );
  const installation = await installed();
  const req = { user: { id: alice.userId, tenantId: alice.tenantId }, body: {} };
  startExecutionTrace(req.body);
  await injectPersonalPluginCatalog({
    service,
    req,
    scope: req.body,
    agent: {} as Agent,
    toolDefinitions: [],
    contextWindowTokens: 32000,
  });
  const handler = createToolExecuteHandler({
    personalPlugins: service,
    loadTools: async () => ({ loadedTools: [], configurable: { req } }),
  });
  const results = await new Promise<ToolExecuteResult[]>((resolve, reject) => {
    void handler.handle('on_tool_execute', {
      toolCalls: [
        { id: 'blocked', name: 'skill', args: { skillName: 'plugin:' + installation.id } },
      ],
      configurable: { req },
      resolve,
      reject,
    });
  });
  expect(results[0].status).toBe('success');
  expect(results[0].injectedMessages?.[0].content).toContain('Fixture domain instructions');
  expect(
    executionTrace(req.body)!.events.some((event) => event.plugin?.stage === 'EXECUTION'),
  ).toBe(false);
  const rejected = await handlePersonalPluginCall({
    service,
    req,
    scope: req.body,
    tc: {
      id: 'execute-blocked',
      name: 'execute_skill',
      args: { skillName: 'plugin:' + installation.id, code: 'print(1)' },
    },
  });
  expect(rejected.status).toBe('error');
  expect(rejected.errorMessage).toBe('EXECUTION_BACKEND_UNVERIFIED');
  expect(
    executionTrace(req.body)!
      .events.filter((e) => e.plugin)
      .map((e) => [e.plugin!.stage, e.status]),
  ).toEqual([
    ['CANDIDATE', 'DISCOVERED'],
    ['SELECTION', 'DISCOVERED'],
    ['ACTIVATION', 'SUCCESS_WITH_DATA'],
    ['EXECUTION', 'BLOCKED'],
  ]);
});
test('parallel same-name personal packages retain call identity; cancellation cannot become a late success', async () => {
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage()).transport),
    new PluginStorage(root),
  );
  const first = await installed();
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage('1.0.0', false, 'second-plugin')).transport),
    new PluginStorage(root),
  );
  const secondDraft = await service.install(alice, 'second-plugin', '1.0.0');
  const second = await service.enable(alice, secondDraft.id, secondDraft.revision, true);
  const req = { user: { id: alice.userId, tenantId: alice.tenantId }, body: {} };
  startExecutionTrace(req.body);
  await injectPersonalPluginCatalog({
    service,
    req,
    scope: req.body,
    agent: {} as Agent,
    toolDefinitions: [],
    contextWindowTokens: 32000,
  });
  const controller = new AbortController();
  const handler = createToolExecuteHandler({
    personalPlugins: service,
    personalPluginSignal: controller.signal,
    loadTools: async () => ({ loadedTools: [], configurable: { req } }),
  });
  const invoke = (calls: Array<{ id: string; name: string; args: object }>) =>
    new Promise<ToolExecuteResult[]>((resolve, reject) => {
      void handler.handle('on_tool_execute', {
        toolCalls: calls,
        configurable: { req },
        resolve,
        reject,
      });
    });
  const calls = [first, second].map((row, index) => ({
    id: 'parallel-' + index,
    name: 'skill',
    args: { skillName: 'plugin:' + row.id },
  }));
  const listing = await invoke([
    {
      id: 'catalog-call',
      name: 'skill',
      args: { skillName: 'plugin:catalog', args: JSON.stringify({ query: 'Fixture', page: 1 }) },
    },
  ]);
  expect(JSON.parse(String(listing[0].content)).items).toHaveLength(2);
  expect(
    executionTrace(req.body)!
      .events.filter((e) => e.toolCallId === 'catalog-call')
      .every((e) => !e.plugin || e.plugin.stage === 'CANDIDATE'),
  ).toBe(true);
  expect((await invoke(calls)).map((r) => r.status)).toEqual(['success', 'success']);
  expect(
    (
      await invoke([
        { id: 'parallel-0', name: 'skill', args: { skillName: 'plugin:' + second.id } },
      ])
    )[0].errorMessage,
  ).toBe('PLUGIN_CALL_ID_REUSED');
  expect(
    executionTrace(req.body)!.events.find((e) => e.id === 'plugin:parallel-0:SELECTION')!.plugin!
      .installationId,
  ).toBe(first.id);
  const events = executionTrace(req.body)!.events.filter((e) => e.plugin?.stage === 'ACTIVATION');
  expect(events.map((e) => [e.toolCallId, e.plugin!.installationId])).toEqual(
    expect.arrayContaining([
      ['parallel-0', first.id],
      ['parallel-1', second.id],
    ]),
  );
  controller.abort();
  const cancelled = [
    {
      id: 'cancelled',
      name: 'read_file',
      args: { path: 'plugin:' + first.id + '/references/method.md' },
    },
  ];
  expect((await invoke(cancelled))[0].errorMessage).toBe('PLUGIN_CANCELLED');
  expect((await invoke(cancelled))[0].errorMessage).toBe('PLUGIN_CANCELLED');
  expect(
    executionTrace(req.body)!.events.filter(
      (e) => e.type === 'PLUGIN' && e.toolCallId === 'cancelled',
    ),
  ).toEqual([
    expect.objectContaining({
      status: 'BLOCKED',
      plugin: expect.objectContaining({ reason: 'PLUGIN_CANCELLED' }),
    }),
  ]);
});
test('market failure is contained at catalog injection and cannot break an ordinary agent', async () => {
  const req = { user: { id: alice.userId, tenantId: alice.tenantId }, body: {} };
  startExecutionTrace(req.body);
  const defs: LCTool[] = [
    {
      name: 'existing_tool',
      description: 'Existing permission-bounded tool',
      parameters: { type: 'object', properties: {} },
    },
  ];
  const agent = { additional_instructions: 'Agent Orchestration fixture instructions' } as Agent;
  const candidateLookup = jest
    .spyOn(service, 'candidates')
    .mockRejectedValueOnce(new Error('fixture service unavailable'));
  expect(
    await injectPersonalPluginCatalog({
      service,
      req,
      scope: req.body,
      agent,
      toolDefinitions: defs,
      contextWindowTokens: 32000,
    }),
  ).toBe(defs);
  expect(agent.additional_instructions).toBe('Agent Orchestration fixture instructions');
  expect(executionTrace(req.body)!.events.at(-1)).toMatchObject({
    type: 'PLUGIN',
    status: 'FAILED',
  });
  candidateLookup.mockRestore();
});
test('cancelled tool dispatch still records model selection and a terminal rejection before loading', async () => {
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage()).transport),
    new PluginStorage(root),
  );
  const installation = await installed();
  const req = { user: { id: alice.userId, tenantId: alice.tenantId }, body: {} };
  startExecutionTrace(req.body);
  await injectPersonalPluginCatalog({
    service,
    req,
    scope: req.body,
    agent: {} as Agent,
    toolDefinitions: [],
    contextWindowTokens: 32000,
  });
  const controller = new AbortController();
  controller.abort();
  const handler = createToolExecuteHandler({
    personalPlugins: service,
    personalPluginScope: req.body,
    personalPluginSignal: controller.signal,
    loadTools: async () => {
      controller.signal.throwIfAborted();
      return { loadedTools: [] };
    },
  });
  const tc = {
    id: 'cancel-before-load',
    name: 'skill',
    args: { skillName: 'plugin:' + installation.id },
  };
  await expect(
    new Promise((resolve, reject) => {
      void handler.handle('on_tool_execute', { toolCalls: [tc], resolve, reject });
    }),
  ).rejects.toBeDefined();
  expect(
    executionTrace(req.body)!
      .events.filter((e) => e.plugin && e.toolCallId === tc.id)
      .map((e) => [e.plugin!.stage, e.status]),
  ).toEqual([
    ['SELECTION', 'DISCOVERED'],
    ['ACTIVATION', 'BLOCKED'],
  ]);
  expect((await handlePersonalPluginCall({ service, req, scope: req.body, tc })).errorMessage).toBe(
    'PLUGIN_CANCELLED',
  );
});
test('RAG failure preserves the real SDK plugin loop, durable trace and installation ownership boundaries', async () => {
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage()).transport),
    new PluginStorage(root),
  );
  const installation = await installed();
  const updates: ExecutionTraceUpdate[] = [];
  const req = { user: { id: alice.userId, tenantId: alice.tenantId }, body: {} };
  startExecutionTrace(req.body, {
    conversationId: 'fixture-chat',
    messageId: 'fixture-answer',
    emit: (update) => {
      updates.push(update);
    },
  });
  recordOrchestrationKnowledgeState({
    scope: req.body,
    knowledgePlan: { mode: 'RETRIEVE', query: 'Fixture documentary evidence' },
    knowledge: { reasonCode: 'RETRIEVAL_FAILED', performed: true, latencyMs: 15 },
    admittedSourceCount: 0,
  });
  const agent = {
    id: 'fixture-main',
    additional_instructions: 'Agent Orchestration fixture context.',
  } as Agent;
  const authorizedTool = new DynamicStructuredTool({
    name: 'authorized_fixture_data',
    description: 'Authorized fixture data',
    schema: z.object({}),
    func: async () => 'Fixture data: 42',
  });
  const registry = new Map<string, LCTool>();
  const definitions = await injectPersonalPluginCatalog({
    service,
    req,
    scope: req.body,
    agent,
    toolDefinitions: [
      {
        name: authorizedTool.name,
        description: authorizedTool.description,
        parameters: { type: 'object', properties: {} },
      },
    ],
    toolRegistry: registry,
    contextWindowTokens: 32000,
  });
  const run = await Run.create({
    runId: 'fixture-plugin-loop',
    graphConfig: {
      type: 'standard',
      agents: [
        {
          agentId: 'fixture-main',
          provider: Providers.OPENAI,
          toolDefinitions: definitions,
          toolRegistry: registry,
          instructions: 'Use only fixture tools.',
          additional_instructions: agent.additional_instructions,
          clientOptions: { model: 'fixture' },
        },
      ],
    },
    customHandlers: createToolExecuteHandlers({
      personalPlugins: service,
      loadTools: async (names) => ({
        loadedTools: names.includes(authorizedTool.name) ? [authorizedTool] : [],
        configurable: { req, requestBody: req.body },
      }),
    }),
    returnContent: true,
    skipCleanup: true,
  });
  const model = new FakeChatModel({ responses: ['data', 'activate', 'reference', 'done'] });
  const original = model._streamResponseChunks.bind(model);
  let round = 0;
  const calls = [
    { id: 'business-call', name: authorizedTool.name, args: {} },
    { id: 'plugin-call', name: 'skill', args: { skillName: 'plugin:' + installation.id } },
    {
      id: 'ref-call',
      name: 'read_file',
      args: { path: 'plugin:' + installation.id + '/references/method.md' },
    },
  ];
  const requests = jest.spyOn(model, '_streamResponseChunks').mockImplementation(async function* (
    messages,
    options,
    ...rest
  ) {
    const call = calls[round++];
    Object.assign(model, { toolCalls: call ? [call] : [], addedToolCalls: false });
    yield* original(messages, options, ...rest);
  });
  run.Graph!.overrideModel = model;
  await run.processStream(
    { messages: [new HumanMessage('Use the fixture data and personal method.')] },
    {
      configurable: { thread_id: 'fixture-chat', req, requestBody: req.body },
      version: 'v2',
      recursionLimit: 10,
    },
  );
  expect(requests).toHaveBeenCalledTimes(4);
  const last = JSON.stringify(requests.mock.calls[3][0]);
  expect(last).toContain('Fixture domain instructions');
  expect(last).toContain('Fixture reference');
  expect(last).toContain('Fixture data: 42');
  const trace = finishExecutionTrace(req.body, 'COMPLETED')!;
  await flushExecutionTrace(req.body);
  expect(trace.events.filter((e) => e.plugin?.stage === 'ACTIVATION')).toEqual([
    expect.objectContaining({ status: 'SUCCESS_WITH_DATA', toolCallId: 'plugin-call' }),
  ]);
  expect(updates.some((update) => update.data.events.some((e) => e.type === 'PLUGIN'))).toBe(true);
  const models = createModels(mongoose);
  await models.Message.collection.insertOne({
    messageId: 'fixture-answer',
    tenantId: alice.tenantId,
    user: alice.userId,
    metadata: { executionTrace: trace },
  });
  const saved = await models.Message.collection.findOne({
    messageId: 'fixture-answer',
    tenantId: alice.tenantId,
    user: alice.userId,
  });
  const validation = executionTraceSchema.safeParse(saved!.metadata.executionTrace);
  expect(validation.success).toBe(true);
  const restored = readExecutionTrace(saved!.metadata.executionTrace);
  expect(restored!.events.filter((e) => e.type === 'PLUGIN')).toEqual(
    trace.events.filter((e) => e.type === 'PLUGIN'),
  );
  expect(restored!.conversationId).toBe('fixture-chat');
  expect(restored!.status).toBe('COMPLETED');
  expect(restored!.events.find((event) => event.id === 'orchestration:knowledge')).toMatchObject({
    status: 'FAILED',
    facts: expect.arrayContaining([{ key: 'reason', value: 'RETRIEVAL_FAILED' }]),
  });
  await service.enable(alice, installation.id, installation.revision, false);
  for (const [owner, reason] of [
    [alice, 'PLUGIN_DISABLED'],
    [bob, 'PLUGIN_NOT_FOUND'],
    [otherTenant, 'PLUGIN_NOT_FOUND'],
  ] as const) {
    const deniedReq = { user: { id: owner.userId, tenantId: owner.tenantId }, body: {} };
    startExecutionTrace(deniedReq.body);
    recordOrchestrationKnowledgeState({
      scope: deniedReq.body,
      knowledgePlan: { mode: 'RETRIEVE', query: 'Fixture documentary evidence' },
      knowledge: { reasonCode: 'RETRIEVAL_FAILED', performed: true, latencyMs: 15 },
      admittedSourceCount: 0,
    });
    expect(
      await injectPersonalPluginCatalog({
        service,
        req: deniedReq,
        scope: deniedReq.body,
        agent: {} as Agent,
        toolDefinitions: [],
        contextWindowTokens: 32000,
      }),
    ).toEqual([]);
    const rejected = await handlePersonalPluginCall({
      service,
      req: deniedReq,
      scope: deniedReq.body,
      tc: {
        id: 'denied-after-rag',
        name: 'skill',
        args: { skillName: 'plugin:' + installation.id },
      },
    });
    expect(rejected.errorMessage).toBe(reason);
    expect(rejected.injectedMessages).toBeUndefined();
    expect(executionTrace(deniedReq.body)!.events.some((event) => event.executed)).toBe(false);
  }
}, 30000);
