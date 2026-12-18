jest.mock('@langchain/mistralai', () => ({}));
jest.setTimeout(30000);
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, tenantStorage, runAsSystem } from '@lorehelm/data-schemas';
import {
  persistFirstHistoryQuestion,
  completeHistoryImport,
} from '../../src/conversations/history';
import { stopFixtureMongo } from '../fixtures/providers';

let mongo: MongoMemoryServer;
let db: ReturnType<typeof createMethods>;
const user = new mongoose.Types.ObjectId().toString();
const tenant = 'history-quota-fixture';
const within = <T>(
  fn: () => Promise<T>,
  selectedTenant = tenant,
  selectedUser = user,
): Promise<T> =>
  tenantStorage.run({ tenantId: selectedTenant, userId: selectedUser }, async () => fn());
const create = (id = randomUUID()) =>
  db.saveConvo({ userId: user }, { conversationId: id, endpoint: 'openAI' });
async function legacy(count: number) {
  const ids = Array.from({ length: count }, () => randomUUID());
  await mongoose.models.Conversation.insertMany(
    ids.map((conversationId) => ({
      conversationId,
      user,
      endpoint: 'openAI',
      title: '旧会话 keyword',
      updatedAt: new Date('2020-01-01T00:00:00Z'),
      createdAt: new Date('2019-01-01T00:00:00Z'),
    })),
    { timestamps: false },
  );
  return ids;
}
beforeAll(async () => {
  process.env.MEILI_HOST = '';
  process.env.MEILI_MASTER_KEY = '';
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
    instance: { dbName: 'history_quota_fixture' },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  db = createMethods(mongoose);
}, 30000);
beforeEach(async () =>
  runAsSystem(async () => {
    await mongoose.models.Conversation.deleteMany({});
    await mongoose.models.Message.deleteMany({});
  }),
);
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

test('29 to 30 succeeds; concurrent requests cannot create a 31st; duplicate ID consumes once', async () =>
  within(async () => {
    await legacy(29);
    const id = randomUUID();
    const same = await Promise.all(Array.from({ length: 8 }, () => create(id)));
    expect(same.every(Boolean)).toBe(true);
    expect(await db.getConversationHistoryUsage(user)).toEqual({ current: 30, limit: 30 });
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => create()));
    expect(
      attempts.every(
        (r) =>
          r.status === 'rejected' &&
          r.reason.code === 'CONVERSATION_HISTORY_LIMIT' &&
          r.reason.current === 30,
      ),
    ).toBe(true);
  }));

test('atomic slots cap simultaneous first inserts on standalone MongoDB', async () =>
  within(async () => {
    const results = await Promise.allSettled(Array.from({ length: 36 }, () => create()));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(30);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(6);
    expect((await db.getConversationHistoryUsage(user)).current).toBe(30);
  }));

