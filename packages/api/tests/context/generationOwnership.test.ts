jest.mock('@langchain/mistralai', () => ({}));
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import ts from 'typescript';
import { tenantStorage } from '@lorehelm/data-schemas';
import { GenerationJobManagerClass } from '../../src/stream/GenerationJobManager';
import { InMemoryJobStore } from '../../src/stream/implementations/InMemoryJobStore';
import { InMemoryEventTransport } from '../../src/stream/implementations/InMemoryEventTransport';
import { RedisJobStore } from '../../src/stream/implementations/RedisJobStore';
import { createGenerationPersistenceContext } from '../../src/stream/persistence';
import { generationConversationId } from '../../src/stream/identity';
import { agentInitializationFailure } from '../../src/agents/initialization';
import { getMCPRequestContext, cleanupMCPRequestContextForReq } from '../../src/mcp/request';

const tenantId = 'generation-ownership-tenant';
const userId = 'generation-ownership-user';
const managers: GenerationJobManagerClass[] = [];
const owned = <T>(operation: () => T): T => tenantStorage.run({ tenantId, userId }, operation);
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(managers.splice(0).map((manager) => manager.destroy()));
});
function managerFixture() {
  const store = new InMemoryJobStore();
  const manager = new GenerationJobManagerClass({ jobStore: store });
  managers.push(manager);
  return { manager, store };
}

test.each(['complete', 'abort'] as const)(
  'concurrent and %s replays cannot replace one accepted request',
  async (terminal) => {
    const { manager } = managerFixture();
    const options = { requestKey: 'turn-a' };
    const results = await owned(() =>
      Promise.allSettled([
        manager.createJob('request-once', userId, 'request-once', options),
        manager.createJob('request-once', userId, 'request-once', options),
      ]),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'GENERATION_REQUEST_EXISTS' },
    });
    const original = (await manager.getJob('request-once'))!;
    expect(original.abortController.signal.aborted).toBe(false);
    await manager.runWithJob(original, () =>
      terminal === 'complete'
        ? manager.completeJob(original.streamId)
        : manager.abortJob(original.streamId),
    );
    await expect(
      owned(() => manager.createJob('request-once', userId, 'request-once', options)),
    ).rejects.toMatchObject({ code: 'GENERATION_REQUEST_EXISTS' });
    await expect(
      tenantStorage.run({ tenantId: 'another-tenant', userId }, () =>
        manager.createJob('request-once', userId, 'request-once', options),
      ),
    ).rejects.toMatchObject({ code: 'GENERATION_JOB_NOT_AUTHORIZED' });
    const next = await owned(() =>
      manager.createJob('request-once', userId, 'request-once', { requestKey: 'turn-b' }),
    );
    expect(next.abortController.signal.aborted).toBe(false);
  },
);

test('new conversation identity is scoped to tenant, user and turn; Redis retains the immutable request key', async () => {
  const id = owned(() => generationConversationId(userId, 'turn-a'));
  expect(owned(() => generationConversationId(userId, 'turn-a'))).toBe(id);
  expect(owned(() => generationConversationId('different-user', 'turn-a'))).not.toBe(id);
  expect(
    tenantStorage.run({ tenantId: 'another-tenant', userId }, () =>
      generationConversationId(userId, 'turn-a'),
    ),
  ).not.toBe(id);
  expect(owned(() => generationConversationId(userId, 'turn-b'))).not.toBe(id);
  const redis = {
    hgetall: async () => ({
      streamId: id,
      userId,
      tenantId,
      status: 'running',
      createdAt: '1',
      syncSent: '0',
      requestKey: 'turn-a',
    }),
  };
  const store = new RedisJobStore(redis as never);
  expect((await store.getJob(id))?.requestKey).toBe('turn-a');
});

