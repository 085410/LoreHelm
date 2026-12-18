jest.mock('@langchain/mistralai', () => ({}));
import mongoose from 'mongoose';
import express from 'express';
import compression from 'compression';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createMethods,
  createModels,
  createDatasetModel,
  tenantStorage,
  runAsSystem,
} from '@lorehelm/data-schemas';
import type { IAgent, IUser, IMessage } from '@lorehelm/data-schemas';
import type { IntegrationCredential, IntegrationRun } from '@lorehelm/data-provider';
import {
  PermissionBits,
  Permissions,
  PermissionTypes,
  PrincipalType,
  ResourceType,
} from '@lorehelm/data-provider';
import type { Request } from 'express';
import type { Server } from 'node:http';
import type { NativeExecution } from '../../src/integrations/native';
import { createIntegrationService } from '../../src/integrations/service';
import { createIntegrationAgentPolicy } from '../../src/integrations/agents';
import { withOfficialAgentEditors } from '../../src/agents/inventory';
import { createIntegrationRouter } from '../../src/integrations/routes';
import { IntegrationError } from '../../src/integrations/errors';
import { getResultTablePage } from '../../src/agents/dataset';
import { projectContent, visibleText, streamText } from '../../src/integrations/content';
import { stopFixtureMongo } from '../fixtures/providers';
jest.setTimeout(30000);
let mongo: MongoMemoryServer;
let db: ReturnType<typeof createMethods>;
let service: ReturnType<typeof createIntegrationService>;
const tenant = 'integration-fixture',
  userId = new mongoose.Types.ObjectId().toString(),
  otherId = new mongoose.Types.ObjectId().toString();
const user = {
  id: userId,
  _id: new mongoose.Types.ObjectId(userId),
  tenantId: tenant,
  name: 'Publisher',
  role: 'USER',
} as IUser;
const agent = {
  id: 'agent_rateweave-test',
  configVersion: 1,
  name: '湖南测试智能体',
  workflowRequired: false,
  provider: 'openAI',
  model: 'fixture',
  skills_enabled: false,
} as IAgent;
let version = 1,
  disabled = false,
  calls = 0;
let held: Promise<void> | undefined;
let credential: IntegrationCredential;
let executionTimezone: string | undefined;
const req = () => ({ user, headers: {} }) as Request;
const within = <T>(fn: () => Promise<T>, tenantId = tenant) =>
  tenantStorage.run({ tenantId, userId }, fn);
const input = (message = '长沙天气', requestId = randomUUID(), sessionId?: string) => ({
  externalUserId: 'external-A',
  message,
  requestId,
  sessionId,
});
async function execute(value: NativeExecution): Promise<IMessage> {
  calls++;
  executionTimezone = value.timezone;
  await value.guard();
  await value.progress('可见回答');
  if (held)
    await Promise.race([
      held,
      new Promise<void>((_resolve, reject) =>
        value.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
      ),
    ]);
  await value.guard();
  const tableId = randomUUID();
  if (value.message === 'dataset')
    await createDatasetModel(mongoose).create({
      id: tableId,
      tenantId: tenant,
      user: userId,
      conversationId: value.conversationId,
      messageId: value.responseMessageId,
      title: 'Synthetic dataset regression',
      columns: ['sequence'],
      rows: Array.from({ length: 100 }, (_, index) => [index]),
      rowCount: 100,
    });
  const message = await db.saveMessage(
    { userId },
    {
      messageId: value.responseMessageId,
      conversationId: value.conversationId,
      parentMessageId: value.inputMessageId,
      isCreatedByUser: false,
      sender: 'LoreHelm',
      text: '可见回答',
      content: [
        { type: 'thinking', think: 'HIDDEN_SECRET' },
        { type: 'text', text: '可见回答\n\n|指标|值|\n|---|---|\n|PM₂.₅|12|' },
      ],
      endpoint: 'agents',
      metadata: {
        resultTables: value.message.startsWith('dataset')
          ? [{ id: tableId, title: 'Synthetic dataset regression', rowCount: 100 }]
          : [],
      },
    },
  );
  if (!message) throw new Error('NOT_SAVED');
  return message;
}
async function identity(key = credential.apiKey) {
  const request = req();
  request.headers.authorization = `Bearer ${key}`;
  return service.authenticate(request, credential.channel.id);
}
async function wait(run: IntegrationRun) {
  for (let n = 0; n < 200; n++) {
    const value = await service.models.Run.findOne({ id: run.id }).lean();
    if (value && !['pending', 'running'].includes(value.status)) return service.publicRun(value);
    await delay(10);
  }
  throw new Error('TIMEOUT');
}
beforeAll(async () => {
  process.env.MEILI_HOST = '';
  process.env.MEILI_MASTER_KEY = '';
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
    instance: { dbName: 'integrations_fixture' },
  });
  await mongoose.connect(mongo.getUri(), { autoIndex: false, autoCreate: false });
  createModels(mongoose);
  db = createMethods(mongoose);
});
beforeEach(async () => {
  version = 1;
  disabled = false;
  calls = 0;
  executionTimezone = undefined;
  held = undefined;
  service = createIntegrationService({
    mongoose,
    history: db,
    listEligibleAgents: async () => [],
    authorize: async () => {
      if (disabled) throw new IntegrationError('INTEGRATION_AGENT_FORBIDDEN', 403, 'Forbidden');
      return { ...agent, configVersion: version } as IAgent;
    },
    resolveUser: async () => user,
    execute,
    cancel: async () => {},
    files: async () => [],
    table: async (user, conversationId, messageId, id, offset) =>
      getResultTablePage({ tenantId: tenant, user, conversationId, messageId, id, offset }),
    timeoutMs: 3000,
  });
  await service.ready;
  await runAsSystem(async () => {
    for (const name of [
      'Conversation',
      'Message',
      'IntegrationChannel',
      'IntegrationSession',
      'IntegrationRun',
      'IntegrationEvent',
    ])
      await mongoose.models[name].deleteMany({});
  });
  credential = await within(() =>
    service.create(req(), {
      name: '第三方数字人',
      agentId: agent.id,
      requestsPerMinute: 20,
      maxConcurrent: 2,
    }),
  );
});
afterEach(async () => service.close());
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

