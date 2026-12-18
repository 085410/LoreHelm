import net from 'node:net';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage } from '@lorehelm/data-schemas';
import { agentCreateSchema, agentUpdateSchema } from '../../src/agents/validation';

let database: MongoMemoryServer;
let port: number;
const actor = { tenantId: 'greeting-fixture', userId: new mongoose.Types.ObjectId().toString() };
const methods = createMethods(mongoose);
beforeAll(async () => {
  database = await MongoMemoryServer.create();
  port = database.instanceInfo!.port;
  await mongoose.connect(database.getUri());
  createModels(mongoose);
});
afterAll(async () => {
  await mongoose.disconnect();
  await database.stop();
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});
test('opening text and suggested questions survive real Agent saves, refreshes and versioned updates', async () => {
  await tenantStorage.run(actor, async () => {
    const initial = agentCreateSchema.parse({
      name: '个人测试智能体',
      model: 'fixture',
      provider: 'openAI',
      greeting: '您好，请选择一个问题。',
      conversation_starters: ['分析已授权数据', '解释计算结果'],
    });
    const created = await methods.createAgent({
      ...initial,
      id: 'agent_greeting_fixture',
      author: actor.userId,
      tenantId: actor.tenantId,
    });
    expect(created.greeting).toBe(initial.greeting);
    const updated = await methods.updateAgent(
      { id: created.id },
      agentUpdateSchema.parse({
        greeting: '新的开场白 <script>仅文本</script>',
        conversation_starters: ['新的建议问题'],
      }),
      { expectedConfigVersion: created.configVersion ?? 0, updatingUserId: actor.userId },
    );
    expect(updated?.greeting).toBe('新的开场白 <script>仅文本</script>');
    const fresh = await mongoose.models.Agent.findOne({ id: created.id }).lean();
    expect(fresh?.conversation_starters).toEqual(['新的建议问题']);
    expect(
      fresh?.versions.some(
        (version: { greeting?: string }) => version.greeting === initial.greeting,
      ),
    ).toBe(true);
    await expect(
      methods.updateAgent(
        { id: created.id },
        { greeting: 'stale tab overwrite' },
        { expectedConfigVersion: 0 },
      ),
    ).rejects.toThrow();
  });
});
test('opening fields reject malformed values and preserve older records with no greeting', () => {
  expect(agentUpdateSchema.safeParse({ greeting: 7 }).success).toBe(false);
  expect(agentUpdateSchema.safeParse({ greeting: 'x'.repeat(8001) }).success).toBe(false);
  expect(
    agentCreateSchema.parse({ model: 'fixture', provider: 'openAI' }).greeting,
  ).toBeUndefined();
});

test('legacy suggested-question arrays remain editable without newly imposed count or string limits', () => {
  const legacy = Array.from({ length: 12 }, (_, index) => `${index}: ${'x'.repeat(1200)}`);
  expect(agentUpdateSchema.parse({ conversation_starters: legacy }).conversation_starters).toEqual(
    legacy,
  );
  expect(agentUpdateSchema.safeParse({ conversation_starters: [7] }).success).toBe(false);
});
