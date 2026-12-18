jest.mock('@langchain/mistralai', () => ({}));
import net from 'node:net';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createModels,
  createMethods,
  tenantStorage,
  runAsSystem,
  SystemCapabilities,
} from '@lorehelm/data-schemas';
import {
  PermissionBits,
  PrincipalModel,
  PrincipalType,
  ResourceType,
  Permissions,
  PermissionTypes,
} from '@lorehelm/data-provider';
import type { Agent } from '@lorehelm/data-provider';
import { generateCheckAccess } from '../../src/middleware/access';
import {
  createAgentAuthoringAccess,
  agentCreationWorkflowRequired,
} from '../../src/agents/authoring';
import { createDefaultWorkflowService } from '../../src/workflows/defaults';
import { createWorkflowService } from '../../src/workflows/service';
import { workflowModelBindingDigest } from '../../src/workflows/binding';
import { agentCreateSchema, agentUpdateSchema } from '../../src/agents/validation';
import {
  listAdministrableAgentIds,
  listOtherPlatformAuthoredAgentIds,
  tenantAdministratorScope,
} from '../../src/authorization/administrator';

const tenant = 'personal-authoring-tenant';
const ids = {
  owner: new mongoose.Types.ObjectId(),
  peer: new mongoose.Types.ObjectId(),
  admin: new mongoose.Types.ObjectId(),
};
let mongo: MongoMemoryServer;
let methods: ReturnType<typeof createMethods>;
let access: ReturnType<typeof createAgentAuthoringAccess>;
const who = (name: keyof typeof ids = 'owner', tenantId = tenant) => ({
  id: String(ids[name]),
  role: name === 'admin' ? 'ADMIN' : 'USER',
  tenantId,
});
async function permission(userId: string, resourceId: string | { toString(): string }, bits = 15) {
  await mongoose.models.AclEntry.create({
    principalType: PrincipalType.USER,
    principalId: new mongoose.Types.ObjectId(userId),
    principalModel: PrincipalModel.USER,
    resourceType: ResourceType.AGENT,
    resourceId: new mongoose.Types.ObjectId(String(resourceId)),
    permBits: bits,
    tenantId: tenant,
  });
}
function app(user = who()) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { user });
    tenantStorage.run({ tenantId: user.tenantId, userId: user.id }, next);
  });
  const use = generateCheckAccess({
    permissionType: PermissionTypes.AGENTS,
    permissions: [Permissions.USE],
    getRoleByName: async (role: string) => ({
      name: role,
      permissions: { AGENTS: { USE: true, CREATE: false } },
    }),
  });
  app.post('/agents', use, access.create, async (req, res, next) => {
    try {
      const value = agentCreateSchema.parse(req.body);
      const agent = await methods.createAgent({
        ...value,
        id: `agent_${new mongoose.Types.ObjectId()}`,
        author: user.id,
        sourceType: 'TENANT_MANAGED',
        workflowRequired: agentCreationWorkflowRequired(req.body.orchestrationMode),
        tenantId: user.tenantId,
        tools: [],
      });
      await permission(user.id, agent._id);
      res.status(201).json({
        id: agent.id,
        author: agent.author,
        tenantId: agent.tenantId,
        sourceType: agent.sourceType,
        configVersion: agent.configVersion ?? 0,
      });
    } catch (error) {
      next(error);
    }
  });
  app.get('/agents/:id/expanded', use, access.resource(PermissionBits.EDIT), async (req, res) => {
    res.json(await methods.getAgent({ id: req.params.id, tenantId: user.tenantId }));
  });
  app.patch('/agents/:id', use, access.resource(PermissionBits.EDIT), async (req, res, next) => {
    try {
      const { expectedConfigVersion, ...value } = agentUpdateSchema.parse(req.body);
      const updated = await methods.updateAgent(
        { id: req.params.id, tenantId: user.tenantId },
        value,
        { expectedConfigVersion, updatingUserId: user.id },
      );
      res.json(updated);
    } catch (error) {
      next(error);
    }
  });
  app.delete('/agents/:id', use, access.resource(PermissionBits.DELETE), async (req, res, next) => {
    try {
      await methods.deleteAgent({ id: req.params.id, tenantId: user.tenantId });
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  });
  app.use(
    (_error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: 'CONTROLLED_FIXTURE_FAILURE' });
    },
  );
  return app;
}
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose);
  access = createAgentAuthoringAccess({
    getAgent: (search) => methods.getAgent(search),
    canManage: async (req) => req.user!.role === 'ADMIN',
    hasPermission: async (req, agent, permissionBit) => {
      const resourceId = String(agent._id);
      if (
        (permissionBit & (PermissionBits.EDIT | PermissionBits.DELETE)) !== 0 &&
        (await listOtherPlatformAuthoredAgentIds(mongoose, req.user!.id, [resourceId])).length > 0
      ) {
        return false;
      }
      return (
        (await listAdministrableAgentIds(mongoose, req.user!.id, req.user!.role, [resourceId]))
          .length > 0 ||
        methods.hasPermission(
          [
            {
              principalType: PrincipalType.USER,
              principalId: new mongoose.Types.ObjectId(req.user!.id),
            },
          ],
          ResourceType.AGENT,
          new mongoose.Types.ObjectId(String(agent._id)),
          permissionBit,
        )
      );
    },
  });
}, 30000);
beforeEach(async () => {
  await runAsSystem(async () => {
    await mongoose.models.Agent.deleteMany({});
    await mongoose.models.AclEntry.deleteMany({});
  });
});
afterAll(async () => {
  const port = mongo.instanceInfo!.port;
  await mongoose.disconnect();
  await mongo.stop();
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});
const valid = {
  name: 'Personal agent',
  provider: 'openai',
  model: 'controlled-fixture',
  instructions: 'private instructions',
  greeting: 'Hello',
  conversation_starters: ['Explain the available evidence'],
};