test('job-instance ownership rejects late events, references and completion even when timestamps match', async () => {
  const { manager } = managerFixture();
  const now = jest.spyOn(Date, 'now').mockReturnValue(1234567);
  const old = await owned(() => manager.createJob('same-stream', userId, 'same-stream'));
  await manager.abortJob(old.streamId);
  const current = await owned(() => manager.createJob(old.streamId, userId, old.streamId));
  expect(current.createdAt).toBe(old.createdAt);
  now.mockRestore();
  const events: object[] = [];
  const errors: string[] = [];
  const subscription = await manager.subscribe(
    current.streamId,
    (event) => events.push(event),
    undefined,
    (error) => errors.push(error),
  );
  await manager.runWithJob(current, async () => {
    await manager.updateMetadata(current.streamId, { responseMessageId: 'new-answer' });
    manager.setContentParts(current.streamId, [{ type: 'text', text: 'new content' }]);
  });
  await manager.runWithJob(old, async () => {
    await manager.emitChunk(old.streamId, { event: 'title', data: { title: 'old title' } });
    await manager.emitError(old.streamId, 'old failure');
    await manager.emitDone(old.streamId, { final: true });
    await manager.updateMetadata(old.streamId, { responseMessageId: 'old-answer' });
    manager.setContentParts(old.streamId, [{ type: 'text', text: 'old content' }]);
    old.emitter.removeAllListeners();
    await manager.completeJob(old.streamId, 'late old initialization');
  });
  expect(manager.isCurrentJob(old)).toBe(false);
  expect(manager.isCurrentJob(current)).toBe(true);
  expect(current.abortController.signal.aborted).toBe(false);
  expect((await manager.getJob(current.streamId))!.metadata.responseMessageId).toBe('new-answer');
  expect((await manager.getResumeState(current.streamId))!.aggregatedContent).toEqual([
    { type: 'text', text: 'new content' },
  ]);
  expect(errors).toEqual([]);
  expect(events).toEqual([]);
  await manager.runWithJob(current, () =>
    manager.emitChunk(current.streamId, { event: 'title', data: { title: 'new title' } }),
  );
  expect(events).toHaveLength(1);
  subscription!.unsubscribe();
});

test('job replacement waits for an in-flight metadata write and cannot inherit its delayed result', async () => {
  const { manager, store } = managerFixture();
  const old = await owned(() => manager.createJob('delayed-write', userId, 'delayed-write'));
  const started = deferred<void>();
  const release = deferred<void>();
  const update = store.updateJob.bind(store);
  jest.spyOn(store, 'updateJob').mockImplementation(async (id, fields) => {
    if (fields.responseMessageId === 'old-delayed') {
      started.resolve();
      await release.promise;
    }
    await update(id, fields);
  });
  const pending = manager.runWithJob(old, () =>
    manager.updateMetadata(old.streamId, { responseMessageId: 'old-delayed' }),
  );
  await started.promise;
  const replacement = owned(() => manager.createJob(old.streamId, userId, old.streamId));
  release.resolve();
  await pending;
  const current = await replacement;
  expect(old.abortController.signal.aborted).toBe(true);
  expect(manager.isCurrentJob(current)).toBe(true);
  expect((await manager.getJob(current.streamId))!.metadata.responseMessageId).toBeUndefined();
});

test.each(['complete', 'abort'] as const)(
  'replacement waits for the old %s content cleanup before accepting new content',
  async (operation) => {
    const { manager, store } = managerFixture();
    const old = await owned(() => manager.createJob('cleanup-content', userId, 'cleanup-content'));
    const started = deferred<void>();
    const release = deferred<void>();
    const clear = store.clearContentState.bind(store);
    jest.spyOn(store, 'clearContentState').mockImplementationOnce(async (streamId) => {
      started.resolve();
      await release.promise;
      clear(streamId);
    });
    const cleaning = manager.runWithJob(old, () =>
      operation === 'abort' ? manager.abortJob(old.streamId) : manager.completeJob(old.streamId),
    );
    await started.promise;
    let replaced = false;
    const replacement = owned(() => manager.createJob(old.streamId, userId, old.streamId)).then(
      (job) => {
        replaced = true;
        return job;
      },
    );
    await Promise.resolve();
    expect(replaced).toBe(false);
    release.resolve();
    await cleaning;
    const current = await replacement;
    manager.setContentParts(current.streamId, [{ type: 'text', text: 'new content survives' }]);
    expect((await manager.getResumeState(current.streamId))!.aggregatedContent).toEqual([
      { type: 'text', text: 'new content survives' },
    ]);
    expect(current.abortController.signal.aborted).toBe(false);
  },
);