test('over-limit legacy history remains fully paginated, searchable and editable; archive retains quota, deletion frees it', async () =>
  within(async () => {
    const ids = await legacy(35);
    const all: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await db.getConvosByCursor(user, { cursor, limit: 7 });
      all.push(...page.conversations.map((c) => c.conversationId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(all).size).toBe(35);
    const before = await db.getConvo(user, ids[0]);
    const matches: string[] = [];
    cursor = null;
    do {
      const page = await db.getConvosByCursor(user, { cursor, limit: 9, search: 'keyword' });
      matches.push(...page.conversations.map((c) => c.conversationId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(matches).size).toBe(35);
    expect((await db.getConvo(user, ids[0]))?.updatedAt).toEqual(before?.updatedAt);
    await db.saveConvo(
      { userId: user },
      { conversationId: ids[0], title: '继续旧会话', isArchived: true },
    );
    expect((await db.getConversationHistoryUsage(user)).current).toBe(35);
    for (const id of ids.slice(0, 6))
      await db.deleteConvos(user, { conversationId: id, endpoint: 'openAI' });
    expect((await db.getConversationHistoryUsage(user)).current).toBe(29);
    await create();
    expect((await db.getConversationHistoryUsage(user)).current).toBe(30);
  }));

test('real temporary conversations do not occupy history until explicitly saved', async () =>
  within(async () => {
    const ids = Array.from({ length: 31 }, () => randomUUID());
    for (const id of ids)
      await db.saveConvo(
        { userId: user, isTemporary: true },
        { conversationId: id, endpoint: 'openAI' },
      );
    expect((await db.getConversationHistoryUsage(user)).current).toBe(0);
    for (const id of ids.slice(0, 30))
      await db.saveConvo(
        { userId: user, isTemporary: false },
        { conversationId: id, endpoint: 'openAI' },
      );
    await expect(
      db.saveConvo({ userId: user, isTemporary: false }, { conversationId: ids[30] }),
    ).rejects.toMatchObject({ code: 'CONVERSATION_HISTORY_LIMIT', current: 30 });
    expect((await db.getConvo(user, ids[30]))?.isTemporary).toBe(true);
  }));

test('multi-import rejects the whole batch before messages when capacity is insufficient; fork/duplicate share the same guard', async () =>
  within(async () => {
    await legacy(29);
    await expect(
      db.bulkSaveConvos(
        [0, 1].map(() => ({
          user,
          conversationId: randomUUID(),
          endpoint: 'openAI',
          historySlot: 99,
        })),
      ),
    ).rejects.toMatchObject({ code: 'CONVERSATION_HISTORY_LIMIT', current: 29 });
    expect((await db.getConversationHistoryUsage(user)).current).toBe(29);
    await db.bulkSaveConvos([
      { user, conversationId: randomUUID(), endpoint: 'openAI', title: '复制或 fork' },
    ]);
    await expect(
      db.bulkSaveConvos([{ user, conversationId: randomUUID(), endpoint: 'openAI' }]),
    ).rejects.toMatchObject({ code: 'CONVERSATION_HISTORY_LIMIT' });
  }));

test('failed first persistence rolls back only its new row and retry does not leave a ghost', async () =>
  within(async () => {
    await legacy(28);
    const old = await create();
    const id = randomUUID();
    const input = {
      userId: user,
      conversationId: id,
      messageId: randomUUID(),
      text: '首个问题',
      endpoint: 'openAI',
    };
    const fail = {
      ...db,
      saveMessage: jest.fn(async () => {
        throw new Error('fixture write failure');
      }),
    };
    await expect(persistFirstHistoryQuestion(fail, input)).rejects.toThrow('fixture write failure');
    expect(await db.getConvo(user, id)).toBeNull();
    expect(old).toBeTruthy();
    await persistFirstHistoryQuestion(db, input);
    await persistFirstHistoryQuestion(db, input);
    expect(await db.getMessages({ user, conversationId: id })).toHaveLength(1);
    expect((await db.getConversationHistoryUsage(user)).current).toBe(30);
    const save = jest.spyOn(db, 'saveMessage');
    await expect(
      persistFirstHistoryQuestion(db, {
        ...input,
        conversationId: randomUUID(),
        endpoint: 'openAI',
      }),
    ).rejects.toMatchObject({ code: 'CONVERSATION_HISTORY_LIMIT' });
    expect(save).not.toHaveBeenCalled();
    save.mockRestore();
  }));

test('failed imported message persistence rolls back its new conversations and releases capacity', async () =>
  within(async () => {
    await legacy(29);
    await expect(
      completeHistoryImport({
        save: () => db.bulkSaveConvos([{ user, conversationId: randomUUID(), endpoint: 'openAI' }]),
        saveMessages: async () => {
          throw new Error('fixture import failure');
        },
        saveTags: async () => {},
        rollback: (ids) => db.deleteConvos(user, { _id: { $in: ids } }),
      }),
    ).rejects.toThrow('fixture import failure');
    expect((await db.getConversationHistoryUsage(user)).current).toBe(29);
    await create();
    expect((await db.getConversationHistoryUsage(user)).current).toBe(30);
  }));

test('same user in different tenants and different users have independent quotas; spoofed tenant is rejected', async () => {
  await within(async () => {
    await legacy(30);
    await expect(create()).rejects.toMatchObject({ code: 'CONVERSATION_HISTORY_LIMIT' });
  });
  await within(async () => {
    await create();
    expect((await db.getConversationHistoryUsage(user)).current).toBe(1);
    await expect(
      db.saveConvo({ userId: user }, { conversationId: randomUUID(), tenantId: tenant }),
    ).rejects.toThrow();
  }, 'other-tenant');
  const other = new mongoose.Types.ObjectId().toString();
  await within(async () => {
    await db.saveConvo({ userId: other }, { conversationId: randomUUID(), user });
    expect((await db.getConversationHistoryUsage(other)).current).toBe(1);
  });
});

test('no-upsert temporary conversion cannot bypass quota; no-upsert metadata never creates blank history', async () =>
  within(async () => {
    const id = randomUUID();
    await db.saveConvo({ userId: user, isTemporary: true }, { conversationId: id });
    await legacy(30);
    await expect(
      db.saveConvo(
        { userId: user, isTemporary: false },
        { conversationId: id },
        { noUpsert: true },
      ),
    ).rejects.toMatchObject({ code: 'CONVERSATION_HISTORY_LIMIT', current: 30 });
    expect((await db.getConvo(user, id))?.isTemporary).toBe(true);
    expect(
      await db.saveConvo(
        { userId: user },
        { conversationId: randomUUID(), title: 'metadata only' },
        { noUpsert: true },
      ),
    ).toBeNull();
    expect((await db.getConversationHistoryUsage(user)).current).toBe(30);
  }));

test('cursor pagination covers null, missing, malformed and future timestamps without dropping valid conversations', async () =>
  within(async () => {
    const timestamps = [
      new Date('2026-11-10'),
      new Date('2020-01-01'),
      null,
      undefined,
      'bad-date',
      new Date('2030-01-01'),
    ];
    const rows = timestamps.map((updatedAt) => ({
      _id: new mongoose.Types.ObjectId(),
      tenantId: tenant,
      user,
      conversationId: randomUUID(),
      title: 'date fixture',
      createdAt: new Date('2019-01-01'),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    }));
    await mongoose.models.Conversation.collection.insertMany(rows);
    for (const sortDirection of ['asc', 'desc']) {
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await db.getConvosByCursor(user, { cursor, limit: 2, sortDirection });
        ids.push(...page.conversations.map((c) => c.conversationId));
        cursor = page.nextCursor;
        expect(ids.length).toBeLessThanOrEqual(rows.length);
      } while (cursor);
      expect(ids).toHaveLength(rows.length);
      expect(new Set(ids).size).toBe(rows.length);
    }
  }));

for (const action of ['delete', 'temporary']) {
  test(`an existing update cannot recreate an unmetered history when concurrent ${action} frees a slot`, async () =>
    within(async () => {
      const ids = await legacy(30);
      const Conversation = mongoose.models.Conversation;
      const original = Conversation.findOneAndUpdate.bind(Conversation);
      const spy = jest.spyOn(Conversation, 'findOneAndUpdate').mockImplementationOnce((...args) => {
        const query = original(...args);
        const execute = query.exec.bind(query);
        query.exec = async () => {
          if (action === 'delete') await Conversation.deleteOne({ user, conversationId: ids[0] });
          else
            await Conversation.updateOne(
              { user, conversationId: ids[0] },
              { $set: { isTemporary: true }, $unset: { historySlot: 1 } },
            );
          await create();
          return execute();
        };
        return query;
      });
      try {
        const result = await db.saveConvo(
          { userId: user, isTemporary: false },
          { conversationId: ids[0], title: 'concurrent continued conversation' },
        );
        expect(result).toBeNull();
        expect((await db.getConversationHistoryUsage(user)).current).toBe(30);
        if (action === 'delete') expect(await db.getConvo(user, ids[0])).toBeNull();
        else expect((await db.getConvo(user, ids[0]))?.isTemporary).toBe(true);
      } finally {
        spy.mockRestore();
      }
    }));
}
