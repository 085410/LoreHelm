jest.mock('@langchain/mistralai', () => ({}));
import { randomUUID } from 'crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createModels,
  createMethods,
  getTenantId,
  getUserId,
  tenantStorage,
  SYSTEM_TENANT_ID,
} from '@lorehelm/data-schemas';
import { GenerationJobManagerClass } from '../../src/stream/GenerationJobManager';
import {
  createGenerationPersistenceContext,
  bindGenerationResponseIdentity,
} from '../../src/stream/persistence';

type Identity = ReturnType<typeof createGenerationPersistenceContext>;
let mongo: MongoMemoryServer;
const managers: GenerationJobManagerClass[] = [];
const userId = String(new mongoose.Types.ObjectId());
const originalStrict = process.env.TENANT_ISOLATION_STRICT;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  await mongoose.models.Message.init();
}, 30000);

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.destroy()));
  await mongoose.models.Message.collection.deleteMany({});
  if (originalStrict == null) delete process.env.TENANT_ISOLATION_STRICT;
  else process.env.TENANT_ISOLATION_STRICT = originalStrict;
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function fixture(
  tenantId = 'tenant-a',
  messageId = randomUUID(),
  conversationId = randomUUID(),
) {
  const manager = new GenerationJobManagerClass({ cleanupOnComplete: false });
  managers.push(manager);
  const { job, identity } = await tenantStorage.run({ tenantId, userId }, async () => {
    const job = await manager.createJob(randomUUID(), userId, conversationId);
    return {
      job,
      identity: bindGenerationResponseIdentity(createGenerationPersistenceContext(job), messageId),
    };
  });
  await manager.updateMetadata(job.streamId, {
    responseMessageId: messageId,
    userMessage: { messageId: 'parent', text: 'UAT request', conversationId },
  });
  manager.setContentParts(job.streamId, [{ type: 'text', text: 'partial body' }]);
  const methods = createMethods(mongoose);
  const save = (unfinished: boolean, text: string, ctx: Identity = identity) =>
    methods.saveMessage(
      ctx,
      {
        messageId,
        conversationId,
        user: userId,
        sender: 'Assistant',
        isCreatedByUser: false,
        unfinished,
        text,
        metadata: { resultDelivery: { status: unfinished ? 'PARTIAL' : 'COMPLETE' } },
      },
      unfinished ? { writeMode: 'partial' } : undefined,
    );
  const records = () => mongoose.models.Message.collection.find({ messageId }).toArray();
  return { manager, job, identity, save, records, methods, conversationId, messageId };
}

async function disconnect(f: Awaited<ReturnType<typeof fixture>>) {
  const subscription = await f.manager.subscribe(f.job.streamId, () => {});
  expect(subscription).not.toBeNull();
  subscription!.unsubscribe();
}

async function expectComplete(f: Awaited<ReturnType<typeof fixture>>, text = 'final body') {
  const docs = await f.records();
  expect(docs).toHaveLength(1);
  expect(docs[0]).toMatchObject({
    tenantId: f.identity.tenantId,
    user: userId,
    conversationId: f.conversationId,
    messageId: f.messageId,
    unfinished: false,
    text,
    metadata: { resultDelivery: { status: 'COMPLETE' } },
  });
  expect(
    await mongoose.models.Message.collection.countDocuments({ tenantId: { $exists: false } }),
  ).toBe(0);
}

test('normal final persistence is tenant-qualified even outside its original ALS context', async () => {
  const f = await fixture();
  expect(getTenantId()).toBeUndefined();
  await f.save(false, 'final body');
  await f.manager.completeJob(f.job.streamId);
  await expectComplete(f);
});

test.each(['true', 'false'])(
  'disconnect restores authenticated ALS, reconnects and completes (strict=%s)',
  async (strict) => {
    process.env.TENANT_ISOLATION_STRICT = strict;
    const f = await fixture();
    const first = deferred<void>();
    const second = deferred<void>();
    let calls = 0;
    f.job.emitter.on('allSubscribersLeft', async () => {
      expect(getTenantId()).toBe(f.identity.tenantId);
      expect(getUserId()).toBe(userId);
      calls++;
      await f.save(true, `partial ${calls}`);
      (calls === 1 ? first : second).resolve();
    });
    await disconnect(f);
    await first.promise;
    expect((await f.records())[0]).toMatchObject({ tenantId: 'tenant-a', unfinished: true });
    await disconnect(f);
    await second.promise;
    await f.save(false, 'final body');
    await f.manager.completeJob(f.job.streamId);
    await expectComplete(f);
  },
);

test('in-flight and late partial saves cannot roll back a final message', async () => {
  const f = await fixture();
  const started = deferred<void>();
  const release = deferred<void>();
  const finished = deferred<void>();
  f.job.emitter.on('allSubscribersLeft', async () => {
    started.resolve();
    await release.promise;
    await f.save(true, 'late partial body');
    finished.resolve();
  });
  await disconnect(f);
  await started.promise;
  await f.save(false, 'final body');
  await f.manager.completeJob(f.job.streamId);
  release.resolve();
  await finished.promise;
  await f.save(true, 'another late callback');
  await f.methods.saveMessage(f.identity, {
    messageId: f.messageId,
    conversationId: f.conversationId,
    isCreatedByUser: false,
    unfinished: true,
    text: 'late unmarked generation partial',
  });
  await expectComplete(f);
});

