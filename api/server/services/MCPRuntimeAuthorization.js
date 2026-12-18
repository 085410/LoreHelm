const mongoose = require('mongoose');
const { getTenantId, logger } = require('@lorehelm/data-schemas');
const { Constants } = require('@lorehelm/data-provider');
const {
  assertIntegrationExecution,
  createMCPAuthorizationService,
  UserMCPPreferenceService,
} = require('@lorehelm/api');
const db = require('~/models');

/**
 * Extracts an exact MCP tool name without treating the server name as an
 * arbitrary delimiter-separated field. The canonical cache key is always
 * `<toolName><mcp_delimiter><serverName>`.
 */
function getToolNameFromKey(toolKey, serverName) {
  if (typeof toolKey !== 'string' || typeof serverName !== 'string' || !serverName) {
    return null;
  }
  const suffix = `${Constants.mcp_delimiter}${serverName}`;
  if (!toolKey.endsWith(suffix)) {
    return null;
  }
  const toolName = toolKey.slice(0, -suffix.length);
  return toolName || null;
}

/**
 * Creates the request-scoped authorization adapter used by LoreHelm's native
 * MCP UI/chat path. Full MCP metadata remains server-scoped; only returned
 * views and executable tool instances are filtered for the authenticated user.
 *
 * Dependencies are injectable so the tenant/authz invariants can be tested
 * without starting MongoDB or an MCP connection.
 */