test('legacy channels use Beijing time and updates preserve explicit timezones and UTC timestamps', async () =>
  within(async () => {
    const id = credential.channel.id;
    expect(credential.channel.timezone).toBe('Asia/Shanghai');
    await service.models.Channel.updateOne({ id, tenantId: tenant }, { $unset: { timezone: 1 } });
    const initial = await wait(await service.start(req(), await identity(), input()));
    expect(initial.status).toBe('done');
    expect(executionTimezone).toBe('Asia/Shanghai');

    const settings = {
      name: credential.channel.name,
      agentId: agent.id,
      requestsPerMinute: 20,
      maxConcurrent: 2,
    };
    const changed = await service.configure(req(), id, {
      ...settings,
      timezone: 'America/New_York',
    });
    expect(changed.channel.timezone).toBe('America/New_York');
    expect((await service.configure(req(), id, settings)).channel.timezone).toBe(
      'America/New_York',
    );
    const updated = await wait(await service.start(req(), await identity(), input()));
    expect(updated.status).toBe('done');
    expect(executionTimezone).toBe('America/New_York');
    expect(updated.createdAt).toMatch(/Z$/);
    expect(updated.completedAt).toMatch(/Z$/);
  }));

test('API publication and the picker require the creator, including official copies with active tenant access', async () => {
  const creator = new mongoose.Types.ObjectId(userId);
  const another = new mongoose.Types.ObjectId(otherId);
  const catalogId = new mongoose.Types.ObjectId();
  const entitlementId = new mongoose.Types.ObjectId();
  const owned = { _id: new mongoose.Types.ObjectId(), id: 'agent_owned', author: creator };
  const shared = { _id: new mongoose.Types.ObjectId(), id: 'agent_shared', author: another };
  const workflow = {
    _id: new mongoose.Types.ObjectId(),
    id: 'agent_workflow',
    author: creator,
    workflowRequired: true,
  };
  const official = {
    _id: new mongoose.Types.ObjectId(),
    id: 'agent_official',
    sourceType: 'PLATFORM_MANAGED',
    catalogId,
    entitlementId,
  };
  const noView = { _id: new mongoose.Types.ObjectId(), id: 'agent_no_view', author: creator };
  const foreign = { _id: new mongoose.Types.ObjectId(), id: 'agent_foreign', author: creator };
  await mongoose.models.Role.collection.insertOne({
    name: user.role,
    permissions: { [PermissionTypes.AGENTS]: { [Permissions.USE]: true } },
  });
  await mongoose.models.AgentCatalog.collection.insertOne({
    _id: catalogId,
    status: 'ACTIVE',
    createdBy: creator,
    updatedBy: another,
  });
  await mongoose.models.TenantAgentEntitlement.collection.insertOne({
    _id: entitlementId,
    tenantId: tenant,
    catalogId,
    provisionedAgentId: official._id,
    status: 'ACTIVE',
    createdBy: another,
    updatedBy: another,
  });
  await mongoose.models.Agent.collection.insertMany([
    ...[owned, shared, workflow, official, noView].map((row) => ({
      ...row,
      tenantId: tenant,
      name: row.id,
    })),
    { ...foreign, tenantId: 'other-tenant' },
  ]);
  const grant = (
    resourceId: mongoose.Types.ObjectId,
    principalId: mongoose.Types.ObjectId,
    permBits: number,
  ) => ({
    tenantId: tenant,
    resourceId,
    resourceType: ResourceType.AGENT,
    principalId,
    principalType: PrincipalType.USER,
    permBits,
  });
  await mongoose.models.AclEntry.collection.insertMany([
    grant(owned._id, creator, PermissionBits.VIEW),
    grant(official._id, creator, PermissionBits.VIEW),
    grant(official._id, another, PermissionBits.VIEW | PermissionBits.SHARE),
    grant(workflow._id, creator, PermissionBits.VIEW),
    grant(shared._id, creator, PermissionBits.VIEW | PermissionBits.SHARE),
  ]);
  const policy = createIntegrationAgentPolicy(mongoose, db);
  await within(async () => {
    expect(await policy.list(req())).toEqual([
      { id: noView.id, name: noView.id },
      { id: official.id, name: official.id },
      { id: owned.id, name: owned.id },
    ]);
    for (const allowed of [owned, official, noView])
      await expect(policy.authorize(req(), allowed.id)).resolves.toMatchObject({ id: allowed.id });
    for (const denied of [shared, workflow, foreign])
      await expect(policy.authorize(req(), denied.id)).rejects.toMatchObject({ status: 403 });
    const other = { user: { ...user, id: otherId }, headers: {} } as Request;
    await expect(policy.authorize(other, official.id)).rejects.toMatchObject({ status: 403 });
    expect(await withOfficialAgentEditors(mongoose, [official], userId)).toEqual([
      expect.objectContaining({ officialEditorCatalogId: String(catalogId) }),
    ]);
    const [readOnly] = await withOfficialAgentEditors(mongoose, [official], otherId);
    expect(readOnly).not.toHaveProperty('catalogId');
    expect(readOnly).not.toHaveProperty('officialEditorCatalogId');
    await mongoose.models.TenantAgentEntitlement.updateOne(
      { _id: entitlementId },
      { status: 'DISABLED' },
    );
    await expect(policy.authorize(req(), official.id)).rejects.toMatchObject({ status: 403 });
    expect(await policy.list(req())).toEqual([
      { id: noView.id, name: noView.id },
      { id: owned.id, name: owned.id },
    ]);
  });
});

