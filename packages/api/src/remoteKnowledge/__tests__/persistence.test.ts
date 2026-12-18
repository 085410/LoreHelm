import net from 'node:net';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage } from '@lorehelm/data-schemas';
import { modelCapabilitySelection, workflowNodeSchema } from '@lorehelm/data-provider';
import type { IAgent } from '@lorehelm/data-schemas';
import { agentCreateSchema, agentUpdateSchema } from '../../agents/validation';

let database: MongoMemoryServer;
let port: number;
const actor = {
  tenantId: 'ontology-persistence-fixture',
  userId: new mongoose.Types.ObjectId().toString(),
};
const methods = createMethods(mongoose);
const sourceIds = ['lorepier-default', 'environmental-documents'];

beforeAll(async () => {
  database = await MongoMemoryServer.create();
  port = database.instanceInfo!.port;
  await mongoose.connect(database.getUri());
  createModels(mongoose);
});

afterAll(async () => {
  await mongoose.disconnect();
  await database?.stop();
  if (!port) return;
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

test('Agent selections survive create, fresh reads, unrelated edits, explicit disabling, and version history', async () => {
  await tenantStorage.run(actor, async () => {
    const payload = agentCreateSchema.parse({
      name: 'Ontology fixture',
      provider: 'openAI',
      model: 'fixture',
      ontologySourceIds: sourceIds,
    });
    const created = await methods.createAgent({
      ...payload,
      id: 'ontology_persistence_fixture',
      author: actor.userId,
      tenantId: actor.tenantId,
    });
    expect(created.ontologySourceIds).toEqual(sourceIds);
    const changed = await methods.updateAgent(
      { id: created.id },
      agentUpdateSchema.parse({ greeting: 'Independent edit' }),
      { expectedConfigVersion: created.configVersion ?? 0, updatingUserId: actor.userId },
    );
    expect(changed?.ontologySourceIds).toEqual(sourceIds);
    const fresh = await mongoose.models.Agent.findOne({ id: created.id }).lean<IAgent>();
    expect(fresh?.ontologySourceIds).toEqual(sourceIds);
    const disabled = await methods.updateAgent(
      { id: created.id },
      agentUpdateSchema.parse({ ontologySourceIds: [] }),
      { expectedConfigVersion: changed?.configVersion ?? 0, updatingUserId: actor.userId },
    );
    expect(disabled?.ontologySourceIds).toEqual([]);
    expect(disabled?.versions?.some((version) => version.ontologySourceIds?.length === 2)).toBe(
      true,
    );
  });
});

test('legacy Agent creation defaults off and unrelated update payloads never clear persisted choices', () => {
  expect(
    agentCreateSchema.parse({ provider: 'openAI', model: 'fixture' }).ontologySourceIds,
  ).toEqual([]);
  expect(agentUpdateSchema.parse({ name: 'Changed title' })).not.toHaveProperty(
    'ontologySourceIds',
  );
});

test.each(['llm', 'agent'] as const)(
  '%s node selections survive strict schema and JSON persistence',
  (type) => {
    const node = {
      id: 'ontology_node',
      name: 'Ontology',
      type,
      inputs: {},
      config: { prompt: 'Explain the business context.', ontologySourceIds: sourceIds },
    };
    const saved = workflowNodeSchema.parse(node);
    const restored = workflowNodeSchema.parse(JSON.parse(JSON.stringify(saved)));
    if (restored.type !== 'llm' && restored.type !== 'agent')
      throw new Error('Unexpected node type');
    expect(restored.config.ontologySourceIds).toEqual(sourceIds);
    const legacy = workflowNodeSchema.parse({ ...node, config: { prompt: 'Legacy prompt' } });
    if (legacy.type !== 'llm' && legacy.type !== 'agent') throw new Error('Unexpected node type');
    expect(legacy.config.ontologySourceIds ?? []).toEqual([]);
  },
);

test.each([
  { ids: ['../other'] },
  { ids: ['invalid_source'] },
  { ids: ['lorepier-default', 'lorepier-default'] },
  { ids: Array.from({ length: 9 }, (_, index) => `source-${index}`) },
])('rejects malformed, duplicate or excessive source selections: $ids', ({ ids }) => {
  expect(agentCreateSchema.safeParse({ ontologySourceIds: ids }).success).toBe(false);
  expect(agentUpdateSchema.safeParse({ ontologySourceIds: ids }).success).toBe(false);
});

test('model tool capability filtering retains explicit ontology context selections', () => {
  expect(
    modelCapabilitySelection(
      { defaultWebSearch: false, tools: false },
      { mcp: ['server'], ontologySourceIds: sourceIds },
    ),
  ).toMatchObject({ mcp: [], ontologySourceIds: sourceIds });
});
