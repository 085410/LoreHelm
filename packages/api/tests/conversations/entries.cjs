const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, tenantStorage } = require('@lorehelm/data-schemas');
const { createServer } = require('node:net');
const path = require('node:path'),
  root = path.resolve(__dirname, '../../../..');
require('module-alias').addAlias('~', path.join(root, 'api'));
process.env.MEILI_HOST = '';
process.env.MEILI_MASTER_KEY = '';
process.env.USE_REDIS = 'false';
(async () => {
  let mongo, port;
  try {
    mongo = await MongoMemoryServer.create({
      binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
      instance: { dbName: 'history_entries_fixture' },
    });
    port = new URL(mongo.getUri()).port;
    await mongoose.connect(mongo.getUri());
    createModels(mongoose);
    const db = require(root + '/api/models');
    const { duplicateConversation, forkConversation } = require(
      root + '/api/server/utils/import/fork',
    );
    const { createImportBatchBuilder } = require(
      root + '/api/server/utils/import/importBatchBuilder',
    );
    const user = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run({ tenantId: 'history-entries-fixture', userId: user }, async () => {
      const seedIds = Array.from({ length: 29 }, () => randomUUID());
      await mongoose.models.Conversation.insertMany(
        seedIds.map((conversationId) => ({
          conversationId,
          user,
          endpoint: 'openAI',
          model: 'fixture-model',
          title: 'fixture',
        })),
      );
      const message = await db.saveMessage(
        { userId: user },
        {
          conversationId: seedIds[0],
          messageId: randomUUID(),
          parentMessageId: '00000000-0000-0000-0000-000000000000',
          text: 'fixture input',
          isCreatedByUser: true,
          sender: 'User',
          endpoint: 'openAI',
        },
      );
      await db.saveConvo({ userId: user }, { conversationId: seedIds[0] });
      const duplicated = await duplicateConversation({ userId: user, conversationId: seedIds[0] });
      assert.equal(duplicated.messages.length, 1);
      assert.equal((await db.getConversationHistoryUsage(user)).current, 30);
      const before = await mongoose.models.Message.countDocuments({ user });
      await assert.rejects(
        () => duplicateConversation({ userId: user, conversationId: seedIds[0] }),
        (e) => e.code === 'CONVERSATION_HISTORY_LIMIT',
      );
      await assert.rejects(
        () =>
          forkConversation({
            requestUserId: user,
            originalConvoId: seedIds[0],
            targetMessageId: message.messageId,
            records: true,
          }),
        (e) => e.code === 'CONVERSATION_HISTORY_LIMIT',
      );
      assert.equal(await mongoose.models.Message.countDocuments({ user }), before);
      await db.deleteConvos(user, { conversationId: duplicated.conversation.conversationId });
      const batch = createImportBatchBuilder(user);
      for (let i = 0; i < 2; i++) {
        batch.startConversation('openAI');
        batch.addUserMessage('fixture import');
        batch.finishConversation('fixture import', new Date(), { model: 'fixture-model' });
      }
      await assert.rejects(
        () => batch.saveBatch(),
        (e) => e.code === 'CONVERSATION_HISTORY_LIMIT' && e.current === 29 && e.requested === 2,
      );
      assert.equal((await db.getConversationHistoryUsage(user)).current, 29);
      assert.equal(await mongoose.models.Message.countDocuments({ user }), before - 1);
      const forked = await forkConversation({
        requestUserId: user,
        originalConvoId: seedIds[0],
        targetMessageId: message.messageId,
        records: true,
      });
      assert.equal(forked.messages.length, 1);
      assert.equal((await db.getConversationHistoryUsage(user)).current, 30);
      console.log(
        'PASS actual ImportBatchBuilder, duplicateConversation and forkConversation: 29→30, rejection without orphan messages, batch import all rejected, deletion and fork recovery',
      );
    });
  } finally {
    if (mongoose.connection.readyState === 1)
      await require(root + '/api/cache/getLogStores').shutdown();
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
    if (port) {
      const probe = createServer();
      await new Promise((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(Number(port), '127.0.0.1', resolve);
      });
      await new Promise((resolve) => probe.close(resolve));
      console.log('released entry test port', port);
    }
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