test('keys are hashed; management is owner and tenant scoped; no keys in listings', async () =>
  within(async () => {
    const stored = await service.models.Channel.findOne({ id: credential.channel.id })
      .select('+keyHash')
      .lean();
    expect(stored?.keyHash).not.toContain('rc_pub_');
    expect(JSON.stringify(await service.list(req()))).not.toContain(credential.apiKey);
    const other = { user: { ...user, id: otherId }, headers: {} } as Request;
    expect((await service.list(other)).channels).toHaveLength(0);
    await expect(service.update(other, credential.channel.id, 'disable')).rejects.toMatchObject({
      status: 404,
    });
    await expect(within(() => service.list(req()), 'another-tenant')).rejects.toMatchObject({
      status: 401,
    });
    await expect(identity('invalid')).rejects.toMatchObject({ status: 401 });
  }));

test('simultaneous duplicate requests execute once; replay, complete table and secret filtering are durable', async () =>
  within(async () => {
    const who = await identity(),
      question = input();
    const runs = await Promise.all(
      Array.from({ length: 10 }, () => service.start(req(), who, question)),
    );
    expect(new Set(runs.map((item) => item.id)).size).toBe(1);
    const completed = await wait(runs[0]);
    expect(completed.status).toBe('done');
    expect(calls).toBe(1);
    await expect(
      service.start(req(), who, { ...question, message: 'changed' }),
    ).rejects.toMatchObject({ code: 'INTEGRATION_REQUEST_CONFLICT' });
    await expect(service.run(who, 'external-B', completed.id)).rejects.toMatchObject({
      status: 404,
    });
    const events = await service.events(who, question.externalUserId, completed.id, 0);
    expect(events.filter((event) => event.type === 'end')).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('HIDDEN_SECRET');
    expect(events.some((event) => event.type === 'table')).toBe(true);
    expect(events.map((event) => event.seq)).toEqual(events.map((_event, n) => n + 1));
    expect(
      (await service.events(who, question.externalUserId, completed.id, events[1].seq))[0].seq,
    ).toBe(3);
    expect((await db.getConversationHistoryUsage(userId)).current).toBe(0);
    expect((await db.getConvosByCursor(userId)).conversations).toHaveLength(0);
    const external = await service.models.Session.findOne({ id: completed.sessionId }).lean();
    expect(external).not.toBeNull();
    expect(
      (await db.getConvosQueried(userId, [{ conversationId: external!.conversationId }]))
        .conversations,
    ).toHaveLength(0);
  }));

