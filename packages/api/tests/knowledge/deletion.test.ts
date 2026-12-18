import assert from 'node:assert/strict';
import { after, before, beforeEach, mock, test } from 'node:test';
import { createServer } from 'node:net';
import mongoose from 'mongoose';
import express from 'express';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, runAsSystem, tenantStorage } from '@lorehelm/data-schemas';
import {
  createKnowledgeBaseRagClient,
  createKnowledgeBaseService,
  withKnowledgeBaseLifecycle,
} from '@lorehelm/api';
import type { KnowledgeBaseOwnerScope } from '@lorehelm/data-schemas';
import type {
  KnowledgeBasePrincipal,
  KnowledgeBaseRuntimeRequest,
  KnowledgeBaseServiceDependencies,
} from '@lorehelm/api';

const models = createModels(mongoose);
const db = createMethods(mongoose);
const owner = new mongoose.Types.ObjectId().toString();
const manager = new mongoose.Types.ObjectId().toString();
const profileId = new mongoose.Types.ObjectId().toString();
let mongo: MongoMemoryServer;
let mongoPort: number;

before(async () => {
  mongo = await MongoMemoryServer.create();
  mongoPort = mongo.instanceInfo!.port;
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
});

beforeEach(async () => {
  await runAsSystem(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) {
      await collection.deleteMany({});
    }
  });
});

after(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  if (!mongoPort) return;
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(mongoPort, '127.0.0.1', () => server.close(() => resolve()));
  });
});

function scope(tenantId: string, kind: KnowledgeBaseOwnerScope['scope'] = 'PLATFORM_MANAGED') {
  return { tenantId, ownerUserId: owner, scope: kind };
}

function principal(tenantId: string, kind: KnowledgeBaseOwnerScope['scope'] = 'PLATFORM_MANAGED') {
  return {
    tenantId,
    ownerUserId: manager,
    scope: kind,
    canManageShared: true,
    canManagePlatform: true,
  } satisfies KnowledgeBasePrincipal;
}

function inTenant<T>(tenantId: string, operation: () => Promise<T>) {
  return tenantStorage.run({ tenantId, userId: manager }, operation);
}

function fixture() {
  const rag = createKnowledgeBaseRagClient();
  const deleteVectors = mock.method(rag, 'deleteFile', async () => undefined);
  const deleteStoredFile = mock.fn<KnowledgeBaseServiceDependencies['deleteStoredFile']>(
    async (_request, file) => {
      await db.deleteFilesForTenant([file.file_id], file.tenantId);
    },
  );
  const service = createKnowledgeBaseService({
    ...db,
    rag,
    deleteStoredFile,
    persistUploadedFile: async () => null,
    openStoredFile: async () => {
      throw new Error('Unexpected file read during deletion');
    },
    findTenantUser: async () => null,
  });
  const request = Object.assign(Object.create(express.request) as KnowledgeBaseRuntimeRequest, {
    user: { id: manager, tenantId: 'platform' },
  });
  return { service, request, deleteVectors, deleteStoredFile };
}

async function createBase(
  tenantId: string,
  kind: KnowledgeBaseOwnerScope['scope'] = 'PLATFORM_MANAGED',
  provenance: { platformCatalogId?: string; platformSourceKnowledgeBaseId?: string } = {},
) {
  return inTenant(tenantId, async () =>
    db.createKnowledgeBase(scope(tenantId, kind), {
      name: 'Official environment knowledge',
      description: 'Same title for the source and its distribution',
      embeddingProfileId: profileId,
      embeddingFingerprint: 'a'.repeat(64),
      chunkSize: 1000,
      chunkOverlap: 100,
      ...provenance,
    }),
  );
}

