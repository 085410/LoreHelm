const mongoose = require('mongoose');
const { logger } = require('@lorehelm/data-schemas');
const {
  accountAccessCode,
  AutomationError,
  createAutomationExecutor,
  createAutomationService,
  createNativeIntegrationExecutor,
  createMessageFilterPii,
  checkAccess,
} = require('@lorehelm/api');
const { Permissions, PermissionTypes } = require('@lorehelm/data-provider');
const { requireJwtAuth, buildEndpointOption, moderateText } = require('~/server/middleware');
const { getModelsConfig } = require('~/server/controllers/ModelController');
const { getMCPEnablementService } = require('~/server/controllers/mcp');
const { getAppConfig, getEndpointsConfig } = require('~/server/services/Config');
const { tenantAuthBootstrap } = require('~/server/services/TenantBootstrap');
const { initializeClient } = require('~/server/services/Endpoints/agents');
const AgentController = require('~/server/controllers/agents/request');
const db = require('~/models');

module.exports = (app) => {
  const checkPii = createMessageFilterPii({ getConfig: (req) => req.config?.messageFilter?.pii });
  const request = async (user) =>
    Object.assign(Object.create(app.request), {
      user,
      headers: {},
      body: {},
      baseUrl: '/api/agents/chat',
      config: await getAppConfig({ role: user.role, userId: user.id, tenantId: user.tenantId }),
    });

  const validateModel = async (req, input) => {
    const [models, endpoints] = await Promise.all([getModelsConfig(req), getEndpointsConfig(req)]);
    const allowed = req.config?.endpoints?.agents?.allowedProviders;
    if (
      !Object.hasOwn(models, input.provider) ||
      !models[input.provider].includes(input.model) ||
      (allowed?.length && !allowed.includes(input.provider))
    )
      throw new AutomationError('AUTOMATION_MODEL_UNAVAILABLE', 409);
    return endpoints[input.provider]?.type;
  };
  const files = (user, ids) =>
    ids.length ? db.getFilesForTenant(user.tenantId, { user: user.id, file_id: { $in: ids } }) : [];

  const servers = async (user, ids) => {
    if (!ids.length) return [];
    if (
      !(await checkAccess({
        user,
        permissionType: PermissionTypes.MCP_SERVERS,
        permissions: [Permissions.USE],
        getRoleByName: db.getRoleByName,
      }))
    )
      throw new AutomationError('AUTOMATION_MCP_UNAVAILABLE', 403);
    const inventory = await getMCPEnablementService().listEnablement(user, undefined, 'center');
    const available = new Map(
      inventory.servers
        .filter(
          (server) =>
            server.serverEnabled &&
            server.discoveryStatus === 'ready' &&
            server.healthStatus !== 'UNAVAILABLE' &&
            server.tools.some((tool) => tool.enabled),
        )
        .map((server) => [server.serverId, server.serverName]),
    );
    const names = ids.map((id) => available.get(id));
    if (names.some((name) => !name)) throw new AutomationError('AUTOMATION_MCP_UNAVAILABLE', 409);
    return names;
  };

  const execute = createAutomationExecutor({
    request,
    prepare: async (req, input) => {
      req.body.endpointType = await validateModel(req, input);
      const runMiddleware = (middleware, code) =>
        new Promise((resolve, reject) => {
          const deny = () => reject(new AutomationError(code, 409));
          const response = {
            status: () => response,
            setHeader: () => response,
            json: deny,
            send: deny,
            write: () => false,
            end: deny,
          };
          Promise.resolve(
            middleware(req, response, (error) => (error ? reject(error) : resolve())),
          ).catch(reject);
        });
      await runMiddleware(checkPii, 'AUTOMATION_MESSAGE_REJECTED');
      await runMiddleware(moderateText, 'AUTOMATION_MESSAGE_REJECTED');
      await runMiddleware(buildEndpointOption, 'AUTOMATION_MODEL_UNAVAILABLE');
    },
    execute: createNativeIntegrationExecutor({
      start: (req, res) => AgentController(req, res, () => {}, initializeClient, null),
      message: async (user, conversationId, messageId) =>
        (await db.getMessages({ user, conversationId, messageId }))[0] || null,
    }),
    files,
    servers,
    discard: (user, conversationId) => db.deleteConvos(user.id, { conversationId }),
  });

  return createAutomationService({
    mongoose,
    auth: requireJwtAuth,
    validate: async (user, input) => {
      const req = await request(user);
      await Promise.all([validateModel(req, input), servers(user, input.serverIds)]);
      const records = await files(user, input.fileIds);
      if (new Set(records.map((file) => file.file_id)).size !== new Set(input.fileIds).size)
        throw new AutomationError('AUTOMATION_ATTACHMENT_UNAVAILABLE', 403);
    },
    resolveOwner: async ({ tenantId, userId }) => {
      await tenantAuthBootstrap.resolveAuthenticatedTenant(tenantId);
      const user = await db.getUserById(
        userId,
        '-password -totpSecret -backupCodes -refreshToken -openidTokens -federatedTokens',
      );
      if (!user || user.tenantId !== tenantId || accountAccessCode(user))
        throw new AutomationError('AUTOMATION_ACCOUNT_UNAVAILABLE', 403);
      return { ...user, id: String(user._id) };
    },
    execute: async (input, run) => {
      const conversationId = await execute(input, run);
      const title =
        input.description
          .split('\n')
          .map((line) => line.trim())
          .find((line) => line && !line.startsWith('#')) || '自动化任务';
      await db
        .saveConvo(
          { userId: run.user.id },
          { conversationId, title: title.slice(0, 80) },
          { noUpsert: true, context: 'scheduled report title' },
        )
        .catch(() => logger.warn('[Automation] Could not update report title', { conversationId }));
      return conversationId;
    },
  });
};
