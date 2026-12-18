const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const fs = require('node:fs/promises');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const express = require('express');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'knowledge-sync-fixture-secret';
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.USE_REDIS = 'false';

async function released(port) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => probe.close(resolve));
}

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const ports = [mongo.instanceInfo.port];
  process.env.MONGO_URI = mongo.getUri();
  const {
    createModels,
    createMethods,
    runAsSystem,
    SystemCapabilities,
  } = require('@lorehelm/data-schemas');
  const models = createModels(mongoose);
  const db = createMethods(mongoose);
  const owner = new mongoose.Types.ObjectId();
  const peer = new mongoose.Types.ObjectId();
  const catalogId = new mongoose.Types.ObjectId();
  const sourceId = new mongoose.Types.ObjectId();
  const targetId = new mongoose.Types.ObjectId();
  const profileId = new mongoose.Types.ObjectId();
  const fingerprint = 'a'.repeat(64);
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'lorehelm-sync-'));
  const originalBytes = Buffer.from('原始知识库文档：空气质量分析\nOriginal source document.\n');
  const sourceFileId = randomUUID();
  let server;
  let release;
  let operation;
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    await models.Tenant.collection.insertMany([
      { _id: 'platform', slug: 'platform', name: 'Platform', status: 'ACTIVE' },
      { _id: 'customer', slug: 'customer', name: 'Customer', status: 'ACTIVE' },
    ]);
    await models.User.collection.insertMany([
      { _id: owner, tenantId: 'platform', name: 'Platform owner', email: 'owner', role: 'ADMIN' },
      { _id: peer, tenantId: 'customer', name: 'Tenant admin', email: 'peer', role: 'ADMIN' },
    ]);
    for (const capability of [
      SystemCapabilities.MANAGE_TENANTS,
      SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG,
    ])
      await db.grantCapability({ principalType: 'user', principalId: owner, capability });
    await models.KnowledgeCatalog.collection.insertOne({
      _id: catalogId,
      key: 'air',
      name: 'Air knowledge',
      platformKnowledgeBaseId: sourceId,
      status: 'ACTIVE',
      version: 2,
      createdBy: owner,
      updatedBy: owner,
    });
    await models.KnowledgeBase.collection.insertMany([
      {
        _id: sourceId,
        tenantId: 'platform',
        ownerUserId: owner,
        scope: 'PLATFORM_MANAGED',
        name: 'Air knowledge',
        status: 'READY',
        embeddingProfileId: profileId,
        embeddingFingerprint: fingerprint,
        chunkSize: 1000,
        chunkOverlap: 100,
      },
      {
        _id: targetId,
        tenantId: 'customer',
        ownerUserId: peer,
        scope: 'PLATFORM_MANAGED',
        name: 'Old knowledge',
        status: 'READY',
        platformCatalogId: catalogId,
        platformCatalogVersion: 1,
        embeddingProfileId: profileId,
        embeddingFingerprint: fingerprint,
        chunkSize: 1000,
        chunkOverlap: 100,
      },
    ]);
    await models.EmbeddingProfile.collection.insertOne({
      _id: profileId,
      tenantId: 'platform',
      scope: 'PLATFORM_MANAGED',
      status: 'READY',
      embeddingFingerprint: fingerprint,
    });
    const inputPath = path.join(storage, 'air.txt');
    await fs.writeFile(inputPath, originalBytes);
    const { uploadLocalFile } = require('~/server/services/Files/Local/crud');
    const config = { paths: { uploads: storage } };
    const stored = await uploadLocalFile({
      req: { config, user: { id: String(owner) } },
      file: { path: inputPath, originalname: 'air.txt', mimetype: 'text/plain' },
      file_id: sourceFileId,
    });
    await models.File.collection.insertOne({
      tenantId: 'platform',
      user: owner,
      file_id: sourceFileId,
      filename: 'air.txt',
      type: 'text/plain',
      source: 'local',
      context: 'knowledge_base',
      ...stored,
    });
    await models.KnowledgeBaseDocument.collection.insertOne({
      tenantId: 'platform',
      knowledgeBaseId: sourceId,
      fileId: sourceFileId,
      status: 'READY',
      indexedFingerprint: fingerprint,
    });
    const apiModulePath = require.resolve('@lorehelm/api');
    const actualApi = require(apiModulePath);
    const rag = actualApi.createKnowledgeBaseRagClient();
    rag.embedFile = async ({ stream }) => {
      const chunks = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      assert.deepEqual(Buffer.concat(chunks), originalBytes);
      return 1;
    };
    require.cache[apiModulePath].exports = {
      ...actualApi,
      createKnowledgeBaseRagClient: () => rag,
    };
    require('~/server/services/Config').getAppConfig = async () => config;
    await models.TenantPlatformKnowledgeEntitlement.collection.insertMany([
      {
        tenantId: 'customer',
        catalogId,
        catalogVersion: 1,
        provisionedKnowledgeBaseId: targetId,
        status: 'ACTIVE',
        materializationStatus: 'IDLE',
        materializationTargetVersion: 1,
        createdBy: owner,
        updatedBy: owner,
      },
      {
        tenantId: 'disabled',
        catalogId,
        catalogVersion: 1,
        status: 'DISABLED',
        createdBy: owner,
        updatedBy: owner,
      },
    ]);
    const provisioning = require('~/server/services/PlatformKnowledgeProvisioning');
    const actualRefresh = provisioning.refreshPlatformKnowledgeCatalog;
    provisioning.refreshPlatformKnowledgeCatalog = (args) => {
      operation = new Promise((resolve) => {
        release = resolve;
      }).then(() => actualRefresh(args));
      return operation;
    };
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    app.use('/api/admin/knowledge-catalog', require('~/server/routes/admin/knowledgeCatalog'));
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const port = server.address().port;
    ports.push(port);
    const token = (id, tenantId) => jwt.sign({ id: String(id), tenantId }, process.env.JWT_SECRET);
    const request = (
      tenantId = 'customer',
      authorization = token(owner, 'platform'),
      method = 'POST',
    ) =>
      fetch(
        `http://127.0.0.1:${port}/api/admin/knowledge-catalog/${catalogId}/tenants/${tenantId}/sync`,
        {
          method,
          headers: authorization ? { Authorization: `Bearer ${authorization}` } : {},
        },
      );
    const entitlement = () =>
      runAsSystem(async () =>
        models.TenantPlatformKnowledgeEntitlement.findOne({
          tenantId: 'customer',
          catalogId,
        }).lean(),
      );

    assert.equal((await request('customer', null)).status, 401);
    assert.equal((await request('customer', token(peer, 'customer'))).status, 403);
    assert.equal((await request('disabled')).status, 404);
    assert.equal((await request('unassigned')).status, 404);
    assert.equal((await request()).status, 202);
    assert.equal((await entitlement()).materializationStatus, 'SYNCING');
    assert.equal(
      provisioning.derivePlatformMaterializationStatus(await entitlement(), 2),
      'SYNCING',
    );
    release();
    await operation;
    assert.equal((await entitlement()).materializationStatus, 'SYNCED');
    assert.equal((await entitlement()).catalogVersion, 2);
    const targetDocument = await runAsSystem(async () =>
      models.KnowledgeBaseDocument.findOne({
        tenantId: 'customer',
        knowledgeBaseId: targetId,
        status: 'READY',
      }).lean(),
    );
    const targetFile = await runAsSystem(async () =>
      models.File.findOne({ tenantId: 'customer', file_id: targetDocument.fileId }).lean(),
    );
    assert.equal(Object.hasOwn(targetFile, 'expiresAt'), false);
    assert.equal(targetFile.filepath, stored.filepath);
    assert.deepEqual(
      await fs.readFile(path.join(storage, stored.filepath.split('/uploads/')[1])),
      originalBytes,
    );
    assert.equal((await request()).status, 200);

    await runAsSystem(async () =>
      models.TenantPlatformKnowledgeEntitlement.updateOne(
        { tenantId: 'customer', catalogId },
        {
          $set: {
            materializationStatus: 'FAILED',
            materializationTargetVersion: 2,
            materializationErrorCode: 'MATERIALIZATION_HEALTH_PERSIST_FAILED',
          },
        },
      ),
    );
    assert.equal((await request()).status, 202);
    assert.equal(
      provisioning.derivePlatformMaterializationStatus(await entitlement(), 2),
      'SYNCING',
    );
    release();
    await operation;
    assert.equal((await entitlement()).materializationStatus, 'SYNCED');

    await runAsSystem(async () =>
      models.TenantPlatformKnowledgeEntitlement.updateOne(
        { tenantId: 'customer', catalogId },
        {
          $set: {
            materializationStatus: 'SYNCING',
            materializationTargetVersion: 3,
            catalogVersion: 1,
          },
        },
      ),
    );
    assert.equal((await request()).status, 409);
    assert.equal((await entitlement()).materializationTargetVersion, 3);
    assert.equal(
      await db.requestTenantPlatformKnowledgeMaterialization({
        tenantId: 'disabled',
        catalogId,
        catalogVersion: 2,
      }),
      false,
    );
    assert.equal(
      await db.requestTenantPlatformKnowledgeMaterialization({
        tenantId: 'unassigned',
        catalogId,
        catalogVersion: 2,
      }),
      false,
    );

    await runAsSystem(async () =>
      models.KnowledgeCatalog.updateOne({ _id: catalogId }, { $set: { version: 4 } }),
    );
    await models.KnowledgeBase.collection.deleteOne({ _id: sourceId });
    assert.equal((await request()).status, 202);
    release();
    await assert.rejects(operation);
    assert.equal((await entitlement()).materializationStatus, 'FAILED');
    assert.equal(
      (await entitlement()).materializationErrorCode,
      'PLATFORM_KNOWLEDGE_SOURCE_MISSING',
    );
    assert.equal((await entitlement()).materializationFailedStage, 'SOURCE');
    const existing = await runAsSystem(async () => models.KnowledgeBase.findById(targetId).lean());
    assert.equal(existing.platformCatalogVersion, 2);
    assert.equal(existing.status, 'READY');
    console.log(
      'VERIFIED: real JWT/platform permissions and MongoDB; SYNCING persisted before 202; completion, current-version retry, stale/revoked guard, failure details, retained previous version; ports released in finally',
    );
  } finally {
    release?.();
    await operation?.catch(() => undefined);
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    await fs.rm(storage, { recursive: true, force: true });
    for (const port of ports) await released(port);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