async function distribution() {
  const source = await createBase('platform');
  const catalog = await db.createKnowledgeCatalog({
    key: 'environment',
    name: source.name,
    platformKnowledgeBaseId: source.id,
    actorId: manager,
  });
  const copies = [];
  for (const tenantId of ['platform', 'customer']) {
    const copy = await createBase(tenantId, 'PLATFORM_MANAGED', {
      platformCatalogId: catalog._id.toString(),
      platformSourceKnowledgeBaseId: source.id,
    });
    await inTenant(tenantId, async () => {
      await db.upsertTenantPlatformKnowledgeEntitlement({
        tenantId,
        catalogId: catalog._id,
        catalogVersion: 1,
        provisionedKnowledgeBaseId: copy.id,
        actorId: manager,
        status: 'ACTIVE',
      });
      await models.Agent.create({
        tenantId,
        id: `agent-${tenantId}`,
        provider: 'openAI',
        model: 'fixture',
        author: owner,
        knowledgeBaseIds: [copy.id],
        platformKnowledgeCatalogIds: [catalog._id],
        versions: [
          { knowledgeBaseIds: [copy.id], platformKnowledgeCatalogIds: [catalog._id] },
          { platformKnowledgeCatalogIds: [catalog._id.toString()] },
        ],
      });
    });
    copies.push({ ...copy, tenantId });
  }
  await models.AgentCatalog.create({
    key: 'assistant',
    name: 'Assistant',
    instructions: 'Answer questions',
    modelRequirement: { provider: 'openAI', model: 'fixture' },
    platformKnowledgeCatalogIds: [catalog._id],
    createdBy: manager,
    updatedBy: manager,
  });
  return { source, catalog, copies };
}

test('official management lists only sources and rejects direct access to distributed copies', async () => {
  const { source, copies } = await distribution();
  const { service, request } = fixture();
  await inTenant('platform', async () => {
    const listed = await service.listKnowledgeBases(principal('platform'));
    assert.deepEqual(
      listed.map(({ id }) => id),
      [source.id],
    );
    assert.ok(await db.getKnowledgeBase(scope('platform'), copies[0].id));
    await assert.rejects(
      service.deleteKnowledgeBase(principal('platform'), copies[0].id, request),
      { code: 'KNOWLEDGE_BASE_NOT_FOUND' },
    );
  });
});

test('deletes official sources, tenant copies, entitlements, and current and historical bindings', async () => {
  const { source } = await distribution();
  const unrelated = await createBase('unrelated');
  const { service, request } = fixture();
  await inTenant('platform', async () => {
    await service.deleteKnowledgeBase(principal('platform'), source.id, request);
    assert.equal(tenantStorage.getStore()?.tenantId, 'platform');
  });
  await runAsSystem(async () => {
    assert.equal(await models.KnowledgeBase.countDocuments({}), 1);
    assert.ok(await models.KnowledgeBase.findById(unrelated.id));
    assert.equal(await models.KnowledgeCatalog.countDocuments({}), 0);
    assert.equal(await models.TenantPlatformKnowledgeEntitlement.countDocuments({}), 0);
    const agents = await models.Agent.find({}).lean();
    assert.equal(agents.length, 2);
    for (const agent of agents) {
      assert.deepEqual(agent.knowledgeBaseIds, []);
      assert.deepEqual(agent.platformKnowledgeCatalogIds, []);
      for (const version of agent.versions ?? []) {
        assert.deepEqual(version.platformKnowledgeCatalogIds, []);
        if (version.knowledgeBaseIds) assert.deepEqual(version.knowledgeBaseIds, []);
      }
    }
    const catalog = await models.AgentCatalog.findOne({}).lean();
    assert.deepEqual(catalog?.platformKnowledgeCatalogIds, []);
  });
});

