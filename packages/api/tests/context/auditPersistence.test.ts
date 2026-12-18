jest.mock('@langchain/mistralai', () => ({}));
import mongoose from 'mongoose';
import net from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage } from '@lorehelm/data-schemas';
import {
  executionTraceSchema,
  mergeExecutionTrace,
  readExecutionTrace,
} from '@lorehelm/data-provider';
import type { ExecutionTraceUpdate } from '@lorehelm/data-provider';
import {
  startExecutionTrace,
  auditToolSnapshot,
  auditEvent,
  finishExecutionTrace,
  flushExecutionTrace,
} from '../../src/agents/audit';
import { sanitizeMessageForTransmit } from '../../src/utils/message';
import { GenerationJobManagerClass } from '../../src/stream/GenerationJobManager';

let mongo: MongoMemoryServer;
const user = new mongoose.Types.ObjectId();
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
}, 30000);
afterAll(async () => {
  const port = mongo?.instanceInfo?.port;
  await mongoose.disconnect();
  await mongo.stop();
  if (!port) return;
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

test('stopped generation retains completed events, marks unfinished work unverified, and hides private reasoning', async () => {
  const manager = new GenerationJobManagerClass({ cleanupOnComplete: false });
  try {
    await manager.createJob('audit-abort', String(user), 'conversation');
    await manager.updateMetadata('audit-abort', {
      responseMessageId: 'response',
      createdEventEmitted: true,
      userMessage: { messageId: 'user', text: 'query' },
    });
    manager.setContentParts('audit-abort', [
      { type: 'text', text: '已取得的部分回答' },
      { type: 'think', think: 'PRIVATE_COT' },
    ]);
    const scope = {};
    startExecutionTrace(scope, {
      messageId: 'response',
      emit: (update) => manager.emitChunk('audit-abort', update),
    });
    auditEvent(scope, {
      type: 'TOOL',
      status: 'SUCCESS_WITH_DATA',
      title: 'Done',
      shortSummary: '有数据',
      executed: true,
    });
    auditEvent(scope, {
      type: 'TOOL',
      status: 'RUNNING',
      title: 'Pending',
      shortSummary: '正在执行',
      executed: true,
    });
    await flushExecutionTrace(scope);
    const stopped = await manager.abortJob('audit-abort');
    const trace = executionTraceSchema.parse(
      stopped.finalEvent?.responseMessage?.metadata?.executionTrace,
    );
    expect(trace.status).toBe('PARTIAL');
    expect(trace.events.map((event) => event.status)).toEqual([
      'SUCCESS_WITH_DATA',
      'UNVERIFIED',
      'PARTIAL',
    ]);
    expect(JSON.stringify(stopped.finalEvent)).not.toContain('PRIVATE_COT');
  } finally {
    await manager.destroy();
  }
});

test('real Mongo message history persists typed trace and existing account-owned reads do not expose it to another account', async () => {
  const scope = {};
  startExecutionTrace(scope, { messageId: 'response', conversationId: 'conversation' });
  auditEvent(scope, {
    type: 'TOOL',
    status: 'SUCCESS_NO_DATA',
    id: 'tool:raw',
    toolCallId: 'raw',
    title: 'Empty records',
    shortSummary: '上游返回空记录集',
    executed: true,
  });
  auditToolSnapshot(scope, 'raw', 'upstream', {
    records: [],
    access_token: 'PRIVATE_TENANT_SECRET',
  });
  auditEvent(scope, {
    type: 'SEARCH',
    phase: 'ontology',
    status: 'SUCCESS_WITH_DATA',
    title: '本体图谱增强',
    shortSummary: '已补充 Wiki 上下文',
    ontology: {
      stage: 'COMPLETED',
      candidateCount: 5,
      selectedPageCount: 1,
      sources: [
        { id: 'lorepier-default', name: 'LorePier 知识库', status: 'SUCCESS_WITH_DATA', candidateCount: 5 },
      ],
      pages: [
        {
          sourceId: 'lorepier-default',
          slug: 'concept/空气质量',
          title: '空气质量',
          version: 3,
          selection: 'DIRECT',
          status: 'SUCCESS_WITH_DATA',
          admitted: true,
        },
      ],
    },
  });
  const trace = finishExecutionTrace(scope, 'COMPLETED');
  await tenantStorage.run({ tenantId: 'tenant-a', userId: String(user) }, () =>
    mongoose.models.Message.create({
      messageId: 'response',
      conversationId: 'conversation',
      user: String(user),
      tenantId: 'tenant-a',
      sender: 'Assistant',
      text: '没有返回记录',
      isCreatedByUser: false,
      metadata: { executionTrace: trace },
    }),
  );
  const saved = await tenantStorage.run({ tenantId: 'tenant-a', userId: String(user) }, () =>
    mongoose.models.Message.findOne({ messageId: 'response' }).lean(),
  );
  expect(executionTraceSchema.safeParse(saved?.metadata?.executionTrace).success).toBe(true);
  expect(saved?.metadata?.executionTrace).toEqual(trace);
  expect(
    readExecutionTrace(saved?.metadata?.executionTrace)?.events[1].ontology?.pages[0],
  ).toMatchObject({
    slug: 'concept/空气质量',
    version: 3,
    admitted: true,
  });
  const otherUser = String(new mongoose.Types.ObjectId());
  const other = await tenantStorage.run({ tenantId: 'tenant-b', userId: otherUser }, () =>
    createMethods(mongoose).getMessages({ messageId: 'response', user: otherUser }),
  );
  expect(other).toEqual([]);
  const sameUserOtherTenant = await tenantStorage.run(
    { tenantId: 'tenant-b', userId: String(user) },
    () => createMethods(mongoose).getMessages({ messageId: 'response', user: String(user) }),
  );
  expect(sameUserOtherTenant).toEqual([]);
  expect(JSON.stringify(saved)).not.toContain('PRIVATE_TENANT_SECRET');
});
test('actual resumable job store retains a single merged audit snapshot and delivers final status on replay', async () => {
  const manager = new GenerationJobManagerClass({ cleanupOnComplete: false });
  try {
    await manager.createJob('audit-stream', String(user), 'conversation');
    const scope = {};
    const sent: ExecutionTraceUpdate[] = [];
    startExecutionTrace(scope, {
      messageId: 'response',
      emit: async (update) => {
        sent.push(update);
        await manager.emitChunk('audit-stream', update);
      },
    });
    const id = auditEvent(scope, {
      type: 'SEARCH',
      status: 'RUNNING',
      title: 'Discovery',
      shortSummary: '',
    });
    auditEvent(scope, {
      id,
      type: 'SEARCH',
      status: 'DISCOVERED',
      title: 'Discovery',
      shortSummary: '候选不代表执行',
    });
    const final = finishExecutionTrace(scope, 'COMPLETED');
    await flushExecutionTrace(scope);
    const resume = await manager.getResumeState('audit-stream');
    const replay = resume?.replayEvents?.filter(
      (item) => 'event' in item && item.event === 'execution_trace',
    );
    expect(replay).toHaveLength(1);
    expect(replay![0]).toMatchObject({ replace: true, data: JSON.parse(JSON.stringify(final)) });
    let merged;
    for (const update of sent) merged = mergeExecutionTrace(merged, update.data, update.replace);
    expect(merged).toEqual(final);
  } finally {
    await manager.destroy();
  }
});

test('Mongo BSON null optional fields remain readable in history and final messages', async () => {
  const scope = {};
  startExecutionTrace(scope, { messageId: 'bson-response' });
  auditEvent(scope, {
    type: 'SKILL',
    status: 'DISCOVERED',
    title: '数据技能',
    shortSummary: '命中技能',
    entities: [{ kind: 'SKILL', id: 'skill', name: '数据技能' }],
  });
  auditEvent(scope, {
    type: 'TOOL',
    status: 'SUCCESS_NO_DATA',
    title: 'observations',
    shortSummary: '上游返回空记录',
    toolName: 'observations',
    toolCallId: 'call',
    executed: true,
  });
  const trace = finishExecutionTrace(scope, 'COMPLETED')!;
  const collection = mongoose.connection.db!.collection('audit_bson_fixture');
  const legacyTrace = {
    ...trace,
    events: trace.events.map((event, index) =>
      index === 0
        ? {
            ...event,
            toolName: null,
            entities: event.entities.map((entity) => ({ ...entity, parentId: null })),
          }
        : event,
    ),
  };
  await collection.insertOne({ metadata: { executionTrace: legacyTrace } });
  const row = await collection.findOne({});
  expect(row?.metadata.executionTrace.events[0].toolName).toBeNull();
  expect(row?.metadata.executionTrace.events[0].entities[0].parentId).toBeNull();
  const restored = readExecutionTrace(row?.metadata.executionTrace);
  expect(restored).toEqual(readExecutionTrace(trace));
  expect(restored?.events[1]).toMatchObject({
    title: 'observations',
    status: 'SUCCESS_NO_DATA',
    executed: true,
  });
  const final = sanitizeMessageForTransmit({
    isCreatedByUser: false,
    metadata: { executionTrace: row?.metadata.executionTrace },
  });
  expect(readExecutionTrace(final.metadata?.executionTrace)).toEqual(restored);
  expect(
    readExecutionTrace({ ...trace, events: [{ ...trace.events[0], status: null }] }),
  ).toBeUndefined();
});
