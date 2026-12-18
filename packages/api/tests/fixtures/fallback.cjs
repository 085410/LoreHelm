const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.USE_REDIS = 'false';

const schemas = require('@lorehelm/data-schemas');
const api = require('@lorehelm/api');
const provider = require('@lorehelm/data-provider');

function sourceFunctions() {
  const filename = path.resolve(
    __dirname,
    '../../../../api/server/services/Endpoints/agents/initialize.js',
  );
  const source = ts.createSourceFile(
    filename,
    fs.readFileSync(filename, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let resolver;
  let execution;
  let binding;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'resolveBusinessSkillMCPPlan')
      resolver = node.getText(source);
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === 'loadTools' &&
      ts.isArrowFunction(node.initializer) &&
      node.initializer.getText(source).includes('initialMCPTools')
    )
      execution = node.initializer.getText(source);
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === 'revalidateBinding' &&
      ts.isArrowFunction(node.initializer) &&
      node.initializer.getText(source).includes('getAssistantModelExecutionHandoffFailure')
    )
      binding = node.initializer.getText(source);
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert(resolver, 'The actual resolver must remain covered');
  assert(execution, 'The actual execution revalidation callback must remain covered');
  assert(binding, 'The actual assistant binding revalidation callback must remain covered');
  return { resolver, execution, binding };
}