test('only the designated tenant administrator receives authority over same-tenant agent records', async () => {
  const platform = new mongoose.Types.ObjectId();
  const otherTenant = `${tenant}-peer`;
  const local = new mongoose.Types.ObjectId();
  const legacyOfficial = new mongoose.Types.ObjectId();
  const official = new mongoose.Types.ObjectId();
  const outside = new mongoose.Types.ObjectId();
  await mongoose.models.User.collection.insertMany([
    {
      _id: ids.admin,
      email: 'admin@example.test',
      role: 'ADMIN',
      tenantId: tenant,
      tenantAdminSlot: true,
    },
    { _id: platform, email: 'platform@example.test', role: 'ADMIN', tenantId: tenant },
    { _id: ids.peer, email: 'peer@example.test', role: 'ADMIN', tenantId: otherTenant },
  ]);
  await mongoose.models.SystemGrant.collection.insertOne({
    principalType: PrincipalType.USER,
    principalId: platform,
    capability: SystemCapabilities.MANAGE_TENANTS,
  });
  await mongoose.models.Agent.collection.insertMany([
    { ...valid, _id: local, id: 'local', author: ids.owner, tenantId: tenant, versions: [] },
    { ...valid, _id: legacyOfficial, id: 'legacy-official', author: platform, tenantId: tenant },
    { _id: official, id: 'official', sourceType: 'PLATFORM_MANAGED', tenantId: tenant },
    { _id: outside, id: 'outside', author: ids.peer, tenantId: otherTenant },
  ]);

  const as = <T>(id: mongoose.Types.ObjectId, tenantId: string, run: () => Promise<T>) =>
    tenantStorage.run({ userId: String(id), tenantId }, run);
  try {
    await expect(
      as(ids.admin, tenant, () => listAdministrableAgentIds(mongoose, ids.admin, 'ADMIN')),
    ).resolves.toEqual([local]);
    await expect(
      as(ids.admin, tenant, () =>
        listAdministrableAgentIds(mongoose, ids.admin, 'ADMIN', [outside, legacyOfficial]),
      ),
    ).resolves.toEqual([]);
    await as(ids.admin, tenant, () => permission(String(ids.admin), legacyOfficial));
    await request(app(who('admin')))
      .patch('/agents/legacy-official')
      .send({ name: 'Denied' })
      .expect(403);
    await request(app(who('admin')))
      .delete('/agents/legacy-official')
      .expect(403);
    await expect(
      as(platform, tenant, () => tenantAdministratorScope(mongoose, platform, 'ADMIN')),
    ).resolves.toBeUndefined();
    await expect(
      as(ids.owner, tenant, () => tenantAdministratorScope(mongoose, ids.admin, 'ADMIN')),
    ).resolves.toBeUndefined();
    await expect(
      as(ids.peer, otherTenant, () => tenantAdministratorScope(mongoose, ids.peer, 'ADMIN')),
    ).resolves.toBe(otherTenant);
    await request(app(who('admin')))
      .patch('/agents/local')
      .send({ name: 'Edited by the administrator', author: String(ids.admin) })
      .expect(403);
    const saved = await mongoose.models.Agent.collection.findOne({ _id: local });
    expect(String(saved?.author)).toBe(String(ids.owner));
    expect(saved?.name).toBe(valid.name);
  } finally {
    await mongoose.models.SystemGrant.collection.deleteMany({ principalId: platform });
    await mongoose.models.User.collection.deleteMany({
      _id: { $in: [ids.admin, ids.peer, platform] },
    });
  }
});

