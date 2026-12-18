import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage } from '@lorehelm/data-schemas';
import { FileContext, FileSources } from '@lorehelm/data-provider';
import type { Agent, AgentAvatarUpload } from '@lorehelm/data-provider';
import {
  createAgentPortraitRouter,
  resolveWorkbenchAvatar,
  findPortraitAgent,
} from '../../src/agents/portrait';
import { createWorkbenchService } from '../../src/workflows/workbench';
import { createWorkflowService } from '../../src/workflows/service';
import { stopFixtureMongo } from '../fixtures/providers';

jest.setTimeout(30000);
const owner = { tenantId: 'portrait-fixture', userId: String(new mongoose.Types.ObjectId()) };
const other = { ...owner, userId: String(new mongoose.Types.ObjectId()) };
const agent = { id: 'portrait-agent', name: '头像验收', author: owner.userId } as Agent;
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
});
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});
afterEach(async () => {
  for (const collection of Object.values(mongoose.connection.collections))
    await collection.deleteMany({});
});
async function asset(): Promise<AgentAvatarUpload> {
  const fileId = randomUUID();
  const value: AgentAvatarUpload = {
    kind: 'upload',
    fileId,
    filepath: `/images/fixture/${fileId}.png`,
    source: FileSources.local,
  };
  await mongoose.model('File').create({
    tenantId: owner.tenantId,
    user: owner.userId,
    file_id: fileId,
    filename: 'avatar.png',
    filepath: value.filepath,
    source: value.source,
    context: FileContext.avatar,
    type: 'image/png',
    bytes: 10,
  });
  return value;
}

test('only the uploader in the same tenant can newly bind an avatar; paths and sources are verified', async () => {
  const value = await asset();
  await expect(resolveWorkbenchAvatar(mongoose, owner, value)).resolves.toEqual({
    filepath: value.filepath,
    source: value.source,
  });
  for (const identity of [other, { ...owner, tenantId: 'foreign' }])
    await expect(resolveWorkbenchAvatar(mongoose, identity, value)).rejects.toMatchObject({
      status: 403,
    });
  await expect(
    resolveWorkbenchAvatar(mongoose, owner, { ...value, filepath: '/images/other.png' }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    resolveWorkbenchAvatar(mongoose, owner, { ...value, source: FileSources.s3 }),
  ).rejects.toMatchObject({ status: 403 });
});

test('a saved replacement remains a draft until publication and preserves the previous release and image', async () => {
  const bench = createWorkbenchService(mongoose);
  const initial = await bench.get(owner, agent);
  const flows = createWorkflowService(mongoose, {
    preparePublication: async (_actor, definition) => definition,
  });
  const version = await flows.sealDefinition(owner, {
    name: '头像隔离',
    sourceRevision: 1,
    purpose: 'dependency',
    definition: {
      schemaVersion: 1,
      nodes: [
        {
          id: 'output',
          type: 'output',
          name: '输出',
          config: {},
          inputs: { text: { kind: 'literal', value: '验收' } },
        },
      ],
      edges: [],
    },
  });
  const first = await asset();
  await mongoose.model('Agent').collection.insertOne({
    id: agent.id,
    tenantId: owner.tenantId,
    author: new mongoose.Types.ObjectId(owner.userId),
  });
  const saved = await bench.save(owner, agent.id, initial.revision, {
    ...initial.config,
    avatar: first,
  });
  await bench.commit(owner, agent.id, saved.revision, saved.config, version);
  expect((await findPortraitAgent(mongoose, owner.tenantId, first.filepath))?.id).toBe(agent.id);
  expect(await findPortraitAgent(mongoose, 'foreign', first.filepath)).toBeNull();
  const second = await asset();
  const draft = await bench.save(owner, agent.id, saved.revision, {
    ...saved.config,
    avatar: second,
  });
  expect((await bench.release(owner, agent.id))?.avatar?.filepath).toBe(first.filepath);
  expect(await findPortraitAgent(mongoose, owner.tenantId, second.filepath)).toBeNull();
  await bench.commit(owner, agent.id, draft.revision, draft.config, version);
  expect((await bench.release(owner, agent.id))?.avatar?.filepath).toBe(second.filepath);
  expect((await findPortraitAgent(mongoose, owner.tenantId, second.filepath))?.id).toBe(agent.id);
  expect(await mongoose.model('File').countDocuments({ tenantId: owner.tenantId })).toBe(2);
});

test('authorized workbench collaboration can retain an existing avatar but cannot bind another user upload', async () => {
  const bench = createWorkbenchService(mongoose);
  const initial = await bench.get(owner, agent);
  const value = await asset();
  await expect(
    bench.save(other, agent.id, initial.revision, { ...initial.config, avatar: value }),
  ).rejects.toMatchObject({ status: 403 });
  const saved = await bench.save(owner, agent.id, initial.revision, {
    ...initial.config,
    avatar: value,
  });
  const retained = await bench.save(other, agent.id, saved.revision, {
    ...saved.config,
    description: '协作修改',
  });
  expect(retained.config.avatar).toEqual(value);
});

test('upload route checks author permission and tenant context before accepting an asset', async () => {
  const app = express();
  const render = jest.fn();
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: owner.userId, tenantId: owner.tenantId } });
    tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, next);
  });
  app.use(createAgentPortraitRouter({ mongoose, canAuthor: async () => false, render }));
  await request(app).post('/').expect(403);
  expect(render).not.toHaveBeenCalled();
  expect(await mongoose.model('File').countDocuments()).toBe(0);
});