test('continuing uses only the external session and deleting it revokes history/output access', async () =>
  within(async () => {
    const who = await identity(),
      first = await wait(await service.start(req(), who, input()));
    const second = await wait(
      await service.start(req(), who, input('继续', randomUUID(), first.sessionId)),
    );
    expect(second.status).toBe('done');
    expect(calls).toBe(2);
    expect((await db.getConversationHistoryUsage(userId)).current).toBe(0);
    expect((await service.sessions(req(), credential.channel.id)).sessions).toHaveLength(1);
    await service.deleteSession(req(), credential.channel.id, first.sessionId);
    expect((await db.getConversationHistoryUsage(userId)).current).toBe(0);
    await expect(service.run(who, 'external-A', first.id)).rejects.toMatchObject({ status: 404 });
  }));

test('external sessions work at the personal history limit, and old external slots do not block personal chats', async () =>
  within(async () => {
    const ids = Array.from({ length: 29 }, () => randomUUID());
    await mongoose.models.Conversation.insertMany(
      ids.map((conversationId) => ({
        conversationId,
        user: userId,
        title: 'legacy',
        endpoint: 'agents',
        isArchived: true,
      })),
    );
    const who = await identity(),
      first = await wait(await service.start(req(), who, input()));
    expect(first.status).toBe('done');
    const session = (await service.models.Session.findOne({ id: first.sessionId }).lean())!;
    const externalFilter = { user: userId, conversationId: session.conversationId };
    const Conversation = mongoose.models.Conversation;
    await Conversation.updateOne(externalFilter, { historySlot: 29 });
    const before = await Conversation.findOne(externalFilter).select('+historySlot').lean();
    expect(before.historySlot).toBe(29);
    expect((await db.getConversationHistoryUsage(userId)).current).toBe(29);

    await db.saveConvo({ userId }, { conversationId: randomUUID(), title: 'Personal 30' });
    const after = await Conversation.findOne(externalFilter).select('+historySlot').lean();
    expect(after.historySlot).toBeUndefined();
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect((await wait(await service.start(req(), who, input()))).status).toBe('done');
    expect(calls).toBe(2);
    await expect(
      db.saveConvo(
        { userId },
        { conversationId: randomUUID(), integrationId: credential.channel.id },
      ),
    ).rejects.toMatchObject({
      code: 'CONVERSATION_HISTORY_LIMIT',
      current: 30,
      limit: 30,
    });
    expect((await db.getConversationHistoryUsage(userId)).current).toBe(30);
    const { deletedCount } = await db.deleteConvos(userId, { integrationId: { $exists: false } });
    expect(deletedCount).toBe(30);
    expect((await service.history(who, 'external-A', first.sessionId)).turns).toHaveLength(1);
    expect(
      (await wait(await service.start(req(), who, input('继续', randomUUID(), first.sessionId))))
        .status,
    ).toBe('done');
  }));

async function seedHistory(
  count: number,
  who: Awaited<ReturnType<typeof identity>>,
  externalUserId: string,
) {
  const scoped = service.scope(who, externalUserId);
  const items = Array.from({ length: count }, () => ({
    ...scoped,
    id: randomUUID(),
    conversationId: randomUUID(),
    publicationRevision: who.channel.publicationRevision,
    title: '已保存的历史',
    activeRunId: null,
  }));
  await service.models.Session.insertMany(items);
  await mongoose.models.Conversation.insertMany(
    items.map((item) => ({
      conversationId: item.conversationId,
      user: userId,
      integrationId: who.channel.id,
      integrationSessionId: item.id,
      title: item.title,
      endpoint: 'agents',
      isArchived: true,
    })),
  );
}