test('shared deletion removes grants and bindings only in the owning tenant', async () => {
  const shared = await createBase('customer', 'TENANT_SHARED');
  const retained = new mongoose.Types.ObjectId();
  for (const tenantId of ['customer', 'unrelated']) {
    await inTenant(tenantId, async () => {
      await models.Agent.create({
        tenantId,
        id: `shared-${tenantId}`,
        provider: 'openAI',
        model: 'fixture',
        author: owner,
        knowledgeBaseIds: [shared.id, retained],
        versions: [{ knowledgeBaseIds: [shared.id, retained] }],
      });
    });
  }
  await inTenant('customer', async () => {
    await db.grantKnowledgeBaseAccess({
      tenantId: 'customer',
      knowledgeBaseId: shared.id,
      userId: owner,
      grantedByUserId: manager,
    });
    const { service, request } = fixture();
    await service.deleteKnowledgeBase(principal('customer', 'TENANT_SHARED'), shared.id, request);
    assert.equal(await models.KnowledgeBaseAccessGrant.countDocuments({}), 0);
    const agent = await models.Agent.findOne({}).lean();
    assert.deepEqual(agent?.knowledgeBaseIds?.map(String), [retained.toString()]);
    assert.deepEqual(agent?.versions?.[0].knowledgeBaseIds?.map(String), [retained.toString()]);
  });
  await inTenant('unrelated', async () => {
    const agent = await models.Agent.findOne({}).lean();
    assert.equal(agent?.knowledgeBaseIds?.length, 2);
  });
});

test('denies unauthorized managers, foreign tenant IDs, and non-owner personal deletion', async () => {
  const shared = await createBase('customer', 'TENANT_SHARED');
  const personal = await createBase('customer', 'PERSONAL');
  const official = await createBase('platform');
  const { service, request } = fixture();
  await inTenant('customer', async () => {
    await assert.rejects(
      service.deleteKnowledgeBase(
        { ...principal('customer', 'TENANT_SHARED'), canManageShared: false },
        shared.id,
        request,
      ),
      { code: 'KNOWLEDGE_BASE_MANAGEMENT_REQUIRED' },
    );
    await assert.rejects(service.deleteKnowledgeBase(principal('customer'), official.id, request), {
      code: 'KNOWLEDGE_BASE_NOT_FOUND',
    });
    await assert.rejects(
      service.deleteKnowledgeBase(principal('customer', 'PERSONAL'), personal.id, request),
      { code: 'KNOWLEDGE_BASE_NOT_FOUND' },
    );
    assert.equal(await models.KnowledgeBase.countDocuments({}), 2);
  });
});

test('retries failed vector cleanup without deleting shared source storage through a copy', async () => {
  const { source, copies, catalog } = await distribution();
  const { service, request, deleteVectors, deleteStoredFile } = fixture();
  const copy = copies[1];
  await inTenant(copy.tenantId, async () => {
    await models.File.create({
      tenantId: copy.tenantId,
      user: owner,
      file_id: 'distributed-document',
      bytes: 5,
      filepath: '/source/shared-document.txt',
      filename: 'document.txt',
      type: 'text/plain',
      context: 'knowledge_base',
      source: 'local',
    });
    await db.createKnowledgeBaseDocument(scope(copy.tenantId), copy.id, 'distributed-document');
  });
  deleteVectors.mock.mockImplementationOnce(async () => {
    throw new Error('Temporary vector store outage');
  });
  await inTenant('platform', async () => {
    await assert.rejects(service.deleteKnowledgeBase(principal('platform'), source.id, request), {
      code: 'KNOWLEDGE_CLEANUP_FAILED',
    });
    const failed = await db.getKnowledgeBase(scope('platform'), source.id);
    assert.equal(failed?.status, 'DELETING');
    assert.equal(failed?.lastErrorCode, 'KNOWLEDGE_CLEANUP_FAILED');
    const failedCopy = await tenantStorage.run({ tenantId: copy.tenantId, userId: manager }, () =>
      db.getKnowledgeBase(scope(copy.tenantId), copy.id),
    );
    assert.equal(failedCopy?.lastErrorCode, 'KNOWLEDGE_CLEANUP_FAILED');
    const listed = await service.listKnowledgeBases(principal('platform'));
    assert.equal(
      listed.find((base) => base.id === source.id)?.lastErrorCode,
      'KNOWLEDGE_CLEANUP_FAILED',
    );
    await assert.rejects(
      service.searchKnowledgeBase(principal('platform'), source.id, { query: 'air', topK: 4 }),
      { code: 'KNOWLEDGE_BASE_DELETING' },
    );
    assert.equal((await db.findKnowledgeCatalogById(catalog._id))?.status, 'DISABLED');
    await service.deleteKnowledgeBase(principal('platform'), source.id, request);
  });
  assert.equal(deleteStoredFile.mock.callCount(), 0);
  assert.equal(deleteVectors.mock.callCount(), 2);
  assert.equal(deleteVectors.mock.calls[1].arguments[0].principal.tenantId, 'customer');
  assert.equal(deleteVectors.mock.calls[1].arguments[0].principal.ownerUserId, owner);
  await runAsSystem(async () => {
    assert.equal(await models.KnowledgeBase.countDocuments({}), 0);
    assert.equal(await models.KnowledgeBaseDocument.countDocuments({}), 0);
    assert.equal(await models.File.countDocuments({}), 0);
    assert.equal(await models.TenantPlatformKnowledgeEntitlement.countDocuments({}), 0);
  });
});