async function main() {
  assert.equal(
    typeof api.prepareAssistantFallbackRuntime,
    'function',
    'Build the API package before running this integration fixture',
  );
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const port = mongo.instanceInfo.port;
  const models = schemas.createModels(mongoose);
  const names = [
    'owner',
    'runner',
    'peer',
    'foreign',
    'server',
    'foreignServer',
    'scheme',
    'revision',
    'draft',
    'otherScheme',
    'otherRevision',
    'officialScheme',
    'officialRevision',
    'officialCatalog',
    'officialServer',
    'officialForeignServer',
    'officialEntitlement',
    'officialForeignEntitlement',
  ];
  const ids = Object.fromEntries(names.map((name) => [name, new mongoose.Types.ObjectId()]));
  const tenantId = 'assistant-fallback-fixture';
  const otherTenant = 'assistant-fallback-foreign';
  const serverName = 'fixture-air';
  const actor = (name) => ({
    id: String(ids[name]),
    tenantId: name === 'foreign' ? otherTenant : tenantId,
    role: name === 'owner' ? 'ADMIN' : 'USER',
  });
  const inTenant = (name, work) =>
    schemas.tenantStorage.run({ tenantId: actor(name).tenantId, userId: actor(name).id }, () =>
      work(actor(name)),
    );
  const schema = { type: 'object', properties: { query: { type: 'string' } } };
  const tools = [
    'read_rules',
    'read_events',
    'ungranted',
    'drifted',
    'disabled',
    'sibling_unbound',
    'late_mapping',
  ];
  const declaration = (toolName) => ({
    name: toolName,
    description: `Fixture ${toolName}`,
    inputSchema: schema,
  });
  const config = {
    dbId: String(ids.server),
    type: 'sse',
    title: 'Fixture air',
    url: 'https://fixture.invalid/sse',
    sourceType: 'TENANT_MANAGED',
    toolContracts: tools.map(declaration),
  };
  const configs = { [serverName]: config };
  const key = (toolName) => provider.createMCPToolKey(toolName, serverName);
  const agent = {
    id: 'fixture-assistant',
    tenantId,
    sourceType: 'TENANT_MANAGED',
    toolExecutionMode: 'SKILL_DERIVED',
    provider: 'fixture',
    model: 'fixture',
    skillBindings: [{ skillId: String(ids.scheme), revisionId: String(ids.draft) }],
    tools: [key('sibling_unbound')],
  };
  let bindingActive = true;
  const registryGet = api.MCPServersRegistry.getInstance;
  api.MCPServersRegistry.getInstance = () => ({ getServerConfig: async (name) => configs[name] });
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../api') });
    const db = require('~/models');
    const {
      createMCPRuntimeAuthorizationContext,
    } = require('~/server/services/MCPRuntimeAuthorization');
    const native = (req) =>
      createMCPRuntimeAuthorizationContext(req, { canUseServers: async () => true });
    await models.User.collection.insertMany(
      ['owner', 'runner', 'peer', 'foreign'].map((name) => ({
        _id: ids[name],
        ...actor(name),
        email: `${name}@fixture.invalid`,
      })),
    );
    await models.MCPServer.collection.insertMany([
      {
        _id: ids.server,
        tenantId,
        serverName,
        author: ids.owner,
        sourceType: 'TENANT_MANAGED',
        status: 'ACTIVE',
        config,
      },
      {
        _id: ids.foreignServer,
        tenantId: otherTenant,
        serverName,
        author: ids.foreign,
        sourceType: 'TENANT_MANAGED',
        status: 'ACTIVE',
        config: { ...config, dbId: String(ids.foreignServer) },
      },
    ]);
    const toolResource = (name) =>
      new mongoose.Types.ObjectId(api.createMCPToolResourceId(ids.server, name));
    const grant = (name, toolName) => ({
      tenantId,
      principalType: 'user',
      principalId: ids[name],
      resourceType: 'mcpTool',
      resourceId: toolResource(toolName),
      mcpServerId: ids.server,
      permBits: 1,
    });
    await models.AclEntry.collection.insertMany([
      {
        tenantId,
        principalType: 'user',
        principalId: ids.owner,
        resourceType: 'mcpServer',
        resourceId: ids.server,
        permBits: 15,
      },
      ...['runner', 'peer'].map((name) => ({
        tenantId,
        principalType: 'user',
        principalId: ids[name],
        resourceType: 'mcpServer',
        resourceId: ids.server,
        permBits: 1,
      })),
      ...tools.filter((name) => name !== 'ungranted').map((name) => grant('runner', name)),
    ]);
    const capability = (capabilityKey) => ({
      key: capabilityKey,
      name: capabilityKey,
      description: 'Local fixture only',
      tenantId,
      ownershipScope: 'TENANT',
      kind: 'TOOL_BUNDLE',
      status: 'ACTIVE',
      createdBy: ids.owner,
      updatedBy: ids.owner,
    });
    await models.CapabilityCatalog.collection.insertMany(
      ['rules', 'events', 'other'].map(capability),
    );
    const mapping = (toolName, capabilityKey) => {
      const contract = {
        providerName: config.title,
        toolName,
        description: declaration(toolName).description,
        inputSchema:
          toolName === 'drifted'
            ? { type: 'object', properties: { query: { type: 'number' } } }
            : schema,
      };
      const reference = { providerKind: 'MCP_SERVER', providerId: String(ids.server) };
      return {
        _id: new mongoose.Types.ObjectId(),
        tenantId,
        ownershipScope: 'TENANT',
        capabilityKey,
        ...reference,
        providerId: ids.server,
        toolName,
        status: toolName === 'disabled' ? 'DISABLED' : 'ACTIVE',
        contractSnapshot: { ...contract, capturedAt: new Date() },
        contractFingerprint: api.fingerprintMCPToolContract(contract, reference),
        createdBy: ids.owner,
        updatedBy: ids.owner,
      };
    };
    const mappings = tools.map((name) =>
      mapping(
        name,
        name === 'read_events' ? 'events' : name === 'sibling_unbound' ? 'other' : 'rules',
      ),
    );
    await models.CapabilityToolMapping.collection.insertMany(mappings);
    const members = mappings
      .filter((row) => !['sibling_unbound', 'late_mapping'].includes(row.toolName))
      .map((row) => ({ mappingId: String(row._id), contractFingerprint: row.contractFingerprint }));
    await models.BusinessSkill.collection.insertMany([
      {
        _id: ids.scheme,
        tenantId,
        ownershipScope: 'TENANT',
        key: 'rules-scheme',
        name: 'Published rules',
        status: 'ACTIVE',
        publishedRevisionId: ids.revision,
        draftRevisionId: ids.draft,
        createdBy: ids.owner,
        updatedBy: ids.owner,
      },
      {
        _id: ids.otherScheme,
        tenantId: otherTenant,
        ownershipScope: 'TENANT',
        key: 'foreign-scheme',
        name: 'Foreign rules',
        status: 'ACTIVE',
        publishedRevisionId: ids.otherRevision,
        createdBy: ids.foreign,
        updatedBy: ids.foreign,
      },
    ]);
    await models.BusinessSkillRevision.collection.insertMany([
      {
        _id: ids.revision,
        skillId: ids.scheme,
        revision: 1,
        state: 'PUBLISHED',
        routingDescriptor: 'Business event analysis',
        instructions: 'UNSELECTED_SCHEME_TEXT_MUST_NOT_BE_INJECTED',
        requiredCapabilities: [{ key: 'rules' }],
        resources: [
          {
            resourceKey: 'scenario',
            name: 'Scenario',
            status: 'ACTIVE',
            content: 'UNSELECTED_SCENARIO_TEXT',
            conditions: [{ dimensionKey: 'region', values: ['anywhere'] }],
            requiredCapabilities: [{ key: 'events' }],
          },
        ],
        toolMembers: members,
      },
      {
        _id: ids.draft,
        skillId: ids.scheme,
        revision: 2,
        state: 'DRAFT',
        routingDescriptor: 'Unpublished',
        instructions: 'DRAFT_MUST_NOT_APPLY',
        requiredCapabilities: [{ key: 'other' }],
        resources: [],
        toolMembers: [mappings.find((row) => row.toolName === 'sibling_unbound')].map((row) => ({
          mappingId: String(row._id),
          contractFingerprint: row.contractFingerprint,
        })),
      },
      {
        _id: ids.otherRevision,
        skillId: ids.otherScheme,
        revision: 1,
        state: 'PUBLISHED',
        routingDescriptor: 'Foreign',
        instructions: 'FOREIGN_MUST_NOT_APPLY',
        requiredCapabilities: [{ key: 'rules' }],
        resources: [],
        toolMembers: members,
      },
    ]);
    const reqFor = (name) => ({
      user: actor(name),
      body: {
        text: '介绍规则及当前事件',
        messageId: `user-${name}`,
        conversationId: `conversation-${name}`,
      },
    });
    const prepare = (name, changes = {}) =>
      inTenant(name, () =>
        api.prepareAssistantFallbackRuntime({
          agent: { ...agent, ...changes },
          decision: { status: 'NONE', candidateCount: 1, warnings: [] },
          requestId: `request-${name}`,
          revalidateBinding: async (skillId) =>
            bindingActive && agent.skillBindings.some((binding) => binding.skillId === skillId),
        }),
      );
    const { resolver, execution, binding } = sourceFunctions();
    const resolverScope = {
      require,
      ...api,
      ...provider,
      mongoose,
      logger: schemas.logger,
      hasLegacyCapabilityScope: schemas.hasLegacyCapabilityScope,
      createNativeMCPPermissionContext: native,
      resolveAllMcpConfigs: async () => configs,
      Map,
      Set,
      Object,
      JSON,
    };
    const resolve = vm.runInNewContext(`(${resolver})`, resolverScope, {
      filename: 'actual-assistant-capability-resolver',
    });
    resolverScope.resolveBusinessSkillMCPPlan = resolve;
    const resolveFor = (name, runtime, changes = {}) =>
      inTenant(name, () =>
        resolve({ req: reqFor(name), agent: { ...agent, ...changes }, runtime }),
      );
    const runtime = await prepare('runner');
    assert(runtime, 'A valid NONE route derives the assistant-bound pool');
    assert.equal(runtime.mode, 'ASSISTANT_FALLBACK');
    assert.equal(runtime.fragment, '', 'Unselected instructions are not active');
    assert(!JSON.stringify(runtime).includes('UNSELECTED_SCHEME_TEXT_MUST_NOT_BE_INJECTED'));
    assert.deepEqual(runtime.requiredCapabilities.map((row) => row.key).sort(), [
      'events',
      'rules',
    ]);
    const initial = await resolveFor('runner', runtime);
    assert.deepEqual(
      [...initial.effectiveToolKeys].sort(),
      [key('read_rules'), key('read_events')].sort(),
      'Only fixed, authorized current-contract tools enter the pool',
    );
    assert.equal(initial.diagnostics.toolRejections[key('drifted')].reason, 'FINGERPRINT_MISMATCH');
    assert(
      !initial.effectiveToolKeys.includes(key('sibling_unbound')),
      'A raw assistant tools list never expands the published capability pool',
    );
    assert(
      !initial.effectiveToolKeys.includes(key('late_mapping')),
      'Mapping added after publication remains outside the fixed tool ceiling',
    );
    const ownerPlan = await resolveFor('owner', await prepare('owner'));
    assert.deepEqual(
      [...ownerPlan.effectiveToolKeys].sort(),
      [key('read_rules'), key('read_events'), key('ungranted')].sort(),
      'Current creator ownership applies only inside the published, active, contract-verified capability pool',
    );
    const peerPlan = await resolveFor('peer', await prepare('peer'));
    assert.equal(
      peerPlan.effectiveToolKeys.length,
      0,
      'Another account cannot borrow runner grants',
    );
    const foreignRuntime = await prepare('foreign');
    assert.equal(
      (await resolveFor('foreign', foreignRuntime)).effectiveToolKeys.length,
      0,
      'Same source name in another tenant does not resolve the original source',
    );
    const foreignBinding = await prepare('runner', {
      skillBindings: [{ skillId: String(ids.otherScheme) }],
    });
    assert(
      !foreignBinding ||
        (await resolveFor('runner', foreignBinding)).effectiveToolKeys.length === 0,
      'A foreign scheme cannot contribute capabilities',
    );
    await inTenant('runner', () =>
      db.setUserMCPPreference({
        tenantId,
        userId: ids.runner,
        serverId: ids.server,
        serverEnabled: true,
        disabledTools: ['read_rules'],
      }),
    );
    assert.deepEqual(
      [...(await resolveFor('runner', runtime)).effectiveToolKeys],
      [key('read_events')],
      'A tool-level personal off switch removes only that candidate',
    );
    await inTenant('runner', () =>
      db.setUserMCPPreference({
        tenantId,
        userId: ids.runner,
        serverId: ids.server,
        serverEnabled: false,
        disabledTools: [],
      }),
    );
    assert.equal(
      (await resolveFor('runner', runtime)).effectiveToolKeys.length,
      0,
      'A server-level personal off switch removes all candidates',
    );
    await inTenant('runner', () =>
      db.setUserMCPPreference({
        tenantId,
        userId: ids.runner,
        serverId: ids.server,
        serverEnabled: true,
        disabledTools: [],
      }),
    );
    const captured = [];
    const executionRuntime = { ...runtime, capabilityPlan: initial };
    const executeScope = {
      ...resolverScope,
      req: reqFor('runner'),
      res: {},
      signal: new AbortController().signal,
      streamId: null,
      agentToolContexts: new Map([
        [
          agent.id,
          {
            agent: { ...agent, businessSkillRuntime: executionRuntime },
            toolRegistry: new Map(tools.map((name) => [key(name), { name: key(name) }])),
          },
        ],
      ]),
      loadToolsForExecution: async (input) => {
        captured.push({ names: input.toolNames, registry: [...input.toolRegistry.keys()] });
        return { loadedTools: input.toolNames.map((name) => ({ name })), configurable: {} };
      },
      enrichLoadedToolsWithAgentContext: ({ result }) => result,
    };
    const execute = vm.runInNewContext(`(${execution})`, executeScope, {
      filename: 'actual-assistant-execution-revalidation',
    });
    await models.AclEntry.collection.insertOne(grant('runner', 'ungranted'));
    const newPlan = await resolveFor('runner', runtime);
    assert(
      newPlan.effectiveToolKeys.includes(key('ungranted')),
      'Current ACL recognizes a newly granted tool for a future request',
    );
    await inTenant('runner', () =>
      execute([key('read_rules'), key('ungranted'), key('sibling_unbound')], agent.id),
    );
    assert.deepEqual(
      [...captured.at(-1).names],
      [key('read_rules')],
      'Execution intersects current permission with the initial pool and never expands mid-run',
    );
    assert(!captured.at(-1).registry.includes(key('ungranted')));
    await models.AclEntry.collection.deleteOne({
      tenantId,
      principalType: 'user',
      principalId: ids.runner,
      resourceType: 'mcpTool',
      resourceId: toolResource('read_rules'),
    });
    await inTenant('runner', () => execute([key('read_rules'), key('read_events')], agent.id));
    assert.deepEqual(
      [...captured.at(-1).names],
      [key('read_events')],
      'Withdrawal between discovery and execution removes the tool',
    );
    await inTenant('runner', async (requester) =>
      assert.equal(
        await native({ user: requester }).canCallTool(requester, serverName, config, 'read_rules'),
        false,
      ),
    );
    bindingActive = false;
    await inTenant('runner', () => execute([key('read_events')], agent.id));
    assert.equal(
      captured.at(-1).names.length,
      0,
      'Assistant binding withdrawal fails closed during execution',
    );
    bindingActive = true;
    let currentAgent = { ...agent, _id: ids.scheme };
    const validateBinding = vm.runInNewContext(
      `(${binding})`,
      {
        ...api,
        ...provider,
        signal: new AbortController().signal,
        req: reqFor('runner'),
        primaryAgent: agent,
        primaryExecutionIdentity: api.captureAssistantModelExecutionIdentity(agent),
        db: {
          getAgent: async ({ id, tenantId: requestedTenant }) =>
            id === agent.id && requestedTenant === tenantId ? currentAgent : null,
          isAgentRuntimeEnabled: async () => true,
        },
        checkPermission: async () => true,
        resolveAgentModelService: async () => null,
        logModelExecution: () => {},
      },
      { filename: 'actual-assistant-binding-revalidation' },
    );
    assert.equal(await validateBinding(String(ids.scheme)), true);
    const bindingRuntime = await inTenant('runner', () =>
      api.prepareAssistantFallbackRuntime({
        agent,
        decision: { status: 'NONE', candidateCount: 1, warnings: [] },
        revalidateBinding: validateBinding,
      }),
    );
    assert(bindingRuntime);
    currentAgent = { ...currentAgent, toolExecutionMode: 'DIRECT_MCP' };
    assert.equal(
      await validateBinding(String(ids.scheme)),
      false,
      'Changing execution mode invalidates the original binding even if its scheme stays bound',
    );
    assert.equal(await bindingRuntime.revalidate(), false);
    executionRuntime.revalidate = bindingRuntime.revalidate;
    await inTenant('runner', () => execute([key('read_events')], agent.id));
    assert.equal(
      captured.at(-1).names.length,
      0,
      'The actual execution callback rejects stale fallback after an assistant mode change',
    );
    currentAgent = { ...currentAgent, toolExecutionMode: 'SKILL_DERIVED' };
    assert.equal(await validateBinding(String(ids.scheme)), true);
    await models.MCPServer.collection.updateOne(
      { _id: ids.server, tenantId },
      { $set: { status: 'DISABLED' } },
    );
    assert.equal(
      (await resolveFor('runner', runtime)).effectiveToolKeys.length,
      0,
      'Source lifecycle is rechecked',
    );
    assert.equal(
      await models.AclEntry.collection.countDocuments({
        tenantId,
        principalId: ids.owner,
        resourceType: 'mcpTool',
      }),
      0,
      'Fallback does not create grants',
    );
    const officialName = 'fixture-official-air';
    const foreignOfficialName = 'fixture-official-air-foreign';
    const officialTool = 'read_official_rules';
    const officialDeclaration = declaration(officialTool);
    const officialReference = {
      providerKind: 'PLATFORM_CATALOG',
      providerId: String(ids.officialCatalog),
    };
    const officialContract = {
      providerName: 'Official air',
      toolName: officialTool,
      description: officialDeclaration.description,
      inputSchema: schema,
    };
    const officialMapping = {
      _id: new mongoose.Types.ObjectId(),
      capabilityKey: 'official-rules',
      ownershipScope: 'PLATFORM',
      ...officialReference,
      providerId: ids.officialCatalog,
      toolName: officialTool,
      status: 'ACTIVE',
      contractSnapshot: { ...officialContract, capturedAt: new Date() },
      contractFingerprint: api.fingerprintMCPToolContract(officialContract, officialReference),
      createdBy: ids.owner,
      updatedBy: ids.owner,
    };
    await models.CapabilityCatalog.collection.insertOne({
      key: 'official-rules',
      name: 'Official rules',
      description: 'Official fixture only',
      ownershipScope: 'PLATFORM',
      kind: 'TOOL_BUNDLE',
      status: 'ACTIVE',
      createdBy: ids.owner,
      updatedBy: ids.owner,
    });
    await models.CapabilityToolMapping.collection.insertOne(officialMapping);
    await models.BusinessSkill.collection.insertOne({
      _id: ids.officialScheme,
      ownershipScope: 'PLATFORM',
      key: 'official-scheme',
      name: 'Official scheme',
      status: 'ACTIVE',
      publishedRevisionId: ids.officialRevision,
      createdBy: ids.owner,
      updatedBy: ids.owner,
    });
    await models.BusinessSkillRevision.collection.insertOne({
      _id: ids.officialRevision,
      skillId: ids.officialScheme,
      revision: 1,
      state: 'PUBLISHED',
      instructions: 'OFFICIAL_UNSELECTED_INSTRUCTIONS_MUST_NOT_APPLY',
      routingDescriptor: 'Official event analysis',
      requiredCapabilities: [{ key: 'official-rules' }],
      resources: [],
      toolMembers: [
        {
          mappingId: String(officialMapping._id),
          contractFingerprint: officialMapping.contractFingerprint,
        },
      ],
    });
    await models.MCPServiceCatalog.collection.insertOne({
      _id: ids.officialCatalog,
      key: 'official-source',
      name: 'Official air',
      status: 'ACTIVE',
      connectionTemplate: {},
      toolInventory: {
        refreshedAt: new Date(),
        connectionFingerprint: 'fixture',
        tools: [officialDeclaration, declaration('official_unbound_sibling')],
      },
      createdBy: ids.owner,
      updatedBy: ids.owner,
    });
    const officialConfig = {
      ...config,
      dbId: String(ids.officialServer),
      title: 'Official air',
      sourceType: 'PLATFORM_MANAGED',
      toolContracts: [],
    };
    const officialForeignConfig = {
      ...officialConfig,
      dbId: String(ids.officialForeignServer),
    };
    configs[officialName] = officialConfig;
    configs[foreignOfficialName] = officialForeignConfig;
    await models.MCPServer.collection.insertMany([
      {
        _id: ids.officialServer,
        tenantId,
        serverName: officialName,
        sourceType: 'PLATFORM_MANAGED',
        status: 'ACTIVE',
        catalogId: ids.officialCatalog,
        entitlementId: ids.officialEntitlement,
        config: officialConfig,
      },
      {
        _id: ids.officialForeignServer,
        tenantId: otherTenant,
        serverName: foreignOfficialName,
        sourceType: 'PLATFORM_MANAGED',
        status: 'ACTIVE',
        catalogId: ids.officialCatalog,
        entitlementId: ids.officialForeignEntitlement,
        config: officialForeignConfig,
      },
    ]);
    await models.TenantMCPEntitlement.collection.insertMany([
      {
        _id: ids.officialEntitlement,
        tenantId,
        catalogId: ids.officialCatalog,
        provisionedServerId: ids.officialServer,
        status: 'ACTIVE',
      },
      {
        _id: ids.officialForeignEntitlement,
        tenantId: otherTenant,
        catalogId: ids.officialCatalog,
        provisionedServerId: ids.officialForeignServer,
        status: 'ACTIVE',
      },
    ]);
    await models.AclEntry.collection.insertMany([
      {
        tenantId,
        principalType: 'user',
        principalId: ids.runner,
        resourceType: 'mcpServer',
        resourceId: ids.officialServer,
        permBits: 1,
      },
      {
        tenantId,
        principalType: 'user',
        principalId: ids.runner,
        resourceType: 'mcpTool',
        resourceId: new mongoose.Types.ObjectId(
          api.createMCPToolResourceId(ids.officialServer, officialTool),
        ),
        mcpServerId: ids.officialServer,
        permBits: 1,
      },
    ]);
    const officialAgent = {
      ...agent,
      id: 'fixture-official-assistant',
      sourceType: 'PLATFORM_MANAGED',
      skillBindings: [{ skillId: String(ids.officialScheme) }],
      tools: [],
    };
    const officialRuntime = await inTenant('runner', () =>
      api.prepareAssistantFallbackRuntime({
        agent: officialAgent,
        decision: { status: 'NONE', candidateCount: 1, warnings: [] },
        revalidateBinding: async (skillId) => skillId === String(ids.officialScheme),
      }),
    );
    assert(officialRuntime);
    assert.equal(officialRuntime.fragment, '');
    assert(!JSON.stringify(officialRuntime).includes('OFFICIAL_UNSELECTED_INSTRUCTIONS'));
    const officialPlan = await resolveFor('runner', officialRuntime, officialAgent);
    assert.deepEqual(
      [...officialPlan.effectiveToolKeys],
      [provider.createMCPToolKey(officialTool, officialName)],
      'Official candidates use the actual instance in the execution tenant and current catalog declaration',
    );
    assert(
      officialPlan.diagnostics.toolAccessDecisions.every(
        (decision) => decision.serverId === String(ids.officialServer),
      ),
      'A shared platform catalog does not add the foreign tenant materialized instance',
    );
    assert.equal(
      (await resolveFor('owner', officialRuntime, officialAgent)).effectiveToolKeys.length,
      0,
      'Official configuration ownership does not replace execution-user tool ACL',
    );
    assert.equal(
      (await resolveFor('foreign', officialRuntime, officialAgent)).effectiveToolKeys.length,
      0,
      'Foreign execution account cannot borrow the original tenant instance or grants',
    );
    await models.TenantMCPEntitlement.collection.updateOne(
      { _id: ids.officialEntitlement, tenantId },
      { $set: { status: 'DISABLED' } },
    );
    assert.equal(
      (await resolveFor('runner', officialRuntime, officialAgent)).effectiveToolKeys.length,
      0,
      'Official source entitlement withdrawal also removes fallback tools',
    );
    console.log(
      'VERIFIED: assistant fallback real resolver and Mongo ACL cover fixed published members, scenario-capability union without instruction activation, ignored draft/raw tools, manager denial, per-user preferences, tenant isolation, contract drift, late mappings, source lifecycle, official catalog/instance/entitlement boundaries and execution-time narrowing; no model or business MCP call',
    );
  } finally {
    api.MCPServersRegistry.getInstance = registryGet;
    await mongoose.disconnect();
    await mongo.stop();
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
    console.log('VERIFIED: temporary Mongo stopped and port released');
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