test('each platform user gets 30 histories; concurrent first sends cannot exceed the limit', async () =>
  within(async () => {
    const who = await identity();
    await seedHistory(29, who, 'external-A');
    const attempts = await Promise.allSettled([
      service.start(req(), who, input()),
      service.start(req(), who, input()),
    ]);
    const accepted = attempts.filter((result) => result.status === 'fulfilled');
    const rejected = attempts.filter((result) => result.status === 'rejected');
    expect(accepted).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      reason: {
        code: 'CONVERSATION_HISTORY_LIMIT',
        current: 30,
        limit: 30,
      },
    });
    const current = await wait((accepted[0] as PromiseFulfilledResult<IntegrationRun>).value);
    expect(current.status).toBe('done');
    expect(calls).toBe(1);
    const listing = await service.externalSessions(who, 'external-A');
    expect(listing.usage).toEqual({ current: 30, limit: 30 });
    expect(listing.sessions).toHaveLength(20);
    const second = await service.externalSessions(who, 'external-A', listing.nextCursor!);
    expect(new Set([...listing.sessions, ...second.sessions].map((item) => item.id)).size).toBe(30);
    await expect(
      service.newSession(req(), who, 'external-A', randomUUID(), '新对话'),
    ).rejects.toMatchObject({ code: 'CONVERSATION_HISTORY_LIMIT', current: 30 });
    await service.renameSession(who, 'external-A', current.sessionId, '改名后');
    expect((await service.history(who, 'external-A', current.sessionId)).title).toBe('改名后');
    expect(
      (await wait(await service.start(req(), who, input('继续', randomUUID(), current.sessionId))))
        .status,
    ).toBe('done');
    expect((await service.externalSessions(who, 'external-A')).usage?.current).toBe(30);
    expect(
      (await wait(await service.start(req(), who, { ...input(), externalUserId: 'external-B' })))
        .status,
    ).toBe('done');
    expect((await service.externalSessions(who, 'external-B')).usage?.current).toBe(1);
    await expect(
      service.renameSession(who, 'external-B', current.sessionId, '越权'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.deleteExternalSession(who, 'external-B', current.sessionId),
    ).rejects.toMatchObject({ status: 404 });
    await service.deleteExternalSession(who, 'external-A', current.sessionId);
    expect((await service.externalSessions(who, 'external-A')).usage?.current).toBe(29);
    const draft = await service.newSession(req(), who, 'external-A', randomUUID(), '新对话');
    expect(draft.saved).toBe(false);
    expect((await service.externalSessions(who, 'external-A')).usage?.current).toBe(29);
    expect(
      (await wait(await service.start(req(), who, input('发送新问题', randomUUID(), draft.id))))
        .status,
    ).toBe('done');
    expect((await service.externalSessions(who, 'external-A')).usage?.current).toBe(30);
    expect((await db.getConversationHistoryUsage(userId)).current).toBe(0);
  }));