test('Redis content cleanup waits for its actual delayed pipeline', async () => {
  const release = deferred<void>();
  const pipeline = { del: jest.fn(), exec: jest.fn(() => release.promise) };
  const redis = { pipeline: () => pipeline };
  const store = new RedisJobStore(redis as never);
  let completed = false;
  const clearing = store.clearContentState('redis-content').then(() => {
    completed = true;
  });
  await Promise.resolve();
  expect(completed).toBe(false);
  expect(pipeline.del.mock.calls).toEqual([
    ['stream:{redis-content}:chunks'],
    ['stream:{redis-content}:runsteps'],
  ]);
  release.resolve();
  await clearing;
  expect(completed).toBe(true);
});

test('disconnect snapshots are serialized before replacement and never persist new job content as old', async () => {
  const { manager, store } = managerFixture();
  const old = await owned(() =>
    manager.createJob('disconnect-content', userId, 'disconnect-content'),
  );
  manager.setContentParts(old.streamId, [{ type: 'text', text: 'old partial' }]);
  const handler = jest.fn(async (_parts: unknown) => {
    await manager.updateMetadata(old.streamId, { sender: 'old callback' });
  });
  old.emitter.on('allSubscribersLeft', handler);
  const subscription = await manager.subscribe(old.streamId, () => undefined);
  const started = deferred<void>();
  const release = deferred<void>();
  const getContent = store.getContentParts.bind(store);
  jest.spyOn(store, 'getContentParts').mockImplementationOnce(async (streamId) => {
    started.resolve();
    await release.promise;
    return getContent(streamId);
  });
  subscription!.unsubscribe();
  await started.promise;
  const replacement = owned(() => manager.createJob(old.streamId, userId, old.streamId));
  release.resolve();
  const current = await replacement;
  manager.setContentParts(current.streamId, [{ type: 'text', text: 'new content' }]);
  await new Promise((resolve) => setImmediate(resolve));
  for (const [parts] of handler.mock.calls)
    expect(parts).toEqual([{ type: 'text', text: 'old partial' }]);
  expect((await manager.getJob(current.streamId))!.metadata.sender).toBeUndefined();
  expect((await manager.getResumeState(current.streamId))!.aggregatedContent).toEqual([
    { type: 'text', text: 'new content' },
  ]);
});

test('a remote-store job can still be cancelled before its runtime was hydrated locally', async () => {
  const { manager, store } = managerFixture();
  const transport = new InMemoryEventTransport();
  const emitAbort = jest.fn();
  Object.assign(transport, { emitAbort, onAbort: jest.fn() });
  manager.configure({ jobStore: store, eventTransport: transport, isRedis: true });
  await store.createJob('remote-job', userId, 'remote-job', tenantId);
  expect(manager.getRuntimeStats().runtimeStateSize).toBe(0);
  const result = await manager.abortJob('remote-job');
  expect(result.success).toBe(true);
  expect(emitAbort).toHaveBeenCalledWith('remote-job');
  expect(await store.getJob('remote-job')).toBeNull();
});