test('repeated subscriber departures are serialized and stale queued callbacks stop after completion', async () => {
  const f = await fixture();
  const started = deferred<void>();
  const release = deferred<void>();
  const finished = deferred<void>();
  let calls = 0;
  f.job.emitter.on('allSubscribersLeft', async () => {
    calls++;
    started.resolve();
    await release.promise;
    await f.save(true, 'late partial body');
    finished.resolve();
  });
  const subscription = await f.manager.subscribe(f.job.streamId, () => {});
  subscription!.unsubscribe();
  await started.promise;
  subscription!.unsubscribe();
  await disconnect(f);
  await f.save(false, 'final body');
  await f.manager.completeJob(f.job.streamId);
  subscription!.unsubscribe();
  release.resolve();
  await finished.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(calls).toBe(1);
  await expectComplete(f);
});

test('concurrent initial partial/final upserts converge on one COMPLETE message', async () => {
  for (let i = 0; i < 12; i++) {
    const f = await fixture();
    await Promise.all([f.save(true, 'partial body'), f.save(false, 'final body')]);
    await expectComplete(f);
  }
});

test('two tenants with the same user, conversation and message keep independent identities', async () => {
  const messageId = randomUUID();
  const conversationId = randomUUID();
  const a = await fixture('tenant-a', messageId, conversationId);
  const b = await fixture('tenant-b', messageId, conversationId);
  const done = [deferred<void>(), deferred<void>()];
  for (const [index, f] of [a, b].entries()) {
    f.job.emitter.on('allSubscribersLeft', async () => {
      expect(getTenantId()).toBe(f.identity.tenantId);
      await f.save(true, `${f.identity.tenantId} partial`);
      done[index].resolve();
    });
  }
  await Promise.all([disconnect(a), disconnect(b)]);
  await Promise.all(done.map((item) => item.promise));
  await Promise.all([a.save(false, 'A final'), b.save(false, 'B final')]);
  await Promise.all([a.save(true, 'late A'), b.save(true, 'late B')]);
  const records = await a.records();
  expect(records).toHaveLength(2);
  expect(records.map((doc) => [doc.tenantId, doc.text, doc.unfinished]).sort()).toEqual([
    ['tenant-a', 'A final', false],
    ['tenant-b', 'B final', false],
  ]);
  expect(
    await mongoose.models.Message.collection.countDocuments({ tenantId: { $exists: false } }),
  ).toBe(0);
});

test('persistence rejects conflicting tenant, user, conversation and missing generation identity', async () => {
  const f = await fixture();
  await expect(
    tenantStorage.run({ tenantId: 'tenant-b', userId }, async () => f.save(true, 'cross tenant')),
  ).rejects.toThrow('tenant');
  await expect(
    tenantStorage.run({ tenantId: 'tenant-a', userId: 'different-user' }, async () =>
      f.save(true, 'cross user'),
    ),
  ).rejects.toThrow('identity');
  await expect(
    f.save(true, 'cross conversation', {
      ...f.identity,
      generation: { ...f.identity.generation, conversationId: randomUUID() },
    }),
  ).rejects.toThrow('identity');
  await expect(
    f.methods.saveMessage(
      { userId },
      {
        messageId: f.messageId,
        conversationId: f.conversationId,
        unfinished: true,
      },
      { writeMode: 'partial' },
    ),
  ).rejects.toThrow('trusted generation');
  expect(await f.records()).toHaveLength(0);
});

test('job creation rejects a user mismatch and identity capture rejects tenantless/system jobs', async () => {
  const manager = new GenerationJobManagerClass();
  managers.push(manager);
  await expect(
    tenantStorage.run({ tenantId: 'tenant-a', userId: 'another-user' }, async () =>
      manager.createJob('mismatch', userId, randomUUID()),
    ),
  ).rejects.toThrow('execution user');
  const job = await manager.createJob('unscoped', userId, randomUUID());
  expect(() => createGenerationPersistenceContext(job)).toThrow('authenticated');
  await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID, userId }, async () => {
    const systemJob = await manager.createJob('system', userId, randomUUID());
    expect(() => createGenerationPersistenceContext(systemJob)).toThrow('authenticated');
  });
});

test('the actual response identity replaces preliminary metadata without creating a provisional message', async () => {
  const f = await fixture();
  await f.manager.updateMetadata(f.job.streamId, { responseMessageId: 'provisional_' });
  const done = deferred<void>();
  f.job.emitter.on('allSubscribersLeft', async () => {
    await f.save(true, 'actual partial body');
    done.resolve();
  });
  await disconnect(f);
  await done.promise;
  await f.manager.updateMetadata(f.job.streamId, { responseMessageId: f.messageId });
  await f.save(false, 'final body');
  await expectComplete(f);
  expect(
    await mongoose.models.Message.collection.countDocuments({ messageId: 'provisional_' }),
  ).toBe(0);
  await expect(
    f.methods.saveMessage(
      f.identity,
      {
        messageId: 'provisional_',
        conversationId: f.conversationId,
        isCreatedByUser: false,
        unfinished: true,
      },
      { writeMode: 'partial' },
    ),
  ).rejects.toThrow('identity');
});

test('replacing a stream discards queued callbacks from its previous job identity', async () => {
  const f = await fixture();
  const started = deferred<void>();
  const release = deferred<void>();
  const finished = deferred<void>();
  let calls = 0;
  f.job.emitter.on('allSubscribersLeft', async () => {
    calls++;
    started.resolve();
    await release.promise;
    await f.save(true, 'old job partial');
    finished.resolve();
  });
  const subscriber = await f.manager.subscribe(f.job.streamId, () => {});
  subscriber!.unsubscribe();
  await started.promise;
  subscriber!.unsubscribe();
  await tenantStorage.run({ tenantId: 'tenant-a', userId }, async () =>
    f.manager.createJob(f.job.streamId, userId, f.conversationId),
  );
  release.resolve();
  await finished.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(calls).toBe(1);
  expect((await f.records())[0]).toMatchObject({ tenantId: 'tenant-a', text: 'old job partial' });
});