test('allowlisted clients use all six endpoints without LoreHelm login and cannot spoof the peer IP', async () => {
  const published = await within(() =>
    service.create(req(), {
      name: '益阳平台',
      agentId: agent.id,
      requestsPerMinute: 120,
      maxConcurrent: 2,
      accessMode: 'allowlist',
      allowedIps: ['127.0.0.1/32'],
      allowedOrigins: ['https://yiyang.example'],
    }),
  );
  expect(published.apiKey).toBe('');
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    '/api/integrations',
    createIntegrationRouter(service, {
      authenticate: (_req, res) => {
        res.status(401).end();
      },
      config: (_req, _res, next) => next(),
      download: async (_req, res) => {
        res.status(404).end();
      },
    }),
  );
  const server: Server = await new Promise((resolve) => {
    const current = app.listen(0, '127.0.0.1', () => resolve(current));
  });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/integrations/v1/${published.channel.id}`;
  const headers = { 'content-type': 'application/json', origin: 'https://yiyang.example' };
  const query = '?externalUserId=yiyang-user-1';
  try {
    const options = await fetch(base + '/sessions', { method: 'OPTIONS', headers });
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-origin')).toBe(headers.origin);
    expect(
      (
        await fetch(base + '/sessions' + query, {
          headers: { ...headers, origin: 'https://foreign.example' },
        })
      ).status,
    ).toBe(403);
    const request = { externalUserId: 'yiyang-user-1', requestId: randomUUID(), title: '新对话' };
    const create = () =>
      fetch(base + '/sessions', { method: 'POST', headers, body: JSON.stringify(request) });
    const created = await create();
    expect(created.status).toBe(201);
    const saved = (await created.json()) as { id: string };
    expect(((await (await create()).json()) as { id: string }).id).toBe(saved.id);
    const sent = await fetch(base + `/sessions/${saved.id}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...input(), externalUserId: request.externalUserId, stream: false }),
    });
    expect(sent.status).toBe(202);
    const sentRun = (await sent.json()) as IntegrationRun;
    expect((await within(() => wait(sentRun))).status).toBe('done');
    const listed = await fetch(base + '/sessions' + query, { headers });
    expect(await listed.json()).toMatchObject({
      sessions: [{ id: saved.id }],
      usage: { current: 1, limit: 30 },
    });
    const details = base + `/sessions/${saved.id}`;
    const rename = await fetch(details, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ externalUserId: request.externalUserId, title: '益阳周报' }),
    });
    expect(await rename.json()).toMatchObject({ id: saved.id, title: '益阳周报' });
    const opened = await fetch(details + query, { headers });
    expect(await opened.json()).toMatchObject({
      sessionId: saved.id,
      title: '益阳周报',
      turns: [{ question: '长沙天气', status: 'done' }],
    });
    expect((await fetch(details + '?externalUserId=other-user', { headers })).status).toBe(404);
    await within(async () => {
      const source = Object.assign(req(), { headers, socket: { remoteAddress: '127.0.0.1' } });
      const who = await service.authenticate(source, published.channel.id);
      await seedHistory(29, who, request.externalUserId);
    });
    const full = await fetch(base + '/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...input(), externalUserId: request.externalUserId }),
    });
    expect(full.status).toBe(409);
    expect(full.headers.get('content-type')).toContain('application/json');
    expect(await full.json()).toMatchObject({
      code: 'CONVERSATION_HISTORY_LIMIT',
      current: 30,
      limit: 30,
    });
    expect(calls).toBe(1);
    expect((await fetch(details + query, { method: 'DELETE', headers })).status).toBe(204);
    expect((await fetch(details + query, { headers })).status).toBe(404);
    await within(() =>
      service.configure(req(), published.channel.id, {
        name: '益阳平台',
        agentId: agent.id,
        requestsPerMinute: 120,
        maxConcurrent: 2,
        accessMode: 'allowlist',
        allowedIps: ['192.0.2.8'],
        allowedOrigins: [headers.origin],
      }),
    );
    const forwarded = await fetch(base + '/sessions' + query, {
      headers: { ...headers, 'x-forwarded-for': '192.0.2.8' },
    });
    expect(forwarded.status).toBe(403);
    expect(await forwarded.json()).toMatchObject({ code: 'INTEGRATION_SOURCE_DENIED' });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('version drift, key rotation, disabled channels and executor ACL revocation fail closed', async () =>
  within(async () => {
    const who = await identity(),
      first = await wait(await service.start(req(), who, input()));
    version = 2;
    await expect(service.start(req(), who, input())).rejects.toMatchObject({
      code: 'INTEGRATION_REPUBLISH_REQUIRED',
    });
    await service.update(req(), credential.channel.id, 'publish');
    const current = await identity();
    await expect(
      service.start(req(), current, input('继续', randomUUID(), first.sessionId)),
    ).rejects.toMatchObject({ code: 'INTEGRATION_SESSION_VERSION' });
    expect((await service.history(current, 'external-A', first.sessionId)).turns).toHaveLength(1);
    const rotated = await service.update(req(), credential.channel.id, 'rotate');
    await expect(identity()).rejects.toMatchObject({ status: 401 });
    credential.apiKey = rotated.apiKey!;
    disabled = true;
    await expect(service.start(req(), await identity(), input())).rejects.toMatchObject({
      status: 403,
    });
    disabled = false;
    await service.update(req(), credential.channel.id, 'disable');
    await expect(identity()).rejects.toMatchObject({ status: 401 });
  }));

