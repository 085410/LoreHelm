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
  const models = schema.createModels(mongoose);
  const repository = schema.createMethods(mongoose);
  const owner = new mongoose.Types.ObjectId();
  const peer = new mongoose.Types.ObjectId();
  const tenantId = 'fixture-tenant';
  const providerId = 'custom_0123456789abcdef01234567';
  const settings = {
    'fixture-model': {
      contextWindow: 200000,
      maxOutputTokens: 64000,
      outputTokenLimit: 32000,
      outputTokenParameter: 'max_completion_tokens',
    },
  };
  const scoped = (userId, work, tenant = tenantId) =>
    schema.tenantStorage.run({ tenantId: tenant, userId: String(userId) }, work);
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    const record = await models.ModelService.collection.insertOne({
      tenantId,
      userId: owner,
      providerId,
      providerType: 'openai_compatible',
      displayName: 'Fixture',
      enabled: true,
      baseURL: 'https://example.com/v1',
      connectionStatus: 'connected',
      encryptedApiKey: await schema.encryptV2('fixture-key'),
      discoveredModels: ['fixture-model'],
      enabledModels: ['fixture-model'],
      manualModels: [],
    });
    const service = (userId, tenant = tenantId) =>
      api.createModelService({
        repository,
        scope: { tenantId: tenant, userId },
        fetchModels: async () => [],
      });
    const update = {
      enabled: true,
      baseURL: 'https://example.com/v1',
      enabledModels: ['fixture-model'],
      modelSettings: settings,
    };
    const saved = await scoped(owner, () => service(owner).update(providerId, update));
    assert.deepEqual(saved.modelSettings, settings);
    assert.equal(saved.apiKeyConfigured, true);
    assert.equal(JSON.stringify(saved).includes('fixture-key'), false);
    await scoped(owner, () =>
      service(owner).update(providerId, { ...update, modelSettings: undefined }),
    );
    assert.deepEqual(
      (await scoped(owner, () => service(owner).list())).find(
        (item) => item.providerId === providerId,
      ).modelSettings,
      settings,
    );
    await assert.rejects(
      scoped(peer, () => service(peer).update(providerId, update)),
      /不存在/,
    );
    await assert.rejects(
      scoped(
        owner,
        () => service(owner, 'foreign-tenant').update(providerId, update),
        'foreign-tenant',
      ),
      /不存在/,
    );
    await assert.rejects(
      scoped(owner, () =>
        service(owner).update(providerId, { ...update, modelSettings: { unknown: {} } }),
      ),
      /模型参数无效/,
    );
    await assert.rejects(
      scoped(owner, () =>
        service(owner).update(providerId, {
          ...update,
          modelSettings: { 'fixture-model': { outputTokenLimit: -1 } },
        }),
      ),
      /模型参数无效/,
    );
    const bound = await scoped(peer, () =>
      api.resolveAgentModelService({
        repository,
        agent: {
          provider: providerId,
          model: 'fixture-model',
          modelServiceId: record.insertedId,
          modelCredentialOwnerUserId: owner,
          modelCredentialOwnerTenantId: tenantId,
        },
      }),
    );
    assert.deepEqual(bound.modelSettings, settings);
    assert.equal(bound.apiKey, 'fixture-key');
    assert.equal(
      await scoped(peer, () =>
        repository.getModelServiceRuntimeConfig({ tenantId, userId: peer }, providerId),
      ),
      null,
    );
    await models.ModelService.collection.insertOne({
      tenantId,
      userId: peer,
      providerId,
      providerType: 'openai_compatible',
      displayName: 'Peer',
      enabled: true,
      baseURL: 'https://example.com/v1',
      connectionStatus: 'connected',
      encryptedApiKey: await schema.encryptV2('fixture-peer-key'),
      discoveredModels: ['fixture-model'],
      enabledModels: ['fixture-model'],
      modelSettings: { 'fixture-model': { outputTokenLimit: 8000 } },
    });
    const personal = await scoped(peer, () =>
      repository.getModelServiceRuntimeConfig({ tenantId, userId: peer }, providerId),
    );
    assert.equal(personal.apiKey, 'fixture-peer-key');
    assert.equal(personal.modelSettings['fixture-model'].outputTokenLimit, 8000);
    assert.equal(bound.modelSettings['fixture-model'].outputTokenLimit, 32000);
    const crossTenant = await scoped(
      peer,
      () =>
        api.resolveAgentModelService({
          repository,
          agent: {
            provider: providerId,
            model: 'fixture-model',
            modelServiceId: record.insertedId,
            modelCredentialOwnerUserId: owner,
            modelCredentialOwnerTenantId: tenantId,
          },
        }),
      'official-instance-tenant',
    );
    assert.deepEqual(crossTenant.modelSettings, settings);
    await models.ModelService.collection.updateOne(
      { _id: record.insertedId },
      { $set: { discoveredModels: [], enabledModels: [] } },
    );
    await scoped(owner, () => service(owner).update(providerId, { ...update, enabled: false }));
    await scoped(owner, () => service(owner).update(providerId, { ...update, modelSettings: {} }));
    const cleared = await scoped(owner, () =>
      repository.getModelServiceRuntimeConfig({ tenantId, userId: owner }, providerId),
    );
    assert.deepEqual(cleared.modelSettings, {});
    assert.equal(cleared.apiKey, 'fixture-key');
    console.log('VERIFIED: model settings and ownership');
  } finally {
    await mongoose.disconnect();
    await mongo.stop();
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
    console.log('test port released');
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
