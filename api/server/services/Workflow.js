const {
  createWorkflowIntegration,
  createWorkflowBilling,
  createWorkflowMCPContext,
  createWorkflowKnowledge,
  createOntologyEnhancer,
  createWorkflowDebugPersistence,
  createWorkflowBuiltinAdapter,
  createAgentBuiltinIntegration,
  agentAuthoringIdentity,
  WorkflowError,
  resolveUserModelCredentialBinding,
  createKnowledgeBaseRagClient,
  checkAccess,
  readAssistantReview,
  resolveAssistantModelExecutionPrincipal,
  getUserMCPAuthMap,
} = require('@lorehelm/api');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const {
  PermissionTypes,
  Permissions,
  ResourceType,
  CacheKeys,
  FileSources,
  isEphemeralAgentId,
  WORKFLOW_MAINTENANCE,
} = require('@lorehelm/data-provider');
const { requireJwtAuth, configMiddleware } = require('~/server/middleware');
const { hasCapability, hasPlatformCapability } = require('~/server/middleware/roles/capabilities');
const { checkPermission } = require('~/server/services/PermissionService');
const { createNativeMCPPermissionContext } = require('~/server/services/MCP');
const { getMCPManager, getMCPServersRegistry, getFlowStateManager } = require('~/config');
const { getLogStores } = require('~/cache');
const db = require('~/models');
const { logViolation } = require('~/cache');
const { getGraphApiToken } = require('~/server/services/GraphTokenService');
const { exchangeOboToken } = require('~/server/services/OboTokenService');
const { createOboTrustChecker } = require('~/server/services/OboPolicyService');
const {
  pluginExecutionDependencies,
  canExecutePersonalSkill,
} = require('~/server/services/Endpoints/agents/pluginDeps');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const billing = createWorkflowBilling({
  balance: {
    findBalanceByUser: db.findBalanceByUser,
    getMultiplier: db.getMultiplier,
    createAutoRefillTransaction: db.createAutoRefillTransaction,
    upsertBalanceFields: db.upsertBalanceFields,
    logViolation,
  },
  usage: {
    spendTokens: db.spendTokens,
    spendStructuredTokens: db.spendStructuredTokens,
    pricing: { getMultiplier: db.getMultiplier, getCacheMultiplier: db.getCacheMultiplier },
    bulkWriteOps: { insertMany: db.bulkInsertTransactions, updateBalance: db.updateBalance },
  },
});
const mcp = createWorkflowMCPContext({
  getUserById: db.getUserById,
  getServerConfig: (...args) => getMCPServersRegistry().getServerConfig(...args),
  getUserMCPAuthMap,
  findPluginAuthsByKeys: db.findPluginAuthsByKeys,
  tokenMethods: {
    findToken: db.findToken,
    createToken: db.createToken,
    updateToken: db.updateToken,
    deleteTokens: db.deleteTokens,
  },
  graphTokenResolver: getGraphApiToken,
  oboTokenResolver: exchangeOboToken,
  createOboTrustChecker,
});

const builtinAdapter = createWorkflowBuiltinAdapter({
  allowed: canExecutePersonalSkill,
  storage: (req) => pluginExecutionDependencies(req).storage,
  open: (req, file) =>
    getStrategyFunctions(FileSources.local).getDownloadStream(req, file.filepath),
});

const integration = createWorkflowIntegration({
  maintenance: WORKFLOW_MAINTENANCE,
  attachmentStorage: {
    open: (req, file) =>
      getStrategyFunctions(file.source || FileSources.local).getDownloadStream(req, file.filepath),
  },
  auth: requireJwtAuth,
  ...billing,
  ...mcp,
  ...createWorkflowKnowledge({
    ...db,
    rag: createKnowledgeBaseRagClient(),
    processing: require('~/server/services/KnowledgeProcessing'),
  }),
  persistDebug: createWorkflowDebugPersistence(db),
  pluginTools: builtinAdapter,
  resolveModelBinding: (req, model) =>
    resolveUserModelCredentialBinding({
      repository: db,
      scope: { tenantId: req.user.tenantId, userId: req.user.id },
      provider: model.provider,
      model: model.model,
    }),
  config: configMiddleware,
  canManage: async (req) =>
    (await hasCapability(req.user, SystemCapabilities.MANAGE_BUSINESS_SKILLS)) ||
    (await hasPlatformCapability(req.user, SystemCapabilities.MANAGE_BUSINESS_SKILL_CATALOG)),
  canAuthor: (req) =>
    checkAccess({
      req,
      user: req.user,
      permissionType: PermissionTypes.AGENTS,
      permissions: [Permissions.USE],
      getRoleByName: db.getRoleByName,
    }),
  canAuthorDomain: (req, scope) =>
    scope === 'PLATFORM'
      ? hasPlatformCapability(req.user, SystemCapabilities.MANAGE_BUSINESS_SKILL_CATALOG)
      : hasCapability(req.user, SystemCapabilities.MANAGE_BUSINESS_SKILLS),
  freshModel: (req, agent) =>
    resolveAssistantModelExecutionPrincipal({
      repository: { getModelServiceRuntimeConfigById: db.getModelServiceRuntimeConfigById },
      agent,
      appConfig: req.config,
      persistedAssistant: true,
    }),
  canRunCode: (req) =>
    checkAccess({
      req,
      user: req.user,
      permissionType: PermissionTypes.RUN_CODE,
      permissions: [Permissions.USE],
      getRoleByName: db.getRoleByName,
    }),
  loadAssistant: (id, tenantId) => db.getAgent({ id, tenantId }),
  canAccessAssistant: async (req, agent, permission) => {
    if (permission === 1 && !(await db.isAgentRuntimeEnabled(agent, req.user.tenantId)))
      return false;
    if (permission === 1 && (await readAssistantReview(agent)).blocked) return false;
    return checkPermission({
      userId: req.user.id,
      role: req.user.role,
      resourceType: ResourceType.AGENT,
      resourceId: agent._id,
      requiredPermission: permission,
    });
  },
  permissions: createNativeMCPPermissionContext,
  registry: getMCPServersRegistry,
  manager: getMCPManager,
  flow: () => getFlowStateManager(getLogStores(CacheKeys.FLOWS)),
  db,
});

module.exports = {
  ...integration,
  ontology: createOntologyEnhancer({
    db,
    preflightModel: billing.preflightModel,
    recordUsage: (req, usage, identity, config) =>
      billing.recordUsage(req, usage, identity, config, 'ontology'),
    freshModel: (req, agent) =>
      resolveAssistantModelExecutionPrincipal({
        repository: { getModelServiceRuntimeConfigById: db.getModelServiceRuntimeConfigById },
        agent,
        appConfig: req.config,
        persistedAssistant: !isEphemeralAgentId(agent.id),
      }),
  }),
  builtins: createAgentBuiltinIntegration({
    adapter: builtinAdapter,
    authorizeAgent: async (req, id) => {
      const identity = agentAuthoringIdentity(req);
      const agent = await db.getAgent({ id, tenantId: identity.tenantId });
      if (
        !agent ||
        !(await db.isAgentRuntimeEnabled(agent, identity.tenantId)) ||
        (await readAssistantReview(agent)).blocked ||
        !(await checkPermission({
          userId: identity.userId,
          role: req.user.role,
          resourceType: ResourceType.AGENT,
          resourceId: agent._id,
          requiredPermission: 1,
        }))
      )
        throw new WorkflowError('AGENT_BUILTIN_FORBIDDEN', 403);
      return agent;
    },
  }),
};