test('session concurrency, deletion during execution and stop cannot leave ghost reservations', async () =>
  within(async () => {
    let release = () => {};
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const who = await identity(),
      first = await service.start(req(), who, input());
    await expect(
      service.start(req(), who, input('busy', randomUUID(), first.sessionId)),
    ).rejects.toMatchObject({ code: 'INTEGRATION_SESSION_BUSY' });
    await expect(
      service.deleteSession(req(), credential.channel.id, first.sessionId),
    ).rejects.toMatchObject({ status: 409 });
    await service.stop(who, 'external-A', first.id);
    release();
    expect((await wait(first)).status).toBe('interrupted');
    expect(
      (await service.models.Channel.findOne({ id: credential.channel.id }).lean())?.activeRuns,
    ).toEqual([]);
    expect(
      (await service.models.Session.findOne({ id: first.sessionId }).lean())?.activeRunId,
    ).toBeNull();
  }));

test('publishers can see activity, pause in-flight work, and resume with the same key', async () =>
  within(async () => {
    let release = () => {};
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const who = await identity();
      const pending = await service.start(req(), who, input());
      for (let attempt = 0; !calls && attempt < 100; attempt++) await delay(10);
      expect(calls).toBe(1);
      const list = await service.list(req());
      expect(list.channels[0]).toMatchObject({
        enabled: true,
        activeRuns: 1,
        requestsThisMinute: 1,
        lastRequestAt: expect.any(String),
      });
      expect(await service.list({ user: { ...user, id: otherId } } as Request)).toMatchObject({
        channels: [],
      });
      const paused = await service.update(req(), credential.channel.id, 'disable');
      expect(paused.channel).toMatchObject({ enabled: false, activeRuns: 0 });
      expect(await wait(pending)).toMatchObject({
        status: 'interrupted',
        error: { code: 'INTEGRATION_CHANNEL_DISABLED' },
      });
      await expect(identity()).rejects.toMatchObject({ status: 401 });
      expect((await service.sessions(req(), credential.channel.id)).sessions).toHaveLength(1);

      await service.update(req(), credential.channel.id, 'enable');
      await expect(service.start(req(), who, input())).rejects.toMatchObject({ status: 403 });
      release();
      const resumed = await identity();
      expect(
        (
          await wait(
            await service.start(req(), resumed, input('继续', randomUUID(), pending.sessionId)),
          )
        ).status,
      ).toBe('done');
      expect(calls).toBe(2);
    } finally {
      release();
    }
  }));

test('projection omits thought-only bodies and partial chart JSON; malformed charts remain explicit notices', () => {
  const result = projectContent('前言\n\n```ratechart\n{"type":\n```');
  expect(result.blocks.some((block) => block.type === 'notice')).toBe(true);
  expect(visibleText([{ type: 'thinking', text: 'SECRET' }], 'SECRET')).toBe('');
  expect(streamText('可见\n```ratechart\n{"type":')).toBe('可见');
});

test('real HTTP SSE replays without executing twice, rejects foreign identities and injected authority', async () => {
  const app = express();
  app.use(compression());
  app.use(express.json());
  app.use(
    '/api/integrations',
    createIntegrationRouter(service, {
      authenticate: (request, _res, next) => {
        request.user = user;
        tenantStorage.run({ tenantId: tenant, userId }, () => next());
      },
      config: (_req, _res, next) => next(),
      download: async (_req, res) => {
        res.status(404).end();
      },
    }),
  );
  const server: Server = await new Promise((resolve) => {
    const current = app.listen(0, '127.0.0.1', () => resolve(current));
  });
  const port = (server.address() as { port: number }).port,
    base = `http://127.0.0.1:${port}/api/integrations/v1/${credential.channel.id}`;
  const headers = {
    authorization: `Bearer ${credential.apiKey}`,
    'content-type': 'application/json',
  };
  try {
    const invalidTimezone = await fetch(`http://127.0.0.1:${port}/api/integrations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Invalid timezone',
        agentId: agent.id,
        timezone: 'Asia/Invalid',
      }),
    });
    expect(invalidTimezone.status).toBe(400);
    const invalid = await fetch(`${base}/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...input(), userId: otherId, tools: ['all'] }),
    });
    expect(invalid.status).toBe(400);
    const timezoneOverride = await fetch(`${base}/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...input(), timezone: 'UTC' }),
    });
    expect(timezoneOverride.status).toBe(400);
    expect(calls).toBe(0);
    const response = await fetch(`${base}/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input()),
    });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('content-encoding')).toBeNull();
    const events = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line): { type: string; runId: string; seq: number } => JSON.parse(line.slice(6)));
    expect(events.at(-1)?.type).toBe('end');
    const replay = await fetch(
      `${base}/runs/${events[0].runId}/events?externalUserId=external-A&after=${events[0].seq}`,
      { headers },
    );
    expect(await replay.text()).toContain('"type":"end"');
    expect(calls).toBe(1);
    expect(
      (await fetch(`${base}/runs/${events[0].runId}?externalUserId=external-B`, { headers }))
        .status,
    ).toBe(404);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('channel concurrent capacity and per-minute limits are atomic, including competing tabs', async () =>
  within(async () => {
    let release = () => {};
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const who = await identity();
    const first = await service.start(req(), who, input());
    const second = await service.start(req(), who, input());
    await expect(service.start(req(), who, input())).rejects.toMatchObject({
      code: 'INTEGRATION_BUSY',
      status: 429,
    });
    release();
    await Promise.all([wait(first), wait(second)]);
    expect(calls).toBe(2);
    await service.models.Channel.updateOne(
      { id: credential.channel.id },
      { $set: { minuteRequests: 20 } },
    );
    await expect(service.start(req(), who, input())).rejects.toMatchObject({
      code: 'INTEGRATION_BUSY',
    });
  }));