test('ordinary USE owner creates and edits without CREATE or management while body owner/tenant/source cannot grant authority', async () => {
  const created = await request(app())
    .post('/agents')
    .send({
      ...valid,
      author: String(ids.admin),
      tenantId: 'forged',
      sourceType: 'PLATFORM_MANAGED',
    })
    .expect(201);
  expect(created.body).toMatchObject({
    author: String(ids.owner),
    tenantId: tenant,
    sourceType: 'TENANT_MANAGED',
  });
  await request(app()).get(`/agents/${created.body.id}/expanded`).expect(200);
  const updated = await request(app())
    .patch(`/agents/${created.body.id}`)
    .send({
      name: 'Edited personal agent',
      expectedConfigVersion: created.body.configVersion,
      author: String(ids.peer),
      tenantId: 'forged',
    })
    .expect(200);
  expect(updated.body).toMatchObject({
    name: 'Edited personal agent',
    author: String(ids.owner),
    tenantId: tenant,
  });
  const projected = await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, () =>
    methods.getListAgentsByAccess({
      accessibleIds: [new mongoose.Types.ObjectId(updated.body._id)],
      limit: 10,
    }),
  );
  expect(projected.data[0]).toMatchObject({
    workflowRequired: true,
    greeting: 'Hello',
    conversation_starters: ['Explain the available evidence'],
  });
  expect(projected.data[0]).not.toHaveProperty('instructions');
});

test('traditional and workflow records retain their execution mode in lists and reject mode changes on update', async () => {
  const api = request(app());
  const traditional = (
    await api
      .post('/agents')
      .send({ ...valid, orchestrationMode: 'rateweave' })
      .expect(201)
  ).body;
  await api
    .patch(`/agents/${traditional.id}`)
    .send({
      workflowRequired: true,
      orchestrationMode: 'workflow',
      expectedConfigVersion: traditional.configVersion,
    })
    .expect(200);
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, async () => {
    const record = await methods.getAgent({ id: traditional.id });
    expect(record?.workflowRequired).toBe(false);
    const listed = await methods.getListAgentsByAccess({ accessibleIds: [record!._id], limit: 10 });
    expect(listed.data[0]).toMatchObject({ id: traditional.id, workflowRequired: false });
    await mongoose.models.Agent.updateOne(
      { id: traditional.id },
      { $set: { workflowRequired: true } },
    );
    expect((await methods.getAgent({ id: traditional.id }))?.workflowRequired).toBe(false);
  });
});

test('an EDIT grant does not let another member or tenant administrator edit the owner’s assistant', async () => {
  const created = await request(app()).post('/agents').send(valid).expect(201);
  await request(app(who('peer')))
    .get(`/agents/${created.body.id}/expanded`)
    .expect(403);
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, async () => {
    const resource = await methods.getAgent({ id: created.body.id });
    await permission(String(ids.peer), resource!._id, PermissionBits.VIEW | PermissionBits.EDIT);
  });
  await request(app(who('peer')))
    .patch(`/agents/${created.body.id}`)
    .send({ name: 'Unauthorized shared edit', expectedConfigVersion: 0 })
    .expect(403);
  await request(app(who('admin')))
    .get(`/agents/${created.body.id}/expanded`)
    .expect(403);
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, async () => {
    const resource = await methods.getAgent({ id: created.body.id });
    await permission(String(ids.admin), resource!._id, PermissionBits.VIEW | PermissionBits.EDIT);
  });
  await request(app(who('admin')))
    .patch(`/agents/${created.body.id}`)
    .send({ name: 'Unauthorized enterprise edit', expectedConfigVersion: 0 })
    .expect(403);
  await request(app(who('owner', 'foreign-tenant')))
    .get(`/agents/${created.body.id}/expanded`)
    .expect(404);
});