function createMCPRuntimeAuthorizationContext(
  req,
  {
    canUseServers,
    authorizationService = createMCPAuthorizationService(mongoose),
    preferenceService = new UserMCPPreferenceService(authorizationService, db),
    findMCPServerByObjectId = db.findMCPServerByObjectId,
    isMCPServerRuntimeEnabled = db.isMCPServerRuntimeEnabled ??
      (async (server) => (server.sourceType ?? 'TENANT_MANAGED') !== 'PLATFORM_MANAGED'),
    currentTenantId = getTenantId,
  } = {},
) {
  const authenticatedUser = req?.user;

  const getRequestUser = (candidate) => {
    if (!authenticatedUser?.id || !authenticatedUser?.tenantId) {
      return null;
    }
    if (candidate?.id && String(candidate.id) !== String(authenticatedUser.id)) {
      return null;
    }
    if (currentTenantId() !== authenticatedUser.tenantId) {
      return null;
    }
    return authenticatedUser;
  };

  const hasFeatureAccess = async (candidate) => {
    const user = getRequestUser(candidate);
    if (!user || typeof canUseServers !== 'function') {
      return false;
    }
    try {
      await assertIntegrationExecution(req);
      return (await canUseServers(user)) === true;
    } catch (error) {
      logger.warn('[MCP Runtime AuthZ] MCP feature permission evaluation failed', {
        userId: user.id,
        tenantId: user.tenantId,
        error: error?.message,
      });
      return false;
    }
  };

  const resolveServer = async (candidate, serverName, serverConfig) => {
    const user = getRequestUser(candidate);
    if (
      !user ||
      typeof serverName !== 'string' ||
      !serverName ||
      !serverConfig?.dbId ||
      typeof findMCPServerByObjectId !== 'function'
    ) {
      return null;
    }

    try {
      const server = await findMCPServerByObjectId(serverConfig.dbId);
      if (
        !server ||
        String(server._id) !== String(serverConfig.dbId) ||
        server.serverName !== serverName ||
        server.tenantId !== user.tenantId
      ) {
        return null;
      }
      if (
        typeof isMCPServerRuntimeEnabled !== 'function' ||
        !(await isMCPServerRuntimeEnabled(server, user.tenantId))
      ) {
        return null;
      }
      return server;
    } catch (error) {
      logger.warn('[MCP Runtime AuthZ] MCP server resolution failed', {
        userId: user.id,
        tenantId: user.tenantId,
        serverName,
        error: error?.message,
      });
      return null;
    }
  };

  const canUseAuthorizedServer = async (candidate, serverName, serverConfig) => {
    const user = getRequestUser(candidate);
    if (!user || !(await hasFeatureAccess(user))) {
      return false;
    }
    const server = await resolveServer(user, serverName, serverConfig);
    if (!server) {
      return false;
    }
    try {
      return await authorizationService.canUseServer(user, server);
    } catch {
      return false;
    }
  };

  const canUseServer = async (candidate, serverName, serverConfig) => {
    const user = getRequestUser(candidate);
    if (!user || !(await canUseAuthorizedServer(user, serverName, serverConfig))) {
      return false;
    }
    const server = await resolveServer(user, serverName, serverConfig);
    if (!server) {
      return false;
    }
    try {
      return await preferenceService.isServerEnabled(user, server);
    } catch (error) {
      logger.warn('[MCP Runtime Enablement] MCP server preference evaluation failed', {
        userId: user.id,
        tenantId: user.tenantId,
        serverName,
        error: error?.message,
      });
      return false;
    }
  };

  const canCallAuthorizedTool = async (candidate, serverName, serverConfig, toolName) => {
    const user = getRequestUser(candidate);
    if (!user || typeof toolName !== 'string' || !toolName || !(await hasFeatureAccess(user))) {
      return false;
    }
    const server = await resolveServer(user, serverName, serverConfig);
    if (!server) {
      return false;
    }
    try {
      return await authorizationService.canCallTool(user, server, toolName);
    } catch {
      return false;
    }
  };

  const canCallTool = async (candidate, serverName, serverConfig, toolName) => {
    const user = getRequestUser(candidate);
    if (!user || !(await canCallAuthorizedTool(user, serverName, serverConfig, toolName))) {
      return false;
    }
    const server = await resolveServer(user, serverName, serverConfig);
    if (!server) {
      return false;
    }
    try {
      return await preferenceService.isToolEnabled(user, server, toolName);
    } catch (error) {
      logger.warn('[MCP Runtime Enablement] MCP tool preference evaluation failed', {
        userId: user.id,
        tenantId: user.tenantId,
        serverName,
        toolName,
        error: error?.message,
      });
      return false;
    }
  };

  const getAuthorizedTools = async (candidate, serverName, serverConfig, toolNames) => {
    const user = getRequestUser(candidate);
    if (!user || !Array.isArray(toolNames) || !(await hasFeatureAccess(user))) {
      return [];
    }
    const server = await resolveServer(user, serverName, serverConfig);
    if (!server) {
      return [];
    }
    try {
      return await authorizationService.getAllowedTools(user, server, toolNames);
    } catch {
      return [];
    }
  };

  const getAllowedTools = async (candidate, serverName, serverConfig, toolNames) => {
    const user = getRequestUser(candidate);
    if (!user) {
      return [];
    }
    const authorizedTools = await getAuthorizedTools(user, serverName, serverConfig, toolNames);
    if (authorizedTools.length === 0) {
      return [];
    }
    const server = await resolveServer(user, serverName, serverConfig);
    if (!server) {
      return [];
    }
    try {
      return await preferenceService.filterEnabledTools(user, server, authorizedTools);
    } catch (error) {
      logger.warn('[MCP Runtime Enablement] MCP tool preference filtering failed', {
        userId: user.id,
        tenantId: user.tenantId,
        serverName,
        error: error?.message,
      });
      return [];
    }
  };

  const filterAvailableTools = async (candidate, serverName, serverConfig, availableTools) => {
    if (!availableTools || typeof availableTools !== 'object') {
      return {};
    }

    const toolEntries = Object.entries(availableTools)
      .map(([toolKey, toolData]) => ({
        toolKey,
        toolData,
        toolName: getToolNameFromKey(toolKey, serverName),
      }))
      .filter(({ toolName }) => toolName != null);
    const allowedTools = new Set(
      await getAllowedTools(
        candidate,
        serverName,
        serverConfig,
        toolEntries.map(({ toolName }) => toolName),
      ),
    );

    return Object.fromEntries(
      toolEntries
        .filter(({ toolName }) => allowedTools.has(toolName))
        .map(({ toolKey, toolData }) => [toolKey, toolData]),
    );
  };

  const filterAuthorizedServerConfigs = async (candidate, serverConfigs) => {
    if (!serverConfigs || typeof serverConfigs !== 'object') {
      return {};
    }
    const decisions = await Promise.all(
      Object.entries(serverConfigs).map(async ([serverName, serverConfig]) => ({
        serverName,
        serverConfig,
        allowed: await canUseAuthorizedServer(candidate, serverName, serverConfig),
      })),
    );
    return Object.fromEntries(
      decisions
        .filter(({ allowed }) => allowed)
        .map(({ serverName, serverConfig }) => [serverName, serverConfig]),
    );
  };

  const filterServerConfigs = async (candidate, serverConfigs) => {
    if (!serverConfigs || typeof serverConfigs !== 'object') {
      return {};
    }
    const decisions = await Promise.all(
      Object.entries(serverConfigs).map(async ([serverName, serverConfig]) => ({
        serverName,
        serverConfig,
        allowed: await canUseServer(candidate, serverName, serverConfig),
      })),
    );
    return Object.fromEntries(
      decisions
        .filter(({ allowed }) => allowed)
        .map(({ serverName, serverConfig }) => [serverName, serverConfig]),
    );
  };

  return {
    getRuntimeServer: resolveServer,
    canUseServers: hasFeatureAccess,
    canUseAuthorizedServer,
    canUseServer,
    canCallAuthorizedTool,
    canCallTool,
    getAuthorizedTools,
    getAllowedTools,
    filterAvailableTools,
    filterAuthorizedServerConfigs,
    filterServerConfigs,
  };
}

module.exports = {
  createMCPRuntimeAuthorizationContext,
  getToolNameFromKey,
};