test.each([
  { tenantId, userId: 'different-user' },
  { tenantId: 'different-tenant', userId },
  { tenantId: 'different-tenant', userId: 'different-user' },
])('another principal cannot replace or cancel an existing stream: %j', async (principal) => {
  const { manager, store } = managerFixture();
  const old = await owned(() => manager.createJob('principal-stream', userId, 'principal-stream'));
  await manager.updateMetadata(old.streamId, { responseMessageId: 'owned-answer' });
  manager.setContentParts(old.streamId, [{ type: 'text', text: 'owned content' }]);
  await expect(
    tenantStorage.run(principal, () =>
      manager.createJob(old.streamId, principal.userId, old.streamId),
    ),
  ).rejects.toMatchObject({
    code: 'GENERATION_JOB_NOT_AUTHORIZED',
    statusCode: 403,
  });
  expect(manager.isCurrentJob(old)).toBe(true);
  expect(old.abortController.signal.aborted).toBe(false);
  expect(await store.getJob(old.streamId)).toMatchObject({
    tenantId,
    userId,
    status: 'running',
    responseMessageId: 'owned-answer',
  });
  expect((await manager.getResumeState(old.streamId))!.aggregatedContent).toEqual([
    { type: 'text', text: 'owned content' },
  ]);
});

test('an unhydrated remote-store job has the same replacement ownership check', async () => {
  const { manager, store } = managerFixture();
  await store.createJob('foreign-remote', 'remote-user', 'foreign-remote', 'remote-tenant');
  await expect(
    owned(() => manager.createJob('foreign-remote', userId, 'foreign-remote')),
  ).rejects.toMatchObject({
    code: 'GENERATION_JOB_NOT_AUTHORIZED',
    statusCode: 403,
  });
  expect(manager.getRuntimeStats().runtimeStateSize).toBe(0);
  expect(await store.getJob('foreign-remote')).toMatchObject({
    userId: 'remote-user',
    tenantId: 'remote-tenant',
    status: 'running',
  });
});

test('runtime identity also prevents replacement if persisted ownership is inconsistent', async () => {
  const { manager, store } = managerFixture();
  const old = await owned(() =>
    manager.createJob('inconsistent-stream', userId, 'inconsistent-stream'),
  );
  await store.updateJob(old.streamId, { userId: 'other-store-user' });
  await expect(
    tenantStorage.run({ tenantId, userId: 'other-store-user' }, () =>
      manager.createJob(old.streamId, 'other-store-user', old.streamId),
    ),
  ).rejects.toMatchObject({
    code: 'GENERATION_JOB_NOT_AUTHORIZED',
  });
  expect(old.abortController.signal.aborted).toBe(false);
  expect(manager.isCurrentJob(old)).toBe(true);
});

test('delayed stale-job cleanup cannot abort a replacement created while the old store check waits', async () => {
  const { manager, store } = managerFixture();
  const old = await owned(() => manager.createJob('cleanup-stream', userId, 'cleanup-stream'));
  const started = deferred<void>();
  const release = deferred<void>();
  jest.spyOn(store, 'hasJob').mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return false;
  });
  const cleanup: () => Promise<void> = Reflect.get(manager, 'cleanup').bind(manager);
  const cleaning = cleanup();
  await started.promise;
  const replacement = owned(() => manager.createJob(old.streamId, userId, old.streamId));
  release.resolve();
  await cleaning;
  const current = await replacement;
  expect(manager.isCurrentJob(current)).toBe(true);
  expect(current.abortController.signal.aborted).toBe(false);
});