test('cleans distributed documents before deleting the source file, including a different creator', async () => {
  const { source, copies } = await distribution();
  const { service, request, deleteStoredFile, deleteVectors } = fixture();
  for (const base of [...copies, { ...source, tenantId: 'platform' }]) {
    await inTenant(base.tenantId, async () => {
      await models.File.create({
        tenantId: base.tenantId,
        user: owner,
        file_id: base.id,
        bytes: 5,
        filepath: '/source/shared-document.txt',
        filename: 'document.txt',
        type: 'text/plain',
        context: 'knowledge_base',
        source: 'local',
      });
      await db.createKnowledgeBaseDocument(scope(base.tenantId), base.id, base.id);
    });
  }
  deleteStoredFile.mock.mockImplementation(async (storageRequest, file) => {
    await runAsSystem(async () => {
      assert.equal(await models.File.countDocuments({}), 1);
    });
    assert.equal(file.file_id, source.id);
    assert.partialDeepStrictEqual(storageRequest, { user: { id: owner, tenantId: 'platform' } });
    await db.deleteFilesForTenant([file.file_id], file.tenantId);
  });
  await inTenant('platform', async () => {
    await service.deleteKnowledgeBase(principal('platform'), source.id, request);
  });
  assert.equal(deleteStoredFile.mock.callCount(), 1);
  assert.equal(deleteVectors.mock.callCount(), 3);
  await runAsSystem(async () => {
    assert.equal(await models.File.countDocuments({}), 0);
    assert.equal(await models.KnowledgeBaseDocument.countDocuments({}), 0);
  });
});

test('serializes in-flight distribution with deletion so a late copy cannot reappear', async () => {
  const source = await createBase('platform');
  const { service, request } = fixture();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provisioning = withKnowledgeBaseLifecycle(source.id, async () => {
    await gate;
    return createBase('customer', 'PLATFORM_MANAGED', {
      platformSourceKnowledgeBaseId: source.id,
    });
  });
  const deletion = inTenant('platform', async () => {
    await service.deleteKnowledgeBase(principal('platform'), source.id, request);
  });
  try {
    await inTenant('platform', async () => {
      assert.equal((await db.getKnowledgeBase(scope('platform'), source.id))?.status, 'READY');
    });
  } finally {
    release();
    await Promise.all([provisioning, deletion]);
  }
  await runAsSystem(async () => {
    assert.equal(await models.KnowledgeBase.countDocuments({}), 0);
  });
  await assert.rejects(
    withKnowledgeBaseLifecycle(source.id, async () => {
      throw new Error('Failed operation');
    }),
    /Failed operation/,
  );
  assert.equal(await withKnowledgeBaseLifecycle(source.id, async () => 'released'), 'released');
});
