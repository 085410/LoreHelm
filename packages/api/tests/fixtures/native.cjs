const assert = require('node:assert/strict');
const net = require('node:net');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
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
  const models = schema.createModels(mongoose), repository = schema.createMethods(mongoose);
  const owner = new mongoose.Types.ObjectId(), peer = new mongoose.Types.ObjectId();
  const tenantId = 'native-fixture', providerId = 'custom_0123456789abcdef01234567', model = 'fixture';
  const scoped = (userId, task, tenant = tenantId) => schema.tenantStorage.run({ tenantId: tenant, userId: String(userId) }, task);
  const service = (userId) => api.createModelService({ repository, scope: { tenantId, userId }, fetchModels: async () => [] });
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    const encryptedApiKey = await schema.encryptV2('native-fixture-key');
    const record = await models.ModelService.collection.insertOne({ tenantId, userId: owner, providerId, providerType: 'openai_compatible', displayName: 'Fixture', enabled: true,
      baseURL: 'https://open.bigmodel.cn/api/paas/v4', connectionStatus: 'connected', encryptedApiKey,
      discoveredModels: [model], enabledModels: [model], manualModels: [], modelMetadata: { [model]: { capacities: {}, capabilities: { webSearch: { supported: true, source: 'API' }, tools: { supported: true, source: 'API' } } } } });
    const update = { enabled: true, baseURL: 'https://open.bigmodel.cn/api/paas/v4', enabledModels: [model], modelSettings: { [model]: { nativeWebSearch: true } } };
    await scoped(owner, () => service(owner).update(providerId, update));
    const runtime = await scoped(owner, () => repository.getModelServiceRuntimeConfig({ tenantId, userId: owner }, providerId));
    assert.equal(runtime.modelSettings[model].nativeWebSearch, true);
    assert.equal(runtime.apiKey, 'native-fixture-key');
    const summary = await scoped(owner, () => service(owner).list());
    assert.equal(summary.find(row => row.providerId === providerId).modelCapabilities[model].defaultWebSearch, true);
    assert.ok(!JSON.stringify(summary).includes('native-fixture-key'));
    await assert.rejects(scoped(peer, () => service(peer).update(providerId, update)));
    const agent = { id: 'cross-tenant-official', provider: providerId, model, modelServiceId: record.insertedId, modelCredentialOwnerUserId: owner, modelCredentialOwnerTenantId: tenantId };
    const caps = await scoped(peer, () => api.assistantModelCapabilities(agent, repository), 'other-tenant');
    assert.deepEqual(caps, { tools: true, requestProtocol: 'chat-completions', reasoningReplay: false, nativeSearch: 'zhipu', defaultWebSearch: true });
    assert.equal(await scoped(peer, () => api.assistantModelCapabilities({ ...agent, modelCredentialOwnerUserId: peer }, repository), 'other-tenant'), undefined);
    await models.ModelService.collection.updateOne({ _id: record.insertedId }, { $set: { modelMetadata: { [model]: { capacities: {}, capabilities: { webSearch: { supported: false, source: 'API' }, tools: { supported: false, source: 'API' } } } } } });
    const revoked = await scoped(owner, () => repository.getModelServiceRuntimeConfig({ tenantId, userId: owner }, providerId));
    assert.deepEqual(api.modelServiceRuntimeCapabilities(revoked)[model], { tools: false, requestProtocol: 'chat-completions', reasoningReplay: false, defaultWebSearch: false });
    console.log('VERIFIED: native settings persistence, owner isolation, cross-tenant official binding, revocation');
  } finally {
    await mongoose.disconnect(); await mongo.stop();
    await new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(port, '127.0.0.1', () => server.close(resolve)); });
    console.log('native fixture test port released');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
