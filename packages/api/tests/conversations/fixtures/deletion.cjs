const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const passport = require('passport');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.USE_REDIS = 'false';
process.env.JWT_SECRET = 'deletion-fixture-only';
process.env.JWT_REFRESH_SECRET = 'deletion-refresh-fixture-only';
process.env.SEARCH = 'true';

async function listen(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

const close = async (server) => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
};

async function resumeInNewProcess() {
  const schemas = require('@lorehelm/data-schemas');
  const api = require('@lorehelm/api');
  await mongoose.connect(process.env.MONGO_URI);
  schemas.createModels(mongoose);
  try {
    while (await api.drainConversationDeletions(mongoose)) {}
  } finally {
    await mongoose.disconnect();
  }
}

async function run() {
  const tenantId = 'delete-fixture';
  const user = String(new mongoose.Types.ObjectId());
  const conversationId = randomUUID();
  const messageId = randomUUID();
  const shareId = 'deletion-fixture-share';
  const hits = [{ conversationId, messageId, user, text: 'PRIVATE_STALE_INDEX_FIXTURE' }];
  const batches = [];
  let failDeletes = true;
  let unblock;
  const blocked = new Promise((resolve) => {
    unblock = resolve;
  });
  const meili = express();
  meili.use(express.json());
  meili.get('/indexes/:uid', (req, res) => res.json({ uid: req.params.uid }));
  meili.get('/indexes/:uid/settings/filterable-attributes', (_req, res) => res.json(['user']));
  meili.post('/indexes/messages/search', (_req, res) =>
    res.json({ hits, estimatedTotalHits: hits.length }),
  );
  meili.post('/indexes/:uid/documents/delete-batch', async (req, res) => {
    batches.push({ index: req.params.uid, ids: req.body });
    if (failDeletes) {
      await blocked;
      return res.status(503).json({ message: 'fixture blocked', code: 'fixture_unavailable' });
    }
    return res.status(202).json({ taskUid: 1, status: 'enqueued' });
  });
  meili.get('/tasks/:id', (_req, res) => res.json({ uid: 1, status: 'succeeded' }));
  meili.use((_req, res) => res.status(202).json({ taskUid: 1, status: 'enqueued' }));
  const index = await listen(meili);
  process.env.MEILI_HOST = `http://127.0.0.1:${index.address().port}`;
  process.env.MEILI_MASTER_KEY = 'deletion-fixture-only';
  let mongo;
  let server;
  let firstWorker;
  try {
    mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
    process.env.MONGO_URI = mongo.getUri();
    const schemas = require('@lorehelm/data-schemas');
    const api = require('@lorehelm/api');
    await mongoose.connect(mongo.getUri());
    const models = schemas.createModels(mongoose);
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const db = require('~/models');
    await schemas.runAsSystem(async () => {
      await db.initializeRoles();
      await db.seedDefaultRoles();
    });
    await models.Tenant.collection.insertOne({
      _id: tenantId,
      name: 'Delete fixture',
      slug: tenantId,
      status: 'ACTIVE',
    });
    await models.User.collection.insertOne({
      _id: new mongoose.Types.ObjectId(user),
      tenantId,
      role: 'USER',
      email: 'local@fixture.invalid',
      name: '测试成员',
    });
    const scope = { tenantId, user, conversationId };
    const projectId = new mongoose.Types.ObjectId();
    const projectLatest = randomUUID();
    await models.ChatProject.collection.insertOne({
      _id: projectId,
      tenantId,
      user,
      name: 'Delete fixture project',
      conversationCount: 2,
      lastConversationId: conversationId,
    });
    await models.ConversationTag.collection.insertOne({
      tenantId,
      user,
      tag: 'delete-fixture-tag',
      count: 1,
    });
    await models.Conversation.collection.insertMany(
      Array.from({ length: 30 }, (_, slot) => ({
        tenantId,
        user,
        conversationId: [conversationId, projectLatest][slot] ?? randomUUID(),
        ...(slot !== 2 && { historySlot: slot }),
        ...(slot < 2 && { chatProjectId: String(projectId) }),
        ...(slot === 0 && { tags: ['delete-fixture-tag', 'delete-fixture-tag'] }),
        title: 'delete fixture',
        endpoint: 'openAI',
        isArchived: slot === 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    );
    const message = await models.Message.collection.insertOne({
      ...scope,
      messageId,
      text: hits[0].text,
      createdAt: new Date(),
    });
    await models.SharedLink.collection.insertOne({
      ...scope,
      shareId,
      isPublic: true,
      messages: [message.insertedId],
    });
    await models.ToolCall.collection.insertOne({ ...scope, messageId });
    await models.Dataset.collection.insertOne({ ...scope, messageId, id: randomUUID() });
    const integration = randomUUID();
    const anotherOwner = String(new mongoose.Types.ObjectId());
    await models.Conversation.collection.insertOne({
      ...scope,
      conversationId: integration,
      integrationId: 'external-fixture',
      integrationSlot: 0,
    });
    await models.Conversation.collection.insertOne({
      ...scope,
      tenantId: 'other-tenant',
      conversationId: randomUUID(),
      historySlot: 0,
    });
    await models.Conversation.collection.insertOne({
      ...scope,
      user: anotherOwner,
      conversationId: randomUUID(),
      historySlot: 0,
    });
    await require('~/cache/getLogStores')(
      require('@lorehelm/data-provider').CacheKeys.APP_CONFIG,
    ).set('_BASE_', {});
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    app.use('/api/convos', require('~/server/routes/convos'));
    app.use('/api/messages', require('~/server/routes/messages'));
    app.get('/share/:shareId', api.createSharedLinkAccessMiddleware({ mongoose }), (_req, res) =>
      res.sendStatus(200),
    );
    server = await listen(app);
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = {
      Authorization: `Bearer ${jwt.sign({ id: user, tenantId }, process.env.JWT_SECRET, { expiresIn: '3m' })}`,
      'Content-Type': 'application/json',
    };
    const call = (route, init) =>
      fetch(base + route, { ...init, headers, signal: AbortSignal.timeout(2_500) }).catch(
        (error) => {
          throw new Error(`Fixture request failed: ${init?.method ?? 'GET'} ${route}`, {
            cause: error,
          });
        },
      );
    const start = performance.now();
    const deleted = await call('/api/convos', {
      method: 'DELETE',
      body: JSON.stringify({ arg: { conversationId } }),
    });
    assert.equal(deleted.status, 201, await deleted.clone().text());
    assert.equal((await deleted.json()).deletedCount, 1);
    console.log('DELETE_LATENCY_MS', (performance.now() - start).toFixed(1));
    assert.equal(batches.length, 0);
    assert.equal((await call('/api/convos/' + conversationId)).status, 404);
    assert.deepEqual((await (await call('/api/convos?isArchived=true')).json()).conversations, []);
    assert.equal((await call('/api/convos/gen_title/' + conversationId)).status, 404);
    assert.equal((await call('/share/' + shareId)).status, 404);
    assert.deepEqual(
      (await schemas.tenantStorage.run({ tenantId, userId: user }, () => db.getSharedLinks(user)))
        .links,
      [],
    );
    assert.equal((await models.ConversationTag.collection.findOne({ tenantId, user })).count, 0);
    const project = await models.ChatProject.collection.findOne({ _id: projectId });
    assert.equal(project.conversationCount, 1);
    assert.equal(project.lastConversationId, projectLatest);
    assert.equal(
      (
        await call('/api/convos/' + conversationId + '/pdf', {
          method: 'POST',
          body: '{}',
        })
      ).status,
      404,
    );
    assert.deepEqual(
      (await (await call('/api/messages?conversationId=' + conversationId)).json()).messages,
      [],
    );
    assert.deepEqual((await (await call('/api/messages?search=PRIVATE')).json()).messages, []);
    assert.equal((await (await call('/api/convos/history/usage')).json()).current, 29);
    firstWorker = api.drainConversationDeletions(mongoose);
    for (let i = 0; i < 100 && !batches.length; i++) await delay(10);
    assert.ok(batches.length, 'Meili deletion request is in flight');
    const newConvo = await schemas.tenantStorage.run({ tenantId, userId: user }, async () => {
      const attempts = await Promise.allSettled(
        Array.from({ length: 3 }, () =>
          db.saveConvo({ userId: user }, { conversationId: randomUUID(), endpoint: 'openAI' }),
        ),
      );
      assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 1);
      assert.equal((await db.getConversationHistoryUsage(user)).current, 30);
      return attempts.find((item) => item.status === 'fulfilled').value;
    });
    assert.ok(newConvo?.conversationId);
    const repeated = await call('/api/convos', {
      method: 'DELETE',
      body: JSON.stringify({ arg: { conversationId } }),
    });
    assert.equal((await repeated.json()).deletedCount, 0);
    const lateMessageId = randomUUID();
    await schemas.tenantStorage.run({ tenantId, userId: user }, () =>
      models.Message.create({
        ...scope,
        messageId: lateMessageId,
        text: 'Already in-flight when deletion committed',
      }),
    );
    await assert.rejects(
      () =>
        schemas.tenantStorage.run({ tenantId, userId: user }, () =>
          db.saveConvo({ userId: user }, { conversationId, endpoint: 'openAI' }),
        ),
      /CONVERSATION_DELETED/,
    );
    unblock();
    await firstWorker;
    const failed = await models.Conversation.collection.findOne(scope);
    assert.equal(failed.deletionFailure, 'INDEX_CLEANUP_FAILED');
    assert.equal(failed.deletionAttempts, 1);
    assert.equal(failed.historySlot, undefined);
    assert.equal(await models.Dataset.collection.countDocuments(scope), 0);
    assert.equal(await models.ToolCall.collection.countDocuments(scope), 0);
    assert.equal(await models.SharedLink.collection.countDocuments(scope), 0);
    failDeletes = false;
    await delay(Math.max(0, failed.deletionDueAt.getTime() - Date.now()) + 25);
    await promisify(execFile)(process.execPath, [__filename, 'resume'], {
      env: process.env,
      timeout: 10_000,
    });
    const finished = await models.Conversation.collection.findOne(scope);
    assert.ok(finished.deletedAt);
    assert.equal(finished.deletionDueAt, undefined);
    assert.equal(finished.deletionMessages, undefined);
    assert.ok(batches.some(({ index, ids }) => index === 'messages' && ids.includes(messageId)));
    assert.ok(
      batches.some(({ index, ids }) => index === 'messages' && ids.includes(lateMessageId)),
    );
    assert.equal(await models.Message.collection.countDocuments(scope), 0);
    assert.equal((await call('/api/convos/all', { method: 'DELETE' })).status, 201);
    assert.equal(
      await models.Conversation.collection.countDocuments({
        tenantId,
        conversationId: integration,
        deletedAt: { $exists: false },
      }),
      1,
    );
    assert.equal(
      await models.Conversation.collection.countDocuments({
        tenantId: 'other-tenant',
        deletedAt: { $exists: false },
      }),
      1,
    );
    assert.equal(
      await models.Conversation.collection.countDocuments({
        tenantId,
        user: anotherOwner,
        deletedAt: { $exists: false },
      }),
      1,
    );
    console.log('RESTART_CLEANUP_VERIFIED', batches.length);
  } finally {
    const ports = [server, index].flatMap((instance) => instance?.address()?.port ?? []);
    unblock();
    await firstWorker?.catch(() => {});
    await Promise.all([close(server), close(index)]);
    await mongoose.disconnect();
    await mongo?.stop();
    for (const port of ports) {
      const probe = http.createServer();
      await new Promise((resolve, reject) =>
        probe.once('error', reject).listen(port, '127.0.0.1', resolve),
      );
      await close(probe);
    }
    console.log('VERIFIED: deletion fixture ports released');
  }
}

(process.argv[2] === 'resume' ? resumeInNewProcess() : run()).then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
