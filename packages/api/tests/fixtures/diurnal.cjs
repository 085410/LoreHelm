const assert = require('node:assert/strict');
const net = require('node:net');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.USE_REDIS = 'false';
const schema = require('@lorehelm/data-schemas');
const api = require(process.env.LOREHELM_DIURNAL_TEST_API ?? '@lorehelm/api');
const textOf = (parts) => parts.filter(p => p.type === 'text').map(p => p.text).join('');

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const port = mongo.instanceInfo.port;
  const { Message } = schema.createModels(mongoose);
  const owner = String(new mongoose.Types.ObjectId());
  const tenantId = 'derived-fixture';
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    await schema.tenantStorage.run({ tenantId, userId: owner }, async () => {
      const source = { content: [{ type: 'text', text: JSON.stringify({ metadata: { granularity: 'hour', timeField: 'time', entityFields: ['site'], metricFields: ['NO2'] }, records: Array.from({ length: 744 }, (_, i) => ({ time: `2026-01-${String(Math.floor(i / 24) + 1).padStart(2, '0')} ${String(i % 24).padStart(2, '0')}:00:00`, site: '合成站点', NO2: Math.floor(i / 24) + i % 24 + (i % 24 === 22 ? 100 : 0), units: { NO2: 'μg/m³' } })) }) }] };
      const scope = {};
      api.startExecutionTrace(scope, { requestId: 'derived-request', conversationId: 'derived-conversation', messageId: 'derived-answer' });
      api.setDatasetIdentity(scope, { tenantId, user: owner, conversationId: 'derived-conversation', messageId: 'derived-answer' });
      api.seriesRequest(scope).query = '绘制NO2月平均日变化曲线并展示表格';
      await api.invokeGuardedTool({ scope, key: 'fixture-source', toolCallId: 'derived-source-call', args: {}, invoke: async () => source });
      const raw = [{ type: 'text', text: '最高在23时，均值999。\n\n变化原因需要更多气象和排放证据。' }];
      const final = api.finalizeDelivery({ scope, parts: raw, finishReason: 'stop' });
      assert.equal(final.delivery.status, 'PARTIAL');
      assert.equal(final.failure.diagnostics.code, 'UPSTREAM_STATISTICS_MISSING');
      const response = await api.persistDeliveryFailure({ scope, error: new Error('统计说明未确认'), stage: 'UPSTREAM_STATISTICS', userMessage: { messageId: 'derived-question', conversationId: 'derived-conversation', parentMessageId: 'root', sender: 'User', isCreatedByUser: true, text: 'NO2月平均日变化' }, responseMessageId: 'derived-answer', content: raw, save: async message => { await Message.create({ ...message, user: owner, tenantId }); } });
      const stored = await Message.findOne({ messageId: 'derived-answer', user: owner, tenantId }).lean();
      const wire = api.sanitizeMessageForTransmit(response);
      assert.equal(textOf(stored.content), textOf(wire.content));
      const text = textOf(stored.content);
      assert(text.includes('暂无法完成这部分分析'));
      assert(text.includes('已取得的明细仍可查看'));
      assert(!text.includes('模型或后端'));
      assert(!text.includes('999'));
      assert(!text.includes('```ratechart'));
      const descriptors = api.resultTables(scope);
      assert.equal(descriptors.length, 1);
      const page = await api.getResultTablePage({ tenantId, user: owner, conversationId: 'derived-conversation', messageId: 'derived-answer', id: descriptors[0].id, pageSize: '25' });
      assert.equal(page.rowCount, 744);
      assert.equal(page.rows.length, 25);
      await schema.tenantStorage.run({ tenantId: 'foreign-tenant', userId: owner }, async () => { assert.equal(await api.getResultTablePage({ tenantId: 'foreign-tenant', user: owner, conversationId: 'derived-conversation', messageId: 'derived-answer', id: descriptors[0].id }), null); });
      assert.equal(stored.metadata.resultDelivery.status, 'PARTIAL');
      assert.equal(stored.metadata.executionTrace.status, 'PARTIAL');
      assert.equal(stored.metadata.executionTrace.requestId, 'derived-request');
      assert.equal(stored.parentMessageId, 'derived-question');
      assert.equal(await Message.countDocuments({ user: owner, tenantId }), 2);
      console.log('VERIFIED: upstream statistics guard retains 744 source rows with tenant isolation, no locally computed chart, matching wire and persisted messages, incomplete audit');
    });
  } finally {
    await mongoose.disconnect(); await mongo.stop();
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
    await new Promise(resolve => probe.close(resolve));
    console.log('VERIFIED: temporary Mongo stopped and port released');
  }
}
main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
