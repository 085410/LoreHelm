const assert = require('node:assert/strict');
const net = require('node:net');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.USE_REDIS = 'false';
const schema = require('@lorehelm/data-schemas');
const api = require(process.env.LOREHELM_PROTOCOL_TEST_API ?? '@lorehelm/api');
const { AIMessage } = require('@librechat/agents/langchain/messages');

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const port = mongo.instanceInfo.port;
  const { Message } = schema.createModels(mongoose);
  const owner = String(new mongoose.Types.ObjectId());
  const tenantId = 'protocol-fixture';
  const dsml = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="TOOL_SEARCH_mcp_fixture"><｜｜DSML｜｜ parameter name="code">{}</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>';
  const scope = {};
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    await schema.tenantStorage.run({ tenantId, userId: owner }, async () => {
      api.startExecutionTrace(scope, { requestId: 'request-fake', conversationId: 'conversation-fake', messageId: 'answer-fake' });
      const parts = [{ type: 'text', text: '已有可用说明。\n' + dsml }];
      const completion = api.recordMainCompletion({ message: new AIMessage({ content: parts[0].text, response_metadata: { finish_reason: 'stop' } }) });
      assert.equal(completion.toolCallCount, 0);
      const finalized = api.finalizeDelivery({ scope, parts, finishReason: 'stop' });
      assert.equal(finalized.delivery.status, 'PARTIAL');
      const response = await api.persistDeliveryFailure({ scope, error: Object.assign(new Error('未执行的正文工具请求'), { code: 'MODEL_TEXT_TOOL_CALL' }), stage: 'MODEL_TOOL_PROTOCOL', userMessage: { messageId: 'user-fake', conversationId: 'conversation-fake', parentMessageId: 'root', sender: 'User', isCreatedByUser: true, text: '介绍当前规则' }, responseMessageId: 'answer-fake', content: parts, completion,
        save: async (message) => { await Message.create({ ...message, user: owner, tenantId }); } });
      const stored = await Message.findOne({ messageId: 'answer-fake', user: owner, tenantId }).lean();
      const transmitted = api.sanitizeMessageForTransmit(response);
      assert.deepEqual(JSON.parse(JSON.stringify(stored.content)), JSON.parse(JSON.stringify(transmitted.content)));
      assert(!JSON.stringify(stored.content).includes('DSML'));
      assert.equal(stored.metadata.mainCompletion.finishReason, 'stop');
      assert.equal(stored.metadata.mainCompletion.rawToolCallCount, 0);
      assert.equal(stored.metadata.mainCompletion.toolCallCount, 0);
      assert.equal(stored.metadata.resultDelivery.status, 'PARTIAL');
      assert.equal(stored.metadata.resultDeliveryError.diagnostics.code, 'MODEL_TEXT_TOOL_CALL');
      assert.equal(stored.metadata.executionTrace.status, 'PARTIAL');
      assert.equal(stored.metadata.executionTrace.requestId, 'request-fake');
      assert.equal(stored.messageId, 'answer-fake');
      assert.equal(stored.parentMessageId, 'user-fake');
      assert.equal(await Message.countDocuments({ user: owner, tenantId }), 2);
    });
    console.log('VERIFIED: actual message schema persists matching sanitized content, incomplete status, exact parent/message/request identity and true zero native calls');
  } finally {
    await mongoose.disconnect(); await mongo.stop();
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
    await new Promise(resolve => probe.close(resolve));
    console.log('VERIFIED: fixture Mongo stopped and port released');
  }
}
main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