test('official tenant-local replicas reject even admin EDIT and an apparent owner; organization mode stays management-only', async () => {
  await request(app()).post('/agents?mcpAuthoringMode=organization').send(valid).expect(403);
  let officialId = '';
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.admin) }, async () => {
    const official = await methods.createAgent({
      ...valid,
      id: 'official-fixture',
      tenantId: tenant,
      sourceType: 'PLATFORM_MANAGED',
      author: ids.admin,
    });
    officialId = official.id;
    await permission(String(ids.admin), official._id);
  });
  await request(app(who('admin')))
    .get(`/agents/${officialId}/expanded`)
    .expect(403);
  await request(app(who('admin')))
    .patch(`/agents/${officialId}`)
    .send({ name: 'Forbidden official rewrite', expectedConfigVersion: 0 })
    .expect(403);
  await request(app(who('admin')))
    .delete(`/agents/${officialId}`)
    .expect(403);
});

test('agent DELETE requires authoring eligibility and the actual DELETE grant, isolates tenants and cleans only that agent ACL', async () => {
  const created = await request(app()).post('/agents').send(valid).expect(201);
  const kept = await request(app()).post('/agents').send(valid).expect(201);
  const resource = await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, () =>
    methods.getAgent({ id: created.body.id }),
  );
  const resourceId = new mongoose.Types.ObjectId(String(resource!._id));
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, async () => {
    await permission(String(ids.peer), resourceId, PermissionBits.DELETE | PermissionBits.VIEW);
    await permission(String(ids.admin), resourceId, PermissionBits.EDIT | PermissionBits.VIEW);
  });
  await request(app(who('peer')))
    .delete(`/agents/${created.body.id}`)
    .expect(403);
  await request(app(who('admin')))
    .delete(`/agents/${created.body.id}`)
    .expect(403);
  await request(app(who('owner', 'foreign-tenant')))
    .delete(`/agents/${created.body.id}`)
    .expect(404);
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, async () => {
    await mongoose.models.AclEntry.updateMany(
      { resourceId, principalId: ids.owner },
      { $set: { permBits: PermissionBits.VIEW } },
    );
  });
  await request(app()).delete(`/agents/${created.body.id}`).expect(403);
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.admin) }, () =>
    permission(String(ids.admin), resourceId, PermissionBits.DELETE),
  );
  await request(app(who('admin')))
    .delete(`/agents/${created.body.id}`)
    .expect(200);
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.admin) }, async () => {
    expect(await methods.getAgent({ id: created.body.id })).toBeNull();
    expect(await methods.getAgent({ id: kept.body.id })).toBeTruthy();
    expect(
      await mongoose.models.AclEntry.countDocuments({
        resourceType: ResourceType.AGENT,
        resourceId,
      }),
    ).toBe(0);
  });
});

