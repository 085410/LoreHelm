const assert = require('node:assert/strict');
const net = require('node:net');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const axios = require('axios');
const catalogs = require('./catalogs.json');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.CREDS_KEY = 'ab'.repeat(32);
process.env.CREDS_IV = 'cd'.repeat(16);
process.env.USE_REDIS = 'false';
const schema = require('@lorehelm/data-schemas');
const api = require('@lorehelm/api');

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const port = mongo.instanceInfo.port;
  const originalGet = axios.get;
  const models = schema.createModels(mongoose);
  const db = schema.createMethods(mongoose);
  const providerId = 'custom_0123456789abcdef01234567';
  const a = { tenantId: 'tenant-a', userId: new mongoose.Types.ObjectId() };
  const peer = { tenantId: 'tenant-a', userId: new mongoose.Types.ObjectId() };
  const b = { tenantId: 'tenant-b', userId: new mongoose.Types.ObjectId() };
  const run = (scope, fn) => schema.tenantStorage.run({ tenantId: scope.tenantId, userId: String(scope.userId) }, fn);
  let responseMissing = false;
  let responseFailure = false;
  let delayed;
  let bailianPayload = catalogs.bailian;
  let bailianFailure = false;
  const zhipuModels = ['glm-4.5', 'glm-4.5-air', 'glm-4.6', 'glm-4.7', 'glm-5', 'glm-5-turbo', 'glm-5.1', 'glm-5.2', 'glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx'];
  axios.get = async (url, options) => {
    if (url.startsWith('https://dashscope.aliyuncs.com/api/v1/models?')) {
      if (bailianFailure) throw new Error('ECONNREFUSED');
      return { data: options.headers.Authorization === 'Bearer fixture-bailian-a'
        ? bailianPayload
        : { output: { models: [{ model: 'qwen3.8-max', features: ['function-calling'] }] } } };
    }
    if (url === 'https://open.bigmodel.cn/api/paas/v4/models')
      return { data: { data: zhipuModels.map((id) => ({ id, object: 'model', created: 1, owned_by: 'zhipu' })) } };
    if (responseFailure) throw new Error('ECONNREFUSED');
    if (delayed) await delayed.promise;
    const count = options.headers.Authorization === 'Bearer fixture-a' ? 100000 : 64000;
    const record = responseMissing ? { id: 'same-model' } : { id: 'same-model', context_window: count,
      max_input_tokens: count - 8000, max_output_tokens: 32000,
      capabilities: { reasoning: true, tools: true, web_search: false }, api_key: 'must-not-persist' };
    return { data: { data: [record] } };
  };
  const service = (scope) => api.createModelService({ repository: db, scope, fetchModels: api.fetchModels });
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    for (const [scope, key] of [[a, 'fixture-a'], [b, 'fixture-b']]) {
      await run(scope, async () => db.createCustomModelService({ scope, providerId, displayName: 'Fixture', baseURL: 'https://8.8.8.8/v1', apiKey: key }));
    }
    await run(a, async () => {
      const result = await service(a).discover(providerId);
      assert.equal(result.provider.modelMetadata['same-model'].capacities.contextWindow.value, 100000);
      const serialized = JSON.stringify(result.provider);
      assert(!serialized.includes('fixture-a') && !serialized.includes('must-not-persist') && !serialized.includes('apiKeyHash'));
    });
    await run(b, async () => {
      const result = await service(b).discover(providerId);
      assert.equal(result.provider.modelMetadata['same-model'].capacities.contextWindow.value, 64000);
      const stored = (await db.listModelServices(b))[0];
      assert.equal(stored.modelMetadata['same-model'].capacities.contextWindow.value, 64000);
    });
    await run(peer, async () => {
      assert.equal((await db.listModelServices(peer)).length, 0);
      assert.equal(await db.getModelServiceRuntimeConfig(peer, providerId), null);
      assert.equal(await db.updateModelServiceDiscovery({ scope: peer, providerId, connectionStatus: 'connected', modelMetadata: {}, discoveredModels: [] }), null);
    });
    await run(a, async () => {
      assert.equal((await db.listModelServices(a))[0].modelMetadata['same-model'].capacities.contextWindow.value, 100000);
      const manual = { maxOutputTokens: 16000, outputTokenLimit: 8000, capabilityOverrides: { tools: false }, modelIdentity: 'verified-fixture-model', requestProtocol: 'chat-completions', reasoningReplay: 'enabled' };
      const savedManual = await service(a).update(providerId, { enabled: true, baseURL: 'https://8.8.8.8/v1', enabledModels: ['same-model'], modelSettings: { 'same-model': manual } });
      assert.deepEqual(savedManual.modelMetadata['same-model'].capabilities.tools, { supported: false, source: 'USER' });
      responseFailure = true;
      await assert.rejects(service(a).discover(providerId));
      let stored = (await db.listModelServices(a))[0];
      assert.equal(stored.modelMetadata['same-model'].capacities.contextWindow.value, 100000);
      assert(stored.lastError);
      responseFailure = false;
      responseMissing = true;
      await service(a).discover(providerId);
      stored = (await db.listModelServices(a))[0];
      assert.deepEqual(stored.modelMetadata['same-model'].capacities, {});
      assert.deepEqual(stored.modelMetadata['same-model'].capabilities, {});
      assert.equal(stored.modelSettings['same-model'].outputTokenLimit, 8000);
      assert.deepEqual(stored.modelSettings['same-model'].capabilityOverrides, { tools: false });
      assert.deepEqual((await service(a).list()).find((row) => row.providerId === providerId).modelMetadata['same-model'].capabilities.tools, { supported: false, source: 'USER' });
      responseMissing = false;
      await service(a).discover(providerId);
      const beforeChange = (await db.listModelServices(a))[0];
      await db.updateModelServiceDiscovery({ scope: a, providerId, connectionStatus: 'connected', discoveredModels: ['same-model'], modelMetadata: { 'same-model': { ...beforeChange.modelMetadata['same-model'], protocols: { supported: ['responses'], source: 'API' } } } });
      assert.equal((await service(a).list()).find((row) => row.providerId === providerId).modelCapabilities['same-model'].requestProtocol, 'chat-completions');
      await assert.rejects(service(a).update(providerId, { enabled: true, baseURL: 'https://8.8.8.8/v1', enabledModels: ['same-model'], modelSettings: { 'same-model': manual } }), (error) => error.code === 'INVALID_MODEL_SETTINGS');
      await service(a).update(providerId, { enabled: true, baseURL: 'https://8.8.4.4/v1', enabledModels: ['same-model'], modelSettings: { 'same-model': manual } });
      assert.deepEqual((await db.listModelServices(a))[0].modelMetadata, {});
      assert.deepEqual((await db.listModelServices(a))[0].modelSettings['same-model'], { maxOutputTokens: 16000, outputTokenLimit: 8000 });
      await service(a).discover(providerId);
      await service(a).update(providerId, { enabled: true, baseURL: 'https://8.8.4.4/v1', enabledModels: ['same-model'], modelSettings: { 'same-model': manual } });
      delayed = {};
      delayed.promise = new Promise((resolve) => { delayed.resolve = resolve; });
      let started;
      const entered = new Promise((resolve) => { started = resolve; });
      const getBeforeDelay = axios.get;
      axios.get = async (...args) => { started(); return getBeforeDelay(...args); };
      const refresh = service(a).discover(providerId);
      await entered;
      await service(a).update(providerId, { enabled: true, baseURL: 'https://8.8.4.4/v1', enabledModels: ['same-model'], apiKey: 'fixture-new' });
      delayed.resolve();
      await assert.rejects(refresh, (error) => error.code === 'MODEL_SERVICE_CHANGED');
      stored = (await db.listModelServices(a))[0];
      assert.deepEqual(stored.modelMetadata, {});
      assert.equal(stored.connectionStatus, 'unchecked');
      assert.equal(stored.modelSettings['same-model'].outputTokenLimit, 8000);
      assert.equal(stored.modelSettings['same-model'].capabilityOverrides, undefined);
      assert.equal(stored.modelSettings['same-model'].modelIdentity, undefined);
      assert.equal(stored.modelSettings['same-model'].requestProtocol, undefined);
      assert.equal(stored.modelSettings['same-model'].reasoningReplay, undefined);
    });
    await run(a, async () => {
      await db.upsertModelService({ scope: a, providerId: 'zhipu-ai', displayName: 'Zhipu fixture', enabled: false, baseURL: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'fixture-zhipu', enabledModels: [] });
      const discovery = await service(a).discover('zhipu-ai');
      assert.equal(discovery.models.length, 11);
      assert.equal(discovery.provider.modelMetadata['glm-4.5'].capabilities.tools.source, 'PROFILE');
      const before = (await db.listModelServices(a)).find((row) => row.providerId === 'zhipu-ai');
      assert.deepEqual(before.modelMetadata['glm-4.5'].capabilities, {});
      const listed = (await service(a).list()).find((row) => row.providerId === 'zhipu-ai');
      for (const model of zhipuModels) {
        assert.equal(listed.modelMetadata[model].capabilities.tools.supported, true);
        assert.equal(listed.modelMetadata[model].capabilities.reasoning.supported, true);
      }
      assert.equal(listed.modelMetadata['glm-5.3-flash'].capabilities.vision.supported, true);
      assert.equal(listed.modelMetadata['glm-5.3'].capabilities.webSearch.source, 'PROFILE');
      assert.deepEqual(listed.enabledModels, []);
      assert.equal(listed.enabled, false);
      assert(!JSON.stringify(listed).includes('fixture-zhipu'));
      assert.deepEqual((await db.listModelServices(a)).find((row) => row.providerId === 'zhipu-ai'), before);
    });
    await run(peer, async () => {
      const other = (await service(peer).list()).find((row) => row.providerId === 'zhipu-ai');
      assert.deepEqual(other.discoveredModels, []);
      assert.deepEqual(other.modelMetadata, {});
    });
    for (const [scope, key] of [[a, 'fixture-bailian-a'], [b, 'fixture-bailian-b']]) {
      await run(scope, async () => {
        await db.upsertModelService({ scope, providerId: 'alibaba-bailian', displayName: 'Bailian fixture', enabled: false, baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: key, enabledModels: [], modelSettings: { 'qwen3.8-max': { outputTokenLimit: 8000 } } });
        const discovery = await service(scope).discover('alibaba-bailian');
        const stored = (await db.listModelServices(scope)).find((row) => row.providerId === 'alibaba-bailian');
        const listed = (await service(scope).list()).find((row) => row.providerId === 'alibaba-bailian');
        assert.deepEqual(discovery.provider.modelMetadata, listed.modelMetadata);
        for (const [model, entry] of Object.entries(stored.modelMetadata)) {
          assert.deepEqual(listed.modelMetadata[model].capacities, entry.capacities);
          for (const [capability, declaration] of Object.entries(entry.capabilities))
            assert.deepEqual(listed.modelMetadata[model].capabilities[capability], declaration);
          for (const [capability, declaration] of Object.entries(listed.modelMetadata[model].capabilities))
            if (!entry.capabilities[capability]) assert.equal(declaration.source, 'CATALOG');
        }
        assert.deepEqual((await db.listModelServices(scope)).find((row) => row.providerId === 'alibaba-bailian').modelMetadata, stored.modelMetadata);
        assert.equal(stored.modelMetadata['qwen3.8-max'].capabilities.tools.source, 'API');
        assert.equal(stored.modelMetadata['qwen3.8-max'].capabilities.webSearch?.supported, scope === a ? true : undefined);
        assert(!JSON.stringify(listed).includes(key));
        assert.equal(listed.modelSettings['qwen3.8-max'].outputTokenLimit, 8000);
        assert.deepEqual(listed.enabledModels, []);
        assert.equal(listed.enabled, false);
      });
    }
    await run(a, async () => {
      bailianFailure = true;
      await assert.rejects(service(a).discover('alibaba-bailian'));
      let stored = (await db.listModelServices(a)).find((row) => row.providerId === 'alibaba-bailian');
      assert.equal(stored.modelMetadata['qwen3.8-max'].capabilities.webSearch.supported, true);
      bailianFailure = false;
      bailianPayload = { output: { models: [{ model: 'qwen3.8-max' }] } };
      await service(a).discover('alibaba-bailian');
      stored = (await db.listModelServices(a)).find((row) => row.providerId === 'alibaba-bailian');
      assert.deepEqual(stored.modelMetadata['qwen3.8-max'].capabilities, {});
      assert.equal(stored.modelSettings['qwen3.8-max'].outputTokenLimit, 8000);
    });
    await run(b, async () => {
      const stored = (await db.listModelServices(b)).find((row) => row.providerId === 'alibaba-bailian');
      assert.deepEqual(stored.modelMetadata['qwen3.8-max'].capabilities, { tools: { supported: true, source: 'API' } });
    });
    await run(peer, async () => {
      const listed = (await service(peer).list()).find((row) => row.providerId === 'alibaba-bailian');
      assert.deepEqual(listed.discoveredModels, []);
      assert.deepEqual(listed.modelMetadata, {});
    });
    console.log('VERIFIED: native Bailian format survives real discovery, persistence and service reads; scoped replies, failed/metadata-free refresh and operator settings remain isolated');
    console.log('VERIFIED: metadata-free Zhipu discovery and existing service lists expose sourced native capabilities without database writes on read, enabling models, leaking keys or crossing owners');
    console.log('VERIFIED: real catalog fetch, persisted metadata, tenant/owner isolation, safe summaries, failed/metadata-free refresh, manual settings preserved, endpoint/key invalidation and stale response rejection');
    console.log('VERIFIED: manual capability/protocol/identity/replay settings survive refresh, honor protocol denials, and reset on binding changes without discarding output budgets');
  } finally {
    axios.get = originalGet;
    await mongoose.disconnect();
    await mongo.stop();
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
    await new Promise((resolve) => probe.close(resolve));
    console.log('VERIFIED: temporary Mongo process stopped and test port released');
  }
}
main().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