test('crash recovery releases expired reservations without re-executing work', async () =>
  within(async () => {
    const who = await identity();
    const first = await wait(await service.start(req(), who, input()));
    await service.models.Run.updateOne(
      { id: first.id },
      { $set: { status: 'running', deadline: new Date(0) } },
    );
    await service.models.Channel.updateOne(
      { id: credential.channel.id },
      { $set: { activeRuns: [first.id] } },
    );
    await service.models.Session.updateOne(
      { id: first.sessionId },
      { $set: { activeRunId: first.id } },
    );
    await identity();
    expect((await service.models.Run.findOne({ id: first.id }).lean())?.status).toBe('error');
    expect(
      (await service.models.Channel.findOne({ id: credential.channel.id }).lean())?.activeRuns,
    ).toEqual([]);
    expect(
      (await service.models.Session.findOne({ id: first.sessionId }).lean())?.activeRunId,
    ).toBeNull();
    expect(calls).toBe(1);
  }));

test('channel administration follows cursors past the first 50 records', async () =>
  within(async () => {
    const template = await service.models.Channel.findOne({ id: credential.channel.id })
      .select('+keyHash +subjectSalt')
      .lean();
    if (!template) throw new Error('FIXTURE_MISSING');
    const { _id: ignoredId, ...copy } = template;
    void ignoredId;
    await service.models.Channel.insertMany(
      Array.from({ length: 54 }, () => ({ ...copy, id: randomUUID(), keyHash: randomUUID() })),
    );
    const first = await service.list(req());
    expect(first.channels).toHaveLength(50);
    expect(first.nextCursor).toBeTruthy();
    const second = await service.list(req(), first.nextCursor!);
    expect(second.channels).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.channels, ...second.channels].map((channel) => channel.id)).size).toBe(
      55,
    );
  }));

test('large tables page the original stored rows and cannot be read through another external identity or arbitrary dataset ID', async () =>
  within(async () => {
    const who = await identity(),
      completed = await wait(await service.start(req(), who, input('dataset')));
    const table = completed.result?.blocks.find((block) => block.type === 'table' && block.pageUrl);
    expect(table?.type).toBe('table');
    if (table?.type !== 'table') throw new Error('TABLE_NOT_PROJECTED');
    expect(table.rows).toEqual(Array.from({ length: 25 }, (_, index) => [index]));
    expect(table.rowCount).toBe(100);
    expect(table.hasMore).toBe(true);
    const second = await service.table(who, 'external-A', completed.id, table.id, '25');
    expect(second?.rows).toEqual(Array.from({ length: 25 }, (_, index) => [index + 25]));
    await expect(
      service.table(who, 'external-B', completed.id, table.id, '25'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.table(who, 'external-A', completed.id, randomUUID(), '0'),
    ).rejects.toMatchObject({ status: 404 });
    expect(calls).toBe(1);
  }));

test('unavailable persisted details become an explicit partial result while retaining the visible reply', async () =>
  within(async () => {
    const who = await identity(),
      completed = await wait(await service.start(req(), who, input('dataset-missing')));
    expect(completed.status).toBe('partial');
    expect(completed.result?.reply).toContain('可见回答');
    expect(
      completed.result?.blocks.some(
        (block) => block.type === 'notice' && block.code === 'TABLE_UNAVAILABLE',
      ),
    ).toBe(true);
  }));