test('new-agent default workflow is immutable, repeatable and owner-pinned; instructions update only the draft', async () => {
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, async () => {
    const actor = { tenantId: tenant, userId: String(ids.owner) };
    const created = await methods.createAgent({
      ...valid,
      id: 'new-default-agent',
      tenantId: tenant,
      author: ids.owner,
      workflowRequired: true,
    });
    const agent = { ...created, author: String(ids.owner) } as Agent;
    const defaults = createDefaultWorkflowService(mongoose);
    const workflows = createWorkflowService(mongoose);
    const setup = await defaults.ensure(actor, agent);
    expect(setup.status).toBe('READY');
    const stored = await methods.getAgent({ id: agent.id });
    expect(stored!.defaultWorkflowId).toBe(setup.workflowId);
    const binding = await workflows.getBinding(actor, agent.id);
    expect(binding?.modelBindingDigest).toBe(workflowModelBindingDigest(agent));
    const published = await workflows.getVersion(actor, setup.versionId);
    expect(published.definition.nodes.map((node) => node.type)).toEqual(['llm', 'output']);
    expect(published.definition.nodes[0].inputs.instructions).toEqual({
      kind: 'literal',
      value: valid.instructions,
    });
    expect(await defaults.ensure(actor, agent)).toEqual(setup);
    expect(
      await mongoose.models.WorkflowDraft.countDocuments({ workflowId: setup.workflowId }),
    ).toBe(1);
    const edited = await methods.updateAgent(
      { id: agent.id },
      { instructions: 'New pending instructions', greeting: 'Changed display' },
      { expectedConfigVersion: 0 },
    );
    const editing = { ...edited, author: String(ids.owner) } as Agent;
    expect(await defaults.syncInstructions(actor, editing)).toBe(true);
    expect(
      (await workflows.getDraft(actor, setup.workflowId)).definition.nodes[0].inputs.instructions,
    ).toEqual({ kind: 'literal', value: 'New pending instructions' });
    expect(
      (await workflows.getVersion(actor, setup.versionId)).definition.nodes[0].inputs.instructions,
    ).toEqual({ kind: 'literal', value: valid.instructions });
    expect((await workflows.getBinding(actor, agent.id))?.versionId).toBe(setup.versionId);
    expect(workflowModelBindingDigest(editing)).toBe(binding?.modelBindingDigest);
    const custom = await workflows.saveDraft(actor, {
      name: 'Custom graph',
      definition: published.definition,
    });
    const customVersion = await workflows.publish(actor, {
      workflowId: custom.workflowId,
      expectedRevision: custom.revision,
    });
    await workflows.setBinding(actor, {
      assistantId: agent.id,
      mode: 'workflow',
      workflowId: custom.workflowId,
      versionId: customVersion.versionId,
      expectedRevision: binding!.bindingVersion,
      modelBindingDigest: workflowModelBindingDigest(editing),
    });
    expect(
      await defaults.syncInstructions(actor, {
        ...editing,
        instructions: 'Must not rewrite custom graph',
      }),
    ).toBe(false);
    await expect(defaults.ensure({ ...actor, userId: String(ids.peer) }, agent)).rejects.toThrow(
      'WORKFLOW_DEFAULT_OWNER_REQUIRED',
    );
  });
});

test('failed default provisioning stays workflow-required, reuses its reserved ID on retry, and never upgrades a legacy record', async () => {
  await tenantStorage.run({ tenantId: tenant, userId: String(ids.owner) }, async () => {
    const actor = { tenantId: tenant, userId: String(ids.owner) };
    const defaults = createDefaultWorkflowService(mongoose);
    const workflows = createWorkflowService(mongoose);
    const created = await methods.createAgent({
      ...valid,
      id: 'pending-default-agent',
      tenantId: tenant,
      author: ids.owner,
      workflowRequired: true,
      instructions: 'x'.repeat(600000),
    });
    const agent = { ...created, author: String(ids.owner) } as Agent;
    await expect(defaults.ensure(actor, agent)).rejects.toThrow('WORKFLOW_DATA_TOO_LARGE');
    const reserved = await methods.getAgent({ id: agent.id });
    expect(reserved!.workflowRequired).toBe(true);
    expect(reserved!.defaultWorkflowId).toBeDefined();
    expect(await workflows.getBinding(actor, agent.id)).toBeNull();
    const fixed = await methods.updateAgent(
      { id: agent.id },
      { instructions: 'Safe retry' },
      { expectedConfigVersion: 0 },
    );
    const ready = await defaults.ensure(actor, { ...fixed, author: String(ids.owner) } as Agent);
    expect(ready.workflowId).toBe(reserved!.defaultWorkflowId);
    const legacy = await methods.createAgent({
      ...valid,
      id: 'legacy-unmigrated',
      tenantId: tenant,
      author: ids.owner,
    });
    await expect(
      defaults.ensure(actor, { ...legacy, author: String(ids.owner) } as Agent),
    ).rejects.toThrow('WORKFLOW_DEFAULT_OWNER_REQUIRED');
    expect((await methods.getAgent({ id: legacy.id }))!.workflowRequired).toBeUndefined();
  });
});