const source = fs.readFileSync(
  path.resolve(__dirname, '../../../../api/server/controllers/agents/request.js'),
  'utf8',
);
const parsed = ts.createSourceFile(
  'request.js',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
const helpers: string[] = [];
let controller = '';
for (const statement of parsed.statements) {
  if (ts.isFunctionDeclaration(statement)) helpers.push(statement.getText(parsed));
  if (!ts.isVariableStatement(statement)) continue;
  for (const declaration of statement.declarationList.declarations)
    if (declaration.name.getText(parsed) === 'ResumableAgentController')
      controller = declaration.initializer!.getText(parsed);
}

function controllerFixture(manager: GenerationJobManagerClass) {
  const release = jest.fn();
  const disposed = jest.fn();
  const cleaned: object[] = [];
  const tickets = new Set<symbol>();
  const decrement = jest.fn(async (_user: string, ticket: symbol) => {
    tickets.delete(ticket);
  });
  const context = {
    crypto,
    AbortController,
    setTimeout,
    Constants: { NO_PARENT: 'no-parent' },
    GenerationJobManager: manager,
    generationConversationId,
    agentInitializationFailure,
    createGenerationPersistenceContext,
    logger: { debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
    isUnpersistedPreliminaryParent: async () => false,
    checkAndIncrementPendingRequest: async () => {
      const ticket = Symbol('request');
      tickets.add(ticket);
      return { allowed: true, ticket };
    },
    releaseGenerationCapacity: release,
    decrementPendingRequest: decrement,
    acquireGenerationCapacity: async () => undefined,
    getMCPRequestContext,
    cleanupMCPRequestContextForReq: async (req: object) => {
      cleaned.push(req);
      await cleanupMCPRequestContextForReq(req);
    },
    getConvo: async () => ({ createdAt: '2026-10-20T00:00:00Z' }),
    getMessages: async () => [],
    getReferencedQuotes: () => undefined,
    isEphemeralAgentId: () => false,
    disposeClient: disposed,
    sanitizeClientErrorMessage: (text: string) => text,
  };
  const invoke = vm.runInNewContext(`${helpers.join('\n')}\n(${controller})`, context);
  return { invoke, release, disposed, cleaned, tickets };
}
function requestFixture(messageId: string) {
  return {
    user: { id: userId, tenantId },
    headers: {},
    body: {
      text: 'CO 的标准是啥',
      messageId,
      parentMessageId: 'saved-parent',
      conversationId: 'controller-conversation',
      endpointOption: { endpoint: 'agents' },
    },
    config: {},
  };
}
function responseFixture() {
  return {
    headersSent: false,
    json(_body: object) {
      this.headersSent = true;
    },
  };
}

test('actual controller reuses a new-chat POST after a lost acknowledgement without initializing twice', async () => {
  const { manager } = managerFixture();
  const f = controllerFixture(manager);
  const createRequest = () => {
    const req = requestFixture('same-question');
    return {
      ...req,
      body: { ...req.body, conversationId: undefined, generationRequestId: 'same-turn' },
    };
  };
  const firstRequest = createRequest();
  const secondRequest = createRequest();
  const firstResponse = responseFixture();
  const secondResponse = responseFixture();
  const received = jest.spyOn(secondResponse, 'json');
  const started = deferred<void>();
  const release = deferred<never>();
  const initialize = jest.fn(async () => {
    started.resolve();
    return release.promise;
  });
  const first = owned(() => f.invoke(firstRequest, firstResponse, () => undefined, initialize));
  await started.promise;
  const streamId = firstRequest.body.conversationId!;
  await owned(() => f.invoke(secondRequest, secondResponse, () => undefined, initialize));
  expect(secondRequest.body.conversationId).toBe(streamId);
  expect(received).toHaveBeenCalledWith({ streamId, conversationId: streamId, status: 'existing' });
  expect(initialize).toHaveBeenCalledTimes(1);
  expect((await manager.getJob(streamId))?.abortController.signal.aborted).toBe(false);
  expect(f.tickets.size).toBe(1);
  await manager.abortJob(streamId);
  release.reject(new Error('fixture finished'));
  await first;
  expect(f.tickets.size).toBe(0);
});

test('an actual current initialization failure still reaches its own stream and releases its request', async () => {
  const { manager } = managerFixture();
  const f = controllerFixture(manager);
  const req = requestFixture('failed-user');
  const started = deferred<void>();
  const failure = deferred<never>();
  const generation = owned(() =>
    f.invoke(
      req,
      responseFixture(),
      () => undefined,
      async () => {
        started.resolve();
        return failure.promise;
      },
    ),
  );
  await started.promise;
  const errors = jest.fn();
  const subscription = await manager.subscribe(
    'controller-conversation',
    () => undefined,
    undefined,
    errors,
  );
  failure.reject(new Error('fixture initialization failure'));
  await generation;
  expect(errors).toHaveBeenCalledTimes(1);
  expect(JSON.parse(errors.mock.calls[0][0])).toMatchObject({
    code: 'AGENT_INITIALIZATION_FAILED',
    message: expect.any(String),
  });
  expect(await manager.getJobStatus('controller-conversation')).toBe('error');
  expect(f.cleaned).toEqual([req]);
  expect(f.tickets.size).toBe(0);
  subscription!.unsubscribe();
});

test.each(['resolve', 'reject'] as const)(
  'actual controller: aborted initialization may %s late without poisoning the next same-conversation job',
  async (settlement) => {
    const { manager } = managerFixture();
    const f = controllerFixture(manager);
    const oldRequest = requestFixture('old-user');
    const newRequest = requestFixture('new-user');
    const oldStarted = deferred<void>();
    const newStarted = deferred<void>();
    const oldRelease = deferred<void>();
    const newRelease = deferred<void>();
    const oldClient = { name: 'old-client' };
    const first = owned(() =>
      f.invoke(
        oldRequest,
        responseFixture(),
        () => undefined,
        async ({ signal }: { signal: AbortSignal }) => {
          oldStarted.resolve();
          await oldRelease.promise;
          await manager.emitError('controller-conversation', 'old callback failure');
          if (settlement === 'reject') signal.throwIfAborted();
          return { client: oldClient };
        },
      ),
    );
    await oldStarted.promise;
    await manager.abortJob('controller-conversation');
    const second = owned(() =>
      f.invoke(
        newRequest,
        responseFixture(),
        () => undefined,
        async ({ signal }: { signal: AbortSignal }) => {
          newStarted.resolve();
          await newRelease.promise;
          signal.throwIfAborted();
          return { client: { name: 'new-client' } };
        },
      ),
    );
    await newStarted.promise;
    const current = (await manager.getJob('controller-conversation'))!;
    const mcp = getMCPRequestContext(newRequest)!;
    const error = jest.fn();
    const done = jest.fn();
    const subscription = await manager.subscribe(current.streamId, () => undefined, done, error);
    oldRelease.resolve();
    await first;
    expect(manager.isCurrentJob(current)).toBe(true);
    expect(current.abortController.signal.aborted).toBe(false);
    expect((await manager.getJob(current.streamId))!.metadata.userMessage!.messageId).toBe(
      'new-user',
    );
    expect(error).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(f.cleaned).toContain(oldRequest);
    expect(f.cleaned).not.toContain(newRequest);
    expect(getMCPRequestContext(newRequest)).toBe(mcp);
    expect(f.tickets.size).toBe(1);
    if (settlement === 'resolve') expect(f.disposed).toHaveBeenCalledWith(oldClient);
    expect(f.disposed).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'new-client' }));
    await manager.abortJob(current.streamId);
    newRelease.resolve();
    await second;
    subscription!.unsubscribe();
    expect(f.tickets.size).toBe(0);
  },
);

test('a second Chatflow request cannot replace or abort its running stream', async () => {
  const { manager } = managerFixture();
  const streamId = 'serial-chatflow-stream';
  const options = { rejectIfRunning: true };
  const [first, second] = await owned(() =>
    Promise.allSettled([
      manager.createJob(streamId, userId, streamId, options),
      manager.createJob(streamId, userId, streamId, options),
    ]),
  );
  expect(first.status).toBe('fulfilled');
  expect(second).toMatchObject({ status: 'rejected', reason: { code: 'WORKFLOW_CHAT_BUSY' } });
  if (first.status !== 'fulfilled') throw first.reason;
  expect(first.value.abortController.signal.aborted).toBe(false);
  await manager.runWithJob(first.value, () => manager.completeJob(streamId));
  await expect(
    owned(() => manager.createJob(streamId, userId, streamId, options)),
  ).resolves.toBeDefined();
});
