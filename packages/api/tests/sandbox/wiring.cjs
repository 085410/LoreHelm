// Existing CJS upload, callback, authenticated download and Message paths.
// All users, credentials, attachments and Mongo data below are isolated fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.USE_REDIS = 'false';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.JWT_REFRESH_SECRET = randomBytes(32).toString('hex');
const mongoose = require('mongoose');
const JSZip = require('jszip');
const express = require('express');
const passport = require('passport');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, tenantStorage, runAsSystem } = require('@lorehelm/data-schemas');
const api = require('@lorehelm/api');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-cjs-wiring-'));
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const mongoPort = mongo.instanceInfo.port;
  let server, port;
  try {
    await mongoose.connect(mongo.getUri());
    process.env.MEILI_HOST = '';
    process.env.MEILI_MASTER_KEY = '';
    const models = createModels(mongoose);
    require('module-alias')({ base: path.resolve(__dirname, '../../../../api') });
    const db = require('~/models');
    assert.equal(api.importDocumentResult, undefined);
    assert.equal(api.readDocumentTrust, undefined);
    const paths = require('~/config/paths');
    paths.uploads = path.join(root, 'private-uploads');
    await runAsSystem(async () => {
      await db.initializeRoles();
      await db.seedDefaultRoles();
    });
    const actors = [
      {
        id: String(new mongoose.Types.ObjectId()),
        tenantId: 'wiring-tenant-a',
        role: 'USER',
        name: 'owner',
      },
      {
        id: String(new mongoose.Types.ObjectId()),
        tenantId: 'wiring-tenant-a',
        role: 'USER',
        name: 'peer',
      },
      {
        id: String(new mongoose.Types.ObjectId()),
        tenantId: 'wiring-tenant-b',
        role: 'USER',
        name: 'foreign',
      },
    ];
    for (const actor of actors) {
      await models.Tenant.collection.updateOne(
        { _id: actor.tenantId },
        { $setOnInsert: { name: actor.tenantId, slug: actor.tenantId, status: 'ACTIVE' } },
        { upsert: true },
      );
      await models.User.collection.insertOne({
        _id: new mongoose.Types.ObjectId(actor.id),
        tenantId: actor.tenantId,
        role: 'USER',
        name: actor.name,
        email: actor.name + '@fixture.invalid',
        provider: 'local',
        username: actor.name,
      });
    }
    const owner = actors[0];
    const scope = (fn) =>
      tenantStorage.run({ tenantId: owner.tenantId, userId: owner.id }, async () => fn());
    const config = { fileStrategy: 'local', interfaceConfig: {}, paths };
    const req = {
      user: owner,
      tenantId: owner.tenantId,
      body: { conversationId: randomUUID() },
      config,
    };
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    zip.file(
      'word/document.xml',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>原始格式测试 42</w:t></w:r></w:p></w:body></w:document>',
    );
    const raw = await zip.generateAsync({ type: 'nodebuffer' });
    const temp = path.join(root, 'uploaded.docx');
    await fs.writeFile(temp, raw);
    req.file = {
      path: temp,
      originalname: '参考.docx',
      mimetype: api.ARTIFACT_MIMES.docx,
      size: raw.length,
    };
    const referenceId = randomUUID();
    let uploaded;
    const resUpload = {
      status(code) {
        assert.equal(code, 200);
        return this;
      },
      json(value) {
        uploaded = value;
        return value;
      },
    };
    const {
      processAgentFileUpload,
      processDeleteRequest,
    } = require('~/server/services/Files/process');
    await scope(() =>
      processAgentFileUpload({
        req,
        res: resUpload,
        metadata: { message_file: true, tool_resource: 'context', file_id: referenceId },
      }),
    );
    assert.equal(uploaded.source, 'text');
    assert.match(uploaded.text, /原始格式测试 42/);
    assert.ok(uploaded.metadata.original);
    // The existing upload route removes this temporary file in its finally block.
    await fs.rm(temp, { force: true });
    assert.equal(
      (await scope(() => db.getFilesForTenant(owner.tenantId, { user: owner.id }))).length,
      1,
    );
    const {
      pluginExecutionDependencies,
      canExecutePersonalSkill,
    } = require('~/server/services/Endpoints/agents/pluginDeps');
    const previousExecutionEnabled = process.env.SKILL_EXECUTOR_ENABLED;
    try {
      process.env.SKILL_EXECUTOR_ENABLED = 'false';
      assert.equal(await scope(() => canExecutePersonalSkill(req)), false);
      process.env.SKILL_EXECUTOR_ENABLED = 'true';
      assert.equal(await scope(() => canExecutePersonalSkill(req)), true);
      await scope(() =>
        db.createRoleByName({ name: 'FIXTURE_DENIED', permissions: { RUN_CODE: { USE: false } } }),
      );
      assert.equal(
        await scope(() =>
          canExecutePersonalSkill({ ...req, user: { ...owner, role: 'FIXTURE_DENIED' } }),
        ),
        false,
      );
      assert.equal(await scope(() => canExecutePersonalSkill({ ...req, user: undefined })), false);
    } finally {
      if (previousExecutionEnabled === undefined) delete process.env.SKILL_EXECUTOR_ENABLED;
      else process.env.SKILL_EXECUTOR_ENABLED = previousExecutionEnabled;
    }
    req.body.files = [{ file_id: referenceId }];
    const deps = pluginExecutionDependencies(req);
    const inputs = await scope(() => deps.inputs());
    assert.deepEqual(
      Buffer.from(inputs.find((f) => f.path === 'files/' + referenceId + '.docx').bytes, 'base64'),
      raw,
    );
    const jobId = randomUUID(),
      callId = randomUUID(),
      messageId = randomUUID();
    const binding = {
      tenantId: owner.tenantId,
      userId: owner.id,
      requestId: randomUUID(),
      conversationId: req.body.conversationId,
      messageId,
      parentMessageId: randomUUID(),
      installationId: String(new mongoose.Types.ObjectId()),
      packageId: String(new mongoose.Types.ObjectId()),
      digest: 'a'.repeat(64),
      version: 'fixture-1.0.0',
      profile: 'python-doc-v1',
      imageId: 'sha256:' + 'a'.repeat(64),
    };
    api.startExecutionTrace(req.body, binding);
    const artifactPath = process.env.SKILL_UAT_ARTIFACT_FILE;
    if (artifactPath && (!path.isAbsolute(artifactPath) || !/\.(?:docx|pdf)$/.test(artifactPath)))
      throw new Error('UAT artifact must be an absolute DOCX/PDF path');
    const artifactExtension = artifactPath?.endsWith('.pdf') ? 'pdf' : 'docx';
    const artifactBytes = artifactPath ? await fs.readFile(artifactPath) : raw;
    const imported = await scope(() =>
      api.persistPrivateArtifact({
        identity: binding,
        key: randomUUID(),
        filename: 'fixture-report.' + artifactExtension,
        bytes: artifactBytes,
        metadata: {
          sandbox: {
            jobId,
            installationId: binding.installationId,
            packageId: binding.packageId,
            version: binding.version,
            digest: binding.digest,
            profile: binding.profile,
            sourceToolCallId: callId,
            sha256: createHash('sha256').update(artifactBytes).digest('hex'),
            importedAt: new Date().toISOString(),
          },
        },
        authorize: async () => {},
        storage: deps.storage,
      }),
    );
    api.registerPrivateArtifactAttachments(req, { ...binding, toolCallId: callId }, [imported]);
    api.registerSkillDelivery(req.body, binding, jobId, callId, 'Fixture Skill', [imported]);
    const { createToolEndCallback } = require('~/server/controllers/agents/callbacks');
    const promises = [],
      events = [];
    const callback = createToolEndCallback({
      req,
      res: {
        headersSent: true,
        writableEnded: false,
        write(value) {
          events.push(value);
        },
      },
      artifactPromises: promises,
    });
    await callback(
      { output: { tool_call_id: callId, content: 'fixture', artifact: { personalSkill: true } } },
      { thread_id: binding.conversationId, run_id: messageId },
    );
    assert.equal(promises.length, 1);
    assert.equal(events.length, 1);
    const attachments = await Promise.all(promises);
    const BaseClient = require('~/app/clients/BaseClient');
    const base = Object.create(BaseClient.prototype);
    base.options = { req, endpoint: 'agents' };
    base.user = owner.id;
    base.skipSaveConvo = true;
    await scope(() =>
      base.saveMessageToDatabase(
        {
          messageId,
          conversationId: binding.conversationId,
          parentMessageId: binding.parentMessageId,
          isCreatedByUser: false,
          text: 'Fixture only',
          attachments,
          metadata: { executionTrace: api.finishExecutionTrace(req.body, 'COMPLETED') },
        },
        {},
        owner.id,
      ),
    );
    const saved = await scope(() => db.getMessage({ user: owner.id, messageId }));
    const restored = require('@lorehelm/data-provider').readExecutionTrace(
      saved.metadata.executionTrace,
    );
    assert.ok(
      restored.events.some((e) => e.plugin?.stage === 'DELIVERY' && e.plugin.jobId === jobId),
    );
    await scope(() => base.loadHistory(binding.conversationId, messageId));
    const previous = api.skillConversationInputs({
      scope: req,
      owner: { tenantId: owner.tenantId, userId: owner.id },
      conversationId: binding.conversationId,
      parentMessageId: messageId,
      currentFileIds: [],
    });
    assert.deepEqual(previous.fileIds, [imported.file_id]);
    req.body.files = [];
    req.body.parentMessageId = messageId;
    const reopened = await scope(() => deps.inputs());
    assert.deepEqual(Buffer.from(reopened[0].bytes, 'base64'), artifactBytes);
    base.options.endpoint = 'openAI';
    await scope(() => base.loadHistory(binding.conversationId, messageId));
    assert.deepEqual((await scope(() => deps.inputs()))[0], reopened[0]);
    base.options.endpoint = 'agents';
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    const { requireJwtAuth } = require('~/server/middleware');
    const { requireFileTenantContext } = require('~/server/services/Files/tenantScope');
    app.use(
      '/api/files',
      requireJwtAuth,
      (r, _s, next) => {
        r.config = config;
        next();
      },
      requireFileTenantContext,
      require('~/server/routes/files/files'),
    );
    app.use('/api/messages', require('~/server/routes/messages'));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    const fetchAs = (actor, route) =>
      fetch('http://127.0.0.1:' + port + route, {
        headers: {
          Authorization:
            'Bearer ' +
            jwt.sign({ id: actor.id, tenantId: actor.tenantId }, process.env.JWT_SECRET, {
              expiresIn: '3m',
            }),
        },
      });
    const legacy = await scope(() =>
      db.createTenantFile(
        {
          ...imported,
          _id: undefined,
          file_id: randomUUID(),
          metadata: {
            document: {
              generationId: randomUUID(),
              artifactId: 'historical-fixture',
              sourceToolCallId: 'historical-call',
              serviceIdentity: 'retired-service',
              sha256: createHash('sha256').update(artifactBytes).digest('hex'),
              importedAt: new Date().toISOString(),
              templateId: 'retired-fixture',
              outputName: 'historical-fixture',
            },
          },
        },
        true,
        { insertOnly: true },
      ),
    );
    for (const id of [referenceId, imported.file_id, legacy.file_id]) {
      const route = '/api/files/download/' + owner.id + '/' + id;
      for (const actor of actors.slice(1)) {
        const denied = await fetchAs(actor, route);
        assert.ok([403, 404].includes(denied.status));
        await denied.arrayBuffer();
      }
      const response = await fetchAs(owner, route);
      assert.equal(response.status, 200);
      assert.deepEqual(
        Buffer.from(await response.arrayBuffer()),
        id === referenceId ? raw : artifactBytes,
      );
    }
    const history = await fetchAs(owner, '/api/messages?conversationId=' + binding.conversationId);
    assert.equal(history.status, 200);
    assert.match(JSON.stringify(await history.json()), /SKILL_ATTACHMENT_PERSISTED/);
    const originalRecord = (
      await scope(() =>
        db.getFilesForTenant(owner.tenantId, { file_id: referenceId, user: owner.id }),
      )
    )[0];
    await scope(() => processDeleteRequest({ req, files: [originalRecord] }));
    assert.equal(
      (
        await scope(() =>
          db.getFilesForTenant(owner.tenantId, { file_id: referenceId, user: owner.id }),
        )
      ).length,
      0,
    );
    const afterDelete = await fetchAs(owner, '/api/files/download/' + owner.id + '/' + referenceId);
    assert.equal(afterDelete.status, 404);
    await afterDelete.arrayBuffer();
    const stillDelivered = await fetchAs(
      owner,
      '/api/files/download/' + owner.id + '/' + imported.file_id,
    );
    assert.equal(stillDelivered.status, 200);
    await stillDelivered.arrayBuffer();
    console.log(
      'PASS actual context upload preserves raw DOCX; private download rejects other users and tenants',
    );
    console.log(
      'PASS actual callback + BaseClient + API model wrapper persist and reload delivery audit',
    );
    console.log('PASS original deletion preserves independent delivered artifact');
    console.log('PASS historical private artifact metadata downloads without a legacy service');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    await fs.rm(root, { recursive: true, force: true });
    for (const p of [port, mongoPort].filter(Boolean)) {
      const probe = net.createServer();
      await new Promise((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(p, '127.0.0.1', resolve);
      });
      await new Promise((resolve) => probe.close(resolve));
    }
    console.log('PASS owned fixture directories and ports cleaned');
  }
}
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
