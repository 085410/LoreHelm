const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const express = require('express');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createPdf } = require('./pdf.cjs');

process.env.JWT_SECRET = 'knowledge-preview-fixture-secret';
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.USE_REDIS = 'false';
process.env.BAN_VIOLATIONS = 'false';

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  process.env.MONGO_URI = mongo.getUri();
  const ports = [mongo.instanceInfo.port];
  const {
    createModels,
    createMethods,
    runAsSystem,
    SystemCapabilities,
  } = require('@lorehelm/data-schemas');
  const models = createModels(mongoose);
  const db = createMethods(mongoose);
  const id = () => new mongoose.Types.ObjectId();
  const owner = id(),
    peer = id(),
    member = id(),
    outsider = id();
  const shared = id(),
    personal = id(),
    platform = id(),
    otherBase = id();
  const profile = id();
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'lorehelm-preview-'));
  const original = createPdf();
  let server;
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    await models.Tenant.collection.insertMany([
      { _id: 'alpha', slug: 'alpha', name: 'Alpha', status: 'ACTIVE' },
      { _id: 'beta', slug: 'beta', name: 'Beta', status: 'ACTIVE' },
    ]);
    await models.User.collection.insertMany([
      { _id: owner, tenantId: 'alpha', email: 'owner', role: 'ADMIN' },
      { _id: peer, tenantId: 'alpha', email: 'peer', role: 'ADMIN' },
      { _id: member, tenantId: 'alpha', email: 'member', role: 'USER' },
      { _id: outsider, tenantId: 'beta', email: 'outsider', role: 'ADMIN' },
    ]);
    for (const tenantId of ['alpha', 'beta'])
      await db.grantCapability({
        principalType: 'role',
        principalId: 'ADMIN',
        tenantId,
        capability: SystemCapabilities.MANAGE_KNOWLEDGE_BASES,
      });
    for (const capability of [
      SystemCapabilities.MANAGE_TENANTS,
      SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG,
    ])
      await db.grantCapability({ principalType: 'user', principalId: owner, capability });
    const base = (baseId, scope, user, tenantId = 'alpha') => ({
      _id: baseId,
      tenantId,
      ownerUserId: user,
      scope,
      name: 'Preview fixture',
      status: 'READY',
      embeddingProfileId: profile,
      embeddingFingerprint: 'a'.repeat(64),
      chunkSize: 1000,
      chunkOverlap: 100,
    });
    await models.KnowledgeBase.collection.insertMany([
      base(shared, 'TENANT_SHARED', owner),
      base(personal, 'PERSONAL', member),
      base(platform, 'PLATFORM_MANAGED', owner),
      base(otherBase, 'TENANT_SHARED', owner),
    ]);
    const { uploadLocalFile } = require('~/server/services/Files/Local/crud');
    const config = {
      paths: { uploads: storage, imageOutput: storage, publicPath: storage },
      endpoints: {},
    };
    const addDocument = async (
      baseId,
      user,
      filename = '大气知识库.pdf',
      type = 'application/pdf',
    ) => {
      const fileId = randomUUID(),
        documentId = id();
      const inputPath = path.join(storage, randomUUID());
      await fs.writeFile(inputPath, original);
      const stored = await uploadLocalFile({
        req: { config, user: { id: String(user) } },
        file: { path: inputPath, originalname: filename, mimetype: type },
        file_id: fileId,
      });
      await models.File.collection.insertOne({
        tenantId: 'alpha',
        user,
        file_id: fileId,
        filename,
        type,
        source: 'local',
        context: 'knowledge_base',
        ...stored,
      });
      await models.KnowledgeBaseDocument.collection.insertOne({
        _id: documentId,
        tenantId: 'alpha',
        ownerUserId: user,
        knowledgeBaseId: baseId,
        fileId,
        status: 'READY',
        chunkCount: 1,
        indexedFingerprint: 'a'.repeat(64),
      });
      return {
        documentId,
        fileId,
        filepath: path.join(storage, stored.filepath.split('/uploads/')[1]),
      };
    };
    const sharedPdf = await addDocument(shared, owner);
    const personalPdf = await addDocument(personal, member);
    const platformPdf = await addDocument(platform, owner);
    const nonPdf = await addDocument(shared, owner, 'notes.txt', 'text/plain');
    const pending = await addDocument(shared, owner);
    const deleted = await addDocument(shared, owner);
    const missing = await addDocument(shared, owner);
    await models.KnowledgeBaseDocument.collection.updateOne(
      { _id: pending.documentId },
      { $set: { status: 'ERROR', errorCode: 'PARSER_FAILED' } },
    );
    await models.KnowledgeBaseDocument.collection.updateOne(
      { _id: deleted.documentId },
      { $set: { deleteRequestedAt: new Date() } },
    );
    await fs.unlink(missing.filepath);

    require('~/server/services/Config').getAppConfig = async () => config;
    const apiPath = require.resolve('@lorehelm/api');
    const actualApi = require(apiPath);
    const rag = actualApi.createKnowledgeBaseRagClient();
    rag.deleteFile = async () => undefined;
    require.cache[apiPath].exports = { ...actualApi, createKnowledgeBaseRagClient: () => rag };
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    app.use('/api/knowledge-bases', await require('~/server/routes/knowledgeBases').initialize());
    server = await new Promise((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const port = server.address().port;
    ports.push(port);
    const token = (user, tenantId = 'alpha') =>
      jwt.sign({ id: String(user), tenantId }, process.env.JWT_SECRET);
    const request = (route, user = owner, tenantId = 'alpha', options = {}) =>
      fetch(`http://127.0.0.1:${port}/api/knowledge-bases${route}`, {
        ...options,
        headers: {
          ...(user && { Authorization: `Bearer ${token(user, tenantId)}` }),
          ...(options.body && { 'Content-Type': 'application/json' }),
        },
      });
    const preview = (scope, baseId, documentId) =>
      `${scope ? `/${scope}` : ''}/${baseId}/documents/${documentId}/preview`;
    const assertPdf = async (route, user) => {
      const response = await request(route, user);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('content-type'), 'application/pdf');
      assert.match(response.headers.get('content-disposition'), /^inline;/);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), original);
    };
    const sharedRoute = preview('shared', shared, sharedPdf.documentId);
    assert.equal((await request(sharedRoute, null)).status, 401);
    await assertPdf(sharedRoute, owner);
    await assertPdf(sharedRoute, peer);
    await assertPdf(preview('', personal, personalPdf.documentId), member);
    assert.equal((await request(preview('', personal, personalPdf.documentId), peer)).status, 404);
    assert.equal((await request(sharedRoute, outsider, 'beta')).status, 404);
    assert.equal((await request(sharedRoute, member)).status, 403);
    assert.equal(
      (
        await request(`/shared/${shared}/access`, owner, 'alpha', {
          method: 'POST',
          body: JSON.stringify({ userIds: [String(member)] }),
        })
      ).status,
      204,
    );
    assert.equal((await request(`/shared/${shared}/documents`, member)).status, 200);
    assert.equal((await request(sharedRoute, member)).status, 403);
    await assertPdf(preview('platform', platform, platformPdf.documentId), owner);
    assert.equal(
      (await request(preview('platform', platform, platformPdf.documentId), peer)).status,
      403,
    );
    assert.equal(
      (await request(preview('shared', otherBase, sharedPdf.documentId), peer)).status,
      404,
    );
    assert.equal((await request(preview('shared', shared, nonPdf.documentId), peer)).status, 415);
    assert.equal((await request(preview('shared', shared, deleted.documentId), peer)).status, 404);
    await assertPdf(preview('shared', shared, pending.documentId), peer);
    const absent = await request(preview('shared', shared, missing.documentId), peer);
    assert.equal(absent.status, 500);
    assert.equal((await absent.json()).code, 'SOURCE_FILE_UNREADABLE');
    assert.equal(
      (await request('/shared/not-an-id/documents/no-document/preview', peer)).status,
      404,
    );

    const fileMismatch = await addDocument(shared, owner);
    await models.File.collection.updateOne(
      { file_id: fileMismatch.fileId },
      { $set: { tenantId: 'beta' } },
    );
    assert.equal(
      (await request(preview('shared', shared, fileMismatch.documentId), peer)).status,
      404,
    );
    assert.deepEqual(await fs.readFile(sharedPdf.filepath), original);
    assert.equal(
      (
        await request(`/shared/${shared}/documents/${sharedPdf.documentId}`, member, 'alpha', {
          method: 'DELETE',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request(`/shared/${shared}/documents/${sharedPdf.documentId}`, peer, 'alpha', {
          method: 'DELETE',
        })
      ).status,
      204,
    );
    for (let attempt = 0; attempt < 100; attempt++) {
      const remaining = await runAsSystem(async () =>
        models.KnowledgeBaseDocument.findOne({ _id: sharedPdf.documentId }).lean(),
      );
      if (!remaining) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(
      await runAsSystem(async () =>
        models.KnowledgeBaseDocument.findOne({ _id: sharedPdf.documentId }).lean(),
      ),
      null,
    );
    await assert.rejects(fs.stat(sharedPdf.filepath), { code: 'ENOENT' });
    assert.equal((await request(sharedRoute, peer)).status, 404);
    process.stdout.write(
      'VERIFIED PDF preview, same-tenant administrators, personal ownership, platform permissions, grants, deletion and original bytes\n',
    );
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    await fs.rm(storage, { recursive: true, force: true });
    for (const port of ports) {
      const probe = net.createServer();
      await new Promise((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(port, '127.0.0.1', resolve);
      });
      await new Promise((resolve) => probe.close(resolve));
    }
  }
}
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
