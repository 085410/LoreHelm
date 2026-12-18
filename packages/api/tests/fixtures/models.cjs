const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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
const {
  Constants,
  ResourceType,
  PrincipalType,
  PermissionBits,
} = require('@lorehelm/data-provider');
const root = path.resolve(__dirname, '../../../..');

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const port = mongo.instanceInfo.port;
  const models = schema.createModels(mongoose);
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.join(root, 'api') });
    const db = require('~/models');
    const {
      canAccessAgentFromBody,
    } = require('~/server/middleware/accessResources/canAccessAgentFromBody');
    const owner = new mongoose.Types.ObjectId();
    const peer = new mongoose.Types.ObjectId();
    const outsider = new mongoose.Types.ObjectId();
    const foreign = new mongoose.Types.ObjectId();
    const provider = 'custom_0123456789abcdef01234567';
    const model = 'fixture-model';
    const serviceId = new mongoose.Types.ObjectId();
    const platformServiceId = new mongoose.Types.ObjectId();
    const platform = new mongoose.Types.ObjectId();
    const encryptedApiKey = await schema.encryptV2('fixture-owner-key');
    await models.ModelService.collection.insertMany([
      {
        _id: serviceId,
        userId: owner,
        tenantId: 'tenant-a',
        providerId: provider,
        providerType: 'openai_compatible',
        displayName: 'Fixture owner service',
        enabled: true,
        baseURL: 'https://203.0.113.10/v1',
        connectionStatus: 'connected',
        encryptedApiKey,
        discoveredModels: [model],
        enabledModels: [model],
        manualModels: [],
      },
      {
        _id: platformServiceId,
        userId: platform,
        tenantId: 'platform-tenant',
        providerId: provider,
        providerType: 'openai_compatible',
        displayName: 'Fixture platform service',
        enabled: true,
        baseURL: 'https://203.0.113.11/v1',
        connectionStatus: 'connected',
        encryptedApiKey: await schema.encryptV2('fixture-platform-key'),
        discoveredModels: [model],
        enabledModels: [model],
        manualModels: [],
      },
    ]);
    await models.User.collection.insertMany([
      ...[owner, peer, outsider].map((_id) => ({
        _id,
        tenantId: 'tenant-a',
        role: 'USER',
        email: `fixture-${_id}`,
      })),
      { _id: foreign, tenantId: 'tenant-b', role: 'USER', email: `fixture-${foreign}` },
    ]);
    const shared = {
      _id: new mongoose.Types.ObjectId(),
      id: 'agent_fixture_shared',
      tenantId: 'tenant-a',
      author: owner,
      name: 'Fixture shared',
      provider,
      model,
      tools: [],
      sourceType: 'TENANT_MANAGED',
      modelServiceId: serviceId,
      modelCredentialOwnerUserId: owner,
      modelCredentialOwnerTenantId: 'tenant-a',
    };
    const catalogId = new mongoose.Types.ObjectId();
    const official = ['tenant-a', 'tenant-b'].map((tenantId) => ({
      ...shared,
      _id: new mongoose.Types.ObjectId(),
      id: `agent_fixture_official_${tenantId}`,
      tenantId,
      sourceType: 'PLATFORM_MANAGED',
      catalogId,
      entitlementId: new mongoose.Types.ObjectId(),
      modelServiceId: platformServiceId,
      modelCredentialOwnerUserId: platform,
      modelCredentialOwnerTenantId: 'platform-tenant',
    }));
    await models.Agent.collection.insertMany([shared, ...official]);
    await models.AgentCatalog.collection.insertOne({
      _id: catalogId,
      key: 'fixture-official',
      status: 'ACTIVE',
    });
    await models.TenantAgentEntitlement.collection.insertMany(
      official.map((agent) => ({
        _id: agent.entitlementId,
        tenantId: agent.tenantId,
        catalogId,
        status: 'ACTIVE',
        provisionedAgentId: agent._id,
      })),
    );
    await models.AclEntry.collection.insertMany([
      ...[owner, peer].map((principalId) => ({
        principalId,
        principalType: PrincipalType.USER,
        resourceType: ResourceType.AGENT,
        resourceId: shared._id,
        tenantId: 'tenant-a',
        permBits: PermissionBits.VIEW,
      })),
      ...official.map((agent, index) => ({
        principalId: index ? foreign : peer,
        principalType: PrincipalType.USER,
        resourceType: ResourceType.AGENT,
        resourceId: agent._id,
        tenantId: agent.tenantId,
        permBits: PermissionBits.VIEW,
      })),
    ]);
    let captured;
    let callerModels = {};
    let principalCalls = 0;
    const emitted = [];
    const workflow = api.createWorkflowIntegration({
      auth: (_req, _res, next) => next(),
      config: (_req, _res, next) => next(),
    });
    const stubApi = {
      ...api,
      sendEvent: (_res, event) => emitted.push(event),
      resolveAssistantModelExecutionPrincipal: async (input) => {
        principalCalls++;
        captured = await api.resolveAssistantModelExecutionPrincipal(input);
        throw new Error('FIXTURE_PRINCIPAL_REACHED');
      },
    };
    const sandbox = {
      module: { exports: {} },
      require: (name) => {
        if (name === '@lorehelm/api') return stubApi;
        if (name === '~/models') return db;
        if (name === '~/server/services/Workflow') return workflow;
        if (name === '~/server/controllers/ModelController')
          return { getModelsConfig: async () => callerModels };
        if (name === '~/server/controllers/agents/callbacks')
          return { createToolEndCallback: () => () => {}, getDefaultHandlers: () => ({}) };
        if (name === './skillDeps')
          return { getSkillDbMethods: () => ({}), getSkillToolDeps: () => ({}) };
        if (name === '~/cache') return { logViolation: async () => {} };
        if (name === '~/server/services/PermissionService') return require(name);
        if (name.startsWith('~') || name.startsWith('./')) return {};
        return require(name);
      },
    };
    const filename = path.join(root, 'api/server/services/Endpoints/agents/initialize.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
    const initialize = sandbox.module.exports.initializeClient;
    const response = () => ({
      code: 200,
      status(value) {
        this.code = value;
        return this;
      },
      json(value) {
        this.value = value;
        return this;
      },
    });
    const request = (userId, tenantId, agent) => ({
      user: { id: String(userId), tenantId, role: 'USER' },
      body: {
        endpoint: 'agents',
        agent_id: agent.id,
        messageId: 'fixture-message',
        text: 'fixture',
      },
      config: { endpoints: { agents: { capabilities: [] }, custom: [] } },
    });
    const access = canAccessAgentFromBody({ requiredPermission: PermissionBits.VIEW });
    async function execute(userId, tenantId, agent, allowed = true) {
      return schema.tenantStorage.run({ tenantId, userId: String(userId) }, async () => {
        const req = request(userId, tenantId, agent);
        const res = response();
        let passed = false;
        await access(req, res, () => {
          passed = true;
        });
        assert.equal(passed, allowed);
        if (!allowed) {
          assert.ok(res.code >= 400);
          return;
        }
        await assert.rejects(
          initialize({ req, res, endpointOption: { agent: Promise.resolve({ ...agent }) } }),
          /FIXTURE_PRINCIPAL_REACHED/,
        );
        assert.ok(!JSON.stringify(req).includes('fixture-owner-key'));
        return captured;
      });
    }
    for (const userId of [owner, peer]) {
      const principal = await execute(userId, 'tenant-a', shared);
      assert.equal(principal.modelService.apiKey, 'fixture-owner-key');
      assert.equal(String(principal.modelService.userId), String(owner));
    }
    for (const [index, agent] of official.entries()) {
      const principal = await execute(index ? foreign : peer, agent.tenantId, agent);
      assert.equal(principal.modelService.apiKey, 'fixture-platform-key');
      assert.equal(principal.modelService.tenantId, 'platform-tenant');
    }
    let childInitializations = 0;
    async function discoverOfficialChild() {
      return schema.tenantStorage.run(
        { tenantId: 'tenant-b', userId: String(foreign) },
        async () => {
          const child = official[1];
          return api.discoverConnectedAgents(
            {
              req: request(foreign, 'tenant-b', child),
              res: response(),
              primaryConfig: {
                id: 'agent_fixture_parent',
                edges: [{ from: 'agent_fixture_parent', to: child.id, edgeType: 'direct' }],
              },
              allowedProviders: new Set(),
              modelsConfig: {},
            },
            {
              getAgent: db.getAgent,
              isAgentRuntimeEnabled: db.isAgentRuntimeEnabled,
              checkPermission: require('~/server/services/PermissionService').checkPermission,
              logViolation: async () => {},
              db,
              initializeAgent: async ({ agent }) => {
                childInitializations++;
                const principal = await api.resolveAssistantModelExecutionPrincipal({
                  repository: db,
                  agent,
                  persistedAssistant: true,
                  appConfig: request(foreign, 'tenant-b', child).config,
                });
                assert.equal(principal.modelService.apiKey, 'fixture-platform-key');
                return { ...agent, model_parameters: { model }, edges: [] };
              },
            },
          );
        },
      );
    }
    const activeChild = await discoverOfficialChild();
    assert.equal(activeChild.agentConfigs.size, 1);
    assert.equal(childInitializations, 1);
    const bound = await execute(peer, 'tenant-a', shared);
    let callerKeyReads = 0;
    const credentialDb = {
      getUserKeyValues: async ({ userId }) => {
        assert.equal(userId, String(peer));
        callerKeyReads++;
        return { apiKey: 'fixture-caller-key' };
      },
    };
    const boundRequest = request(peer, 'tenant-a', shared);
    boundRequest.config = bound.appConfig;
    const boundOptions = await api
      .getProviderConfig({ provider, appConfig: bound.appConfig })
      .getOptions({
        req: boundRequest,
        endpoint: provider,
        model_parameters: { model },
        db: credentialDb,
      });
    assert.equal(boundOptions.llmConfig.apiKey, 'fixture-owner-key');
    assert.equal(callerKeyReads, 0);
    const personalRequest = request(peer, 'tenant-a', shared);
    personalRequest.body.key = String(Date.now() + 60000);
    personalRequest.config.endpoints.custom = [
      {
        name: provider,
        apiKey: 'user_provided',
        baseURL: 'https://203.0.113.12/v1',
        models: { default: [model], fetch: false },
      },
    ];
    const personalOptions = await api
      .getProviderConfig({ provider, appConfig: personalRequest.config })
      .getOptions({
        req: personalRequest,
        endpoint: provider,
        model_parameters: { model },
        db: credentialDb,
      });
    assert.equal(personalOptions.llmConfig.apiKey, 'fixture-caller-key');
    assert.equal(callerKeyReads, 1);
    const callsBeforeDeny = principalCalls;
    await execute(outsider, 'tenant-a', shared, false);
    await execute(foreign, 'tenant-b', shared, false);
    await models.TenantAgentEntitlement.collection.updateOne(
      { _id: official[1].entitlementId },
      { $set: { status: 'DISABLED' } },
    );
    await execute(foreign, 'tenant-b', official[1], false);
    assert.equal(principalCalls, callsBeforeDeny);
    const disabledChild = await discoverOfficialChild();
    assert.equal(disabledChild.agentConfigs.size, 0);
    assert.ok(disabledChild.skippedAgentIds.has(official[1].id));
    assert.equal(childInitializations, 1);
    async function rejected(agent, reason) {
      await schema.tenantStorage.run({ tenantId: 'tenant-a', userId: String(peer) }, async () => {
        await assert.rejects(
          initialize({
            req: request(peer, 'tenant-a', agent),
            res: response(),
            endpointOption: { agent: Promise.resolve({ ...agent }) },
          }),
          (error) => error.reasonCode === reason || error.message.includes(reason),
        );
      });
    }
    await rejected({ ...shared, modelServiceId: undefined }, 'MODEL_CREDENTIAL_BINDING_INCOMPLETE');
    await rejected(
      { ...shared, modelCredentialOwnerUserId: peer },
      'MODEL_SERVICE_NOT_FOUND_OR_DENIED',
    );
    await rejected(
      { ...shared, modelCredentialOwnerTenantId: 'tenant-b' },
      'MODEL_SERVICE_NOT_FOUND_OR_DENIED',
    );
    await rejected(
      { ...shared, provider: 'custom_abcdefabcdefabcdefabcdef' },
      'MODEL_PROVIDER_BINDING_MISMATCH',
    );
    await models.ModelService.collection.updateOne(
      { _id: serviceId },
      { $set: { enabled: false } },
    );
    await rejected(shared, 'MODEL_SERVICE_RUNTIME_UNAVAILABLE');
    await models.ModelService.collection.updateOne(
      { _id: serviceId },
      { $set: { enabled: true, discoveredModels: [model], connectionStatus: 'error' } },
    );
    await rejected(shared, 'MODEL_SERVICE_RUNTIME_UNAVAILABLE');
    await models.ModelService.collection.updateOne(
      { _id: serviceId },
      { $set: { connectionStatus: 'connected' }, $unset: { encryptedApiKey: '' } },
    );
    await rejected(shared, 'MODEL_SERVICE_RUNTIME_UNAVAILABLE');
    await models.ModelService.collection.updateOne(
      { _id: serviceId },
      { $set: { enabled: true, encryptedApiKey, discoveredModels: [], manualModels: [] } },
    );
    await rejected(shared, 'MODEL_SERVICE_RUNTIME_UNAVAILABLE');
    const personal = { id: Constants.EPHEMERAL_AGENT_ID, provider, model };
    callerModels = { [provider]: [model] };
    const normal = await execute(peer, 'tenant-a', personal);
    assert.equal(normal.credentialSource, 'LEGACY_REQUEST');
    assert.equal(normal.modelService, null);
    callerModels = {};
    await assert.rejects(
      initialize({
        req: request(peer, 'tenant-a', personal),
        res: response(),
        endpointOption: { agent: Promise.resolve(personal) },
      }),
      /endpoint_models_not_loaded/,
    );
    assert.ok(!JSON.stringify(emitted).includes('fixture-owner-key'));
    assert.ok(!JSON.stringify(emitted).includes('fixture-platform-key'));
    console.log(
      'VERIFIED: real primary initialization boundary, Mongo binding ownership, shared owner/peer, official cross-tenant platform credentials, ACL and entitlement denials, incomplete/mismatched/disabled/removed-model bindings, normal chat personal validation, no emitted credentials',
    );
  } finally {
    await mongoose.disconnect();
    await mongo.stop();
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
    console.log('VERIFIED: temporary Mongo process stopped and test port released');
  }
}
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
