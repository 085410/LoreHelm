/**
 * MCP Tools Controller
 * Handles MCP-specific tool endpoints, decoupled from regular LoreHelm tools
 *
 * @import { MCPServerRegistry } from '@lorehelm/api'
 * @import { MCPServerDocument } from '@lorehelm/data-provider'
 */
const mongoose = require('mongoose');
const {
  logger,
  SystemCapabilities,
  requireConfigurationVersion,
} = require('@lorehelm/data-schemas');
const {
  MCPNetworkPolicyError,
  validateMCPNetworkEndpoint,
  checkAccess,
  createMCPAuthorizationService,
  UserMCPPreferenceService,
  filterChatMCPServerConfigs,
  MCPEnablementError,
  canEditMCPConnection,
  canDeleteMCPServer,
  effectiveMCPServerScope,
  tenantAdministratorScope,
  MCPErrorCodes,
  redactServerSecrets,
  redactAllServerSecrets,
  isMCPDomainNotAllowedError,
  isMCPInspectionFailedError,
  MCPServiceNameConflictCodes,
  MCPServiceNameConflictError,
  assertTenantMCPServiceNameAvailable,
  isMCPNameKeyDuplicateError,
  resolveMCPDisplayNames,
} = require('@lorehelm/api');
const {
  Constants,
  Permissions,
  PermissionTypes,
  MCP_USER_INPUT_FIELDS,
  MCPServerUserInputSchema,
  MCPServiceIdentifierSchema,
  normalizeMCPServiceComparisonName,
} = require('@lorehelm/data-provider');
const {
  createNativeMCPPermissionContext,
  resolveConfigServers,
  resolveMcpConfigNames,
  resolveAllMcpConfigs,
} = require('~/server/services/MCP');
const { cacheMCPServerTools, getMCPServerTools } = require('~/server/services/Config');
const {
  discoverMCPToolsForPermissionManagement,
} = require('~/server/services/MCPPermissionDiscovery');
const { hasCapability, hasPlatformCapability } = require('~/server/middleware/roles/capabilities');
const {
  emitMCPStateChanged,
  MCPStateAudiences,
  MCPStateScopes,
} = require('~/server/services/MCPStateEvents');
const { getMCPManager, getMCPServersRegistry } = require('~/config');
const db = require('~/models');

async function getMCPManagementHints(user, { strict = false } = {}) {
  if (!user?.id) {
    return { organization: false, catalog: false, networkPolicy: false };
  }
  const hint = async (check) => {
    try {
      return Boolean(await check());
    } catch (error) {
      if (strict) throw error;
      return false;
    }
  };
  const [accessAdmin, manageServers, catalog, networkPolicy, tenantAdministrator] =
    await Promise.all([
      hint(() => hasCapability(user, SystemCapabilities.ACCESS_ADMIN)),
      hint(() => hasCapability(user, SystemCapabilities.MANAGE_MCP_SERVERS)),
      hint(() => hasPlatformCapability(user, SystemCapabilities.MANAGE_MCP_CATALOG)),
      hint(() => hasPlatformCapability(user, SystemCapabilities.MANAGE_MCP_NETWORK_POLICY)),
      hint(() => tenantAdministratorScope(mongoose, user.id, user.role)),
    ]);
  return {
    organization: accessAdmin && manageServers,
    tenantAdministrator,
    catalog,
    networkPolicy,
  };
}

let mcpEnablementService;
function getMCPEnablementService() {
  mcpEnablementService ??= new UserMCPPreferenceService(createMCPAuthorizationService(mongoose), {
    findUserMCPPreference: db.findUserMCPPreference,
    setUserMCPPreference: db.setUserMCPPreference,
    deleteDefaultUserMCPPreference: db.deleteDefaultUserMCPPreference,
    listMCPServers: async () =>
      await Promise.all(
        (await db.listMCPServers()).map((server) => effectiveMCPServerScope(mongoose, server)),
      ),
    findMCPServerByObjectId: async (id) => {
      const server = await db.findMCPServerByObjectId(id);
      return server && (await effectiveMCPServerScope(mongoose, server));
    },
    isMCPServerRuntimeEnabled: db.isMCPServerRuntimeEnabled,
    discoverTools: discoverMCPToolsForPermissionManagement,
    findMCPServiceCatalogNamesByIds: db.findMCPServiceCatalogNamesByIds,
    findMCPServiceCatalogById: db.findMCPServiceCatalogById,
  });
  return mcpEnablementService;
}

async function filterRuntimeServerConfigs(req, serverConfigs) {
  const authorization = createNativeMCPPermissionContext(req);
  return {
    authorization,
    serverConfigs: await authorization.filterServerConfigs(req.user, serverConfigs),
  };
}

/**
 * Handles MCP-specific errors and sends appropriate HTTP responses.
 * @param {Error} error - The error to handle
 * @param {import('express').Response} res - Express response object
 * @returns {import('express').Response | null} Response if handled, null if not an MCP error
 */
function handleMCPError(error, res) {
  if (
    ['INVALID_MCP_IDENTIFIER', 'MCP_IDENTIFIER_CONFLICT', 'MCP_IDENTIFIER_IMMUTABLE'].includes(
      error?.code,
    )
  ) {
    return res.status(error.code === 'MCP_IDENTIFIER_CONFLICT' ? 409 : 400).json({
      error: error.code,
      message: error.message,
    });
  }
  if (error instanceof MCPServiceNameConflictError || isMCPNameKeyDuplicateError(error)) {
    return res.status(409).json({
      error: MCPServiceNameConflictCodes.TENANT,
      message: 'An MCP service with the same name already exists in this tenant',
    });
  }
  if (isMCPDomainNotAllowedError(error)) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
  }

  if (isMCPInspectionFailedError(error)) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
  }

  // Fallback for legacy string-based error handling (backwards compatibility)
  if (error.message?.startsWith(MCPErrorCodes.DOMAIN_NOT_ALLOWED)) {
    return res.status(403).json({
      error: MCPErrorCodes.DOMAIN_NOT_ALLOWED,
      message: error.message.replace(/^MCP_DOMAIN_NOT_ALLOWED\s*:\s*/i, ''),
    });
  }

  if (error.message?.startsWith(MCPErrorCodes.INSPECTION_FAILED)) {
    return res.status(400).json({
      error: MCPErrorCodes.INSPECTION_FAILED,
      message: error.message,
    });
  }

  return null;
}

/**
 * Get all MCP tools available to the user.
 */
const getMCPTools = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      logger.warn('[getMCPTools] User ID not found in request');
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const allMcpConfigs = await resolveAllMcpConfigs(userId, req.user);
    const { authorization, serverConfigs: mcpConfig } = await filterRuntimeServerConfigs(
      req,
      allMcpConfigs,
    );
    const configuredServers = Object.keys(mcpConfig);

    if (!configuredServers.length) {
      return res.status(200).json({ servers: {} });
    }

    const mcpManager = getMCPManager();
    const mcpServers = {};

    const serverToolsMap = new Map();
    const cacheResults = await Promise.all(
      configuredServers.map(async (serverName) => {
        try {
          return {
            serverName,
            tools: await getMCPServerTools(userId, serverName, mcpConfig[serverName]),
          };
        } catch (error) {
          logger.error(`[getMCPTools] Error fetching cached tools for ${serverName}:`, error);
          return { serverName, tools: null };
        }
      }),
    );
    for (const { serverName, tools } of cacheResults) {
      if (tools) {
        serverToolsMap.set(serverName, tools);
        continue;
      }

      let serverTools;
      try {
        serverTools = await mcpManager.getServerToolFunctions(userId, serverName);
      } catch (error) {
        logger.error(`[getMCPTools] Error fetching tools for server ${serverName}:`, error);
        continue;
      }
      if (!serverTools) {
        logger.debug(`[getMCPTools] No tools found for server ${serverName}`);
        continue;
      }
      serverToolsMap.set(serverName, serverTools);

      if (Object.keys(serverTools).length > 0) {
        // Cache asynchronously without blocking
        cacheMCPServerTools({
          userId,
          serverName,
          serverTools,
          serverConfig: mcpConfig[serverName],
        }).catch((err) =>
          logger.error(`[getMCPTools] Failed to cache tools for ${serverName}:`, err),
        );
      }
    }

    // Process each configured server
    for (const serverName of configuredServers) {
      try {
        const fullServerTools = serverToolsMap.get(serverName);

        const serverConfig = mcpConfig[serverName];
        const serverTools = await authorization.filterAvailableTools(
          req.user,
          serverName,
          serverConfig,
          fullServerTools,
        );

        const server = {
          name: serverName,
          icon: serverConfig?.iconPath || '',
          authenticated: true,
          authConfig: [],
          tools: [],
        };

        // Set authentication config once for the server
        if (serverConfig?.customUserVars) {
          const customVarKeys = Object.keys(serverConfig.customUserVars);
          if (customVarKeys.length > 0) {
            server.authConfig = Object.entries(serverConfig.customUserVars).map(([key, value]) => ({
              authField: key,
              label: value.title || key,
              description: value.description || '',
              sensitive: value.sensitive,
            }));
            server.authenticated = false;
          }
        }

        // Process tools efficiently - no need for convertMCPToolToPlugin
        if (serverTools) {
          for (const [toolKey, toolData] of Object.entries(serverTools)) {
            if (!toolData.function || !toolKey.includes(Constants.mcp_delimiter)) {
              continue;
            }

            const toolName = toolKey.split(Constants.mcp_delimiter)[0];
            server.tools.push({
              name: toolName,
              pluginKey: toolKey,
              description: toolData.function.description || '',
            });
          }
        }

        if (server.tools.length > 0) {
          mcpServers[serverName] = server;
        }
      } catch (error) {
        logger.error(`[getMCPTools] Error loading tools for server ${serverName}:`, error);
      }
    }

    res.status(200).json({ servers: mcpServers });
  } catch (error) {
    logger.error('[getMCPTools]', error);
    res.status(500).json({ message: error.message });
  }
};
/** Mirrors canAccessResource's capability bypass plus per-resource ACL EDIT check. */
/**
 * Get all MCP servers with permissions
 * @route GET /api/mcp/servers
 */
const getMCPServersList = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const [allServerConfigs, enablement] = await Promise.all([
      resolveAllMcpConfigs(userId, req.user),
      getMCPManagementHints(req.user).then((management) =>
        getMCPEnablementService().listEnablement(req.user, management, 'chat'),
      ),
    ]);
    const { serverConfigs: runtimeConfigs } = await filterRuntimeServerConfigs(
      req,
      allServerConfigs,
    );
    const serverConfigs = filterChatMCPServerConfigs(runtimeConfigs, enablement);
    const editableIds = new Set(
      enablement.servers
        .filter((server) => server.connectionEditable)
        .map((server) => server.serverId),
    );
    const entries = Object.entries(serverConfigs);
    const canEditByServer = new Map(
      entries.map(([name, config]) => [name, editableIds.has(config.dbId)]),
    );
    const displayNames = await resolveMCPDisplayNames(
      entries.map(([, config]) => config),
      db.findMCPServiceCatalogNamesByIds,
    );
    const response = redactAllServerSecrets(serverConfigs, { canEditByServer });
    for (let index = 0; index < entries.length; index++) {
      const displayName = displayNames[index];
      if (displayName) response[entries[index][0]].displayName = displayName;
    }
    return res.json(response);
  } catch (error) {
    logger.error('[getMCPServersList]', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Security-authorized MCP servers/tools with this user's preference state.
 * Unlike the runtime list, disabled resources remain visible here.
 */
const getMCPEnablement = async (req, res) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    const management = await getMCPManagementHints(req.user);
    const enablement = await getMCPEnablementService().listEnablement(
      req.user,
      management,
      'center',
    );
    return res.status(200).json({ ...enablement, management });
  } catch (error) {
    logger.error('[getMCPEnablement]', error);
    if (error instanceof MCPEnablementError) {
      return res.status(error.statusCode).json({ error: error.code, message: error.message });
    }
    return res.status(500).json({ message: 'Unable to load MCP enablement' });
  }
};

/** Updates only the authenticated user's preference for one authorized server. */
const updateMCPEnablement = async (req, res) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    const result = await getMCPEnablementService().updateEnablement(req.user, req.params.serverId, {
      serverEnabled: req.body?.serverEnabled,
      tools: req.body?.tools,
    });
    emitMCPStateChanged({
      scope: MCPStateScopes.ENABLEMENT,
      audience: MCPStateAudiences.USER,
      tenantId: req.user.tenantId,
      userId: req.user.id,
    });
    return res.status(200).json(result);
  } catch (error) {
    logger.error('[updateMCPEnablement]', error);
    if (error instanceof MCPEnablementError) {
      return res.status(error.statusCode).json({ error: error.code, message: error.message });
    }
    return res.status(500).json({ message: 'Unable to update MCP enablement' });
  }
};

/**
 * Returns true when the request body's parsed config configures OBO. We block
 * non-permission holders from creating or updating any DB-stored MCP server
 * that mints per-user delegated tokens.
 */
function configHasObo(parsedConfig) {
  return (
    !!parsedConfig &&
    typeof parsedConfig === 'object' &&
    'obo' in parsedConfig &&
    parsedConfig.obo != null
  );
}

/**
 * Fields a user without `CONFIGURE_OBO` may modify on an OBO server (allowlist).
 * Any field not on this list is locked: changes to it (add, modify, or remove)
 * require the permission. Allowlisting is fail-closed — when upstream introduces
 * a new MCP server config field, it lands in the locked set by default until
 * explicitly opted in here. Anything that could redirect the OBO token flow
 * (`url`, `proxy`, `headers`), change scopes (`obo`), or reroute auth (`oauth`,
 * `apiKey`, `customUserVars`) MUST stay locked.
 */
const OBO_USER_EDITABLE_FIELDS = new Set(['title', 'description', 'iconPath']);

/**
 * Returns true when any non-allowlisted user-input field differs between the
 * existing server config and the new payload. Treats add, remove, and modify
 * as changes (stable JSON compare, with absence on either side counting as a
 * change unless both sides are absent). The comparison surface is
 * `MCP_USER_INPUT_FIELDS` (schema-derived from `MCPServerUserInputSchema`),
 * so new fields on the schema are picked up automatically and stay locked
 * by default until added to the allowlist above.
 */
function violatesOboLockdown(existingConfig, newConfig) {
  for (const field of MCP_USER_INPUT_FIELDS) {
    if (OBO_USER_EDITABLE_FIELDS.has(field)) continue;
    const existing = existingConfig?.[field];
    const next = newConfig?.[field];
    if (existing === undefined && next === undefined) continue;
    if (JSON.stringify(existing) !== JSON.stringify(next)) {
      return true;
    }
  }
  return false;
}

async function callerCanConfigureObo(req) {
  return checkAccess({
    req,
    user: req.user,
    permissionType: PermissionTypes.MCP_SERVERS,
    permissions: [Permissions.CONFIGURE_OBO],
    getRoleByName: db.getRoleByName,
  });
}

async function validateConnectionNetworkPolicy(req, config, endpointName) {
  if (!config?.url) return;
  const registry = getMCPServersRegistry();
  const { allowedAddresses } = await registry.resolveAllowlists({
    userId: req.user?.id,
    role: req.user?.role,
  });
  await validateMCPNetworkEndpoint({
    url: config.url,
    endpointName,
    dynamicAllowedAddresses: allowedAddresses,
  });
  const tokenUrl = config.apiKey?.client_credentials?.token_url;
  if (tokenUrl) {
    await validateMCPNetworkEndpoint({
      url: tokenUrl,
      endpointName: `${endpointName} token endpoint`,
      dynamicAllowedAddresses: allowedAddresses,
    });
  }
}

function handleNetworkPolicyError(error, res) {
  if (!(error instanceof MCPNetworkPolicyError)) return null;
  return res.status(error.statusCode).json({
    error: error.code,
    message: error.message,
  });
}

/**
 * Create MCP server
 * @route POST /api/mcp/servers
 */
const createMCPServerController = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { config } = req.body;
    if (req.body.sourceType !== undefined && req.body.sourceType !== 'TENANT_MANAGED')
      return res.status(400).json({ error: 'INVALID_MCP_SOURCE_TYPE' });
    if ((await db.getPlatformAdminUserIds([userId])).includes(userId))
      return res.status(403).json({ error: 'PLATFORM_MCP_CATALOG_REQUIRED' });
    const sourceType = (await tenantAdministratorScope(mongoose, userId, req.user.role))
      ? 'TENANT_MANAGED'
      : 'PERSONAL';
    const identifier = MCPServiceIdentifierSchema.safeParse(req.body.serverName);
    if (!identifier.success) {
      return res.status(400).json({
        error: 'INVALID_MCP_IDENTIFIER',
        message: 'A valid MCP service identifier is required',
      });
    }

    const validation = MCPServerUserInputSchema.safeParse(config);
    if (!validation.success) {
      return res.status(400).json({
        message: 'Invalid configuration',
        errors: validation.error.errors,
      });
    }
    if (!validation.data.title) {
      return res.status(400).json({ error: 'INVALID_MCP_NAME', message: 'MCP name is required' });
    }
    const reservedServerNames = await resolveMcpConfigNames(req);
    if (
      reservedServerNames.includes(identifier.data) ||
      (await db.findMCPServerByServerName(identifier.data))
    ) {
      return res.status(409).json({
        error: 'MCP_IDENTIFIER_CONFLICT',
        message: 'MCP service identifier already exists or is reserved',
      });
    }
    if (sourceType === 'TENANT_MANAGED')
      await assertTenantMCPServiceNameAvailable(db, validation.data.title);
    if (configHasObo(validation.data) && !(await callerCanConfigureObo(req))) {
      logger.warn(
        `[createMCPServer] User ${userId} attempted to configure OBO without ${Permissions.CONFIGURE_OBO} permission`,
      );
      return res
        .status(403)
        .json({ message: 'Forbidden: Insufficient permissions to configure OBO' });
    }
    await validateConnectionNetworkPolicy(req, validation.data, 'MCP server');
    const result = await getMCPServersRegistry().addServer(
      identifier.data,
      validation.data,
      'DB',
      userId,
      reservedServerNames,
      sourceType,
    );
    await db.updateMCPServer(result.serverName, {
      health: { status: 'AVAILABLE', checkedAt: new Date() },
    });
    res.status(201).json({
      serverName: result.serverName,
      ...redactServerSecrets(result.config, { canEdit: true }),
    });
    emitMCPStateChanged({
      scope: MCPStateScopes.SERVER,
      audience: sourceType === 'PERSONAL' ? MCPStateAudiences.USER : MCPStateAudiences.TENANT,
      tenantId: req.user?.tenantId,
      ...(sourceType === 'PERSONAL' && { userId }),
    });
  } catch (error) {
    logger.error('[createMCPServer]', error);
    const networkPolicyResponse = handleNetworkPolicyError(error, res);
    if (networkPolicyResponse) return networkPolicyResponse;
    const mcpErrorResponse = handleMCPError(error, res);
    if (mcpErrorResponse) {
      return mcpErrorResponse;
    }
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get MCP server by ID
 */
const getMCPServerById = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { serverName } = req.params;
    if (!serverName) {
      return res.status(400).json({ message: 'Server name is required' });
    }
    const server = await db.findMCPServerByServerName(serverName);
    const canEdit = Boolean(server && canEditMCPConnection(req.user, server));
    const registry = getMCPServersRegistry();
    const parsedConfig = canEdit
      ? await registry.getTenantServerConfigById(server._id.toString(), serverName)
      : await registry.getServerConfig(serverName, userId, await resolveConfigServers(req));
    if (!parsedConfig) {
      return res.status(404).json({ message: 'MCP server not found' });
    }
    res.status(200).json(redactServerSecrets(parsedConfig, { canEdit }));
  } catch (error) {
    logger.error('[getMCPServerById]', error);
    res.status(500).json({ message: error.message });
  }
};

/**
 * Update MCP server
 * @route PATCH /api/mcp/servers/:serverName
 */
const updateMCPServerController = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { serverName } = req.params;
    const { config } = req.body;
    if (req.body.serverName !== undefined && req.body.serverName !== serverName) {
      return res.status(400).json({
        error: 'MCP_IDENTIFIER_IMMUTABLE',
        message: 'MCP service identifier cannot be changed',
      });
    }

    const storedServer = await db.findMCPServerByServerName(serverName);
    if (!storedServer || storedServer.tenantId !== req.user?.tenantId) {
      return res.status(404).json({ error: 'MCP_SERVER_NOT_FOUND' });
    }
    const lifecycleServer = await effectiveMCPServerScope(mongoose, storedServer);
    if (!canEditMCPConnection(req.user, lifecycleServer)) {
      return res.status(403).json({ error: 'MCP_SERVER_EDIT_FORBIDDEN' });
    }

    const validation = MCPServerUserInputSchema.safeParse(config);
    if (!validation.success) {
      return res.status(400).json({
        message: 'Invalid configuration',
        errors: validation.error.errors,
      });
    }
    const currentName = lifecycleServer?.config?.title;
    if (
      lifecycleServer?.sourceType !== 'PERSONAL' &&
      validation.data.title &&
      normalizeMCPServiceComparisonName(validation.data.title) !==
        normalizeMCPServiceComparisonName(currentName ?? '')
    ) {
      await assertTenantMCPServiceNameAvailable(
        db,
        validation.data.title,
        lifecycleServer?._id?.toString(),
      );
    }

    /**
     * On an existing OBO server, lock down every user-input field except the
     * cosmetic allowlist (title, description, iconPath) for callers without
     * CONFIGURE_OBO. This closes the OBO redirect vector — without it, a user
     * with UPDATE could change `url` (or `proxy`/`headers`/`customUserVars`)
     * to point OBO-minted tokens at an attacker-controlled endpoint. Adds,
     * modifies, and removes are all caught.
     */
    const registry = getMCPServersRegistry();
    const serverId = lifecycleServer._id.toString();
    const existingConfig = await registry.getTenantServerConfigById(serverId, serverName);
    if (!existingConfig) return res.status(404).json({ error: 'MCP_SERVER_NOT_FOUND' });
    if (configHasObo(existingConfig) && !(await callerCanConfigureObo(req))) {
      if (violatesOboLockdown(existingConfig, validation.data)) {
        logger.warn(
          `[updateMCPServer] User ${userId} attempted to modify a locked field on OBO server '${serverName}' without ${Permissions.CONFIGURE_OBO} permission`,
        );
        return res
          .status(403)
          .json({ message: 'Forbidden: Insufficient permissions to configure OBO' });
      }
    } else if (configHasObo(validation.data) && !(await callerCanConfigureObo(req))) {
      // Adding OBO to a non-OBO server (or first-time configuration) still
      // requires the permission, even if existing has no OBO.
      logger.warn(
        `[updateMCPServer] User ${userId} attempted to add OBO to '${serverName}' without ${Permissions.CONFIGURE_OBO} permission`,
      );
      return res
        .status(403)
        .json({ message: 'Forbidden: Insufficient permissions to configure OBO' });
    }

    await validateConnectionNetworkPolicy(req, validation.data, `MCP server ${serverName}`);

    const parsedConfig = await registry.updateServer(
      serverName,
      validation.data,
      'DB',
      userId,
      requireConfigurationVersion(req.body.expectedConfigVersion),
      serverId,
    );
    await db.updateMCPServer(
      serverName,
      { health: { status: 'AVAILABLE', checkedAt: new Date() } },
      { expectedServerId: serverId },
    );

    res.status(200).json(redactServerSecrets(parsedConfig, { canEdit: true }));
    emitMCPStateChanged({
      scope: MCPStateScopes.SERVER,
      audience:
        lifecycleServer?.sourceType === 'PERSONAL'
          ? MCPStateAudiences.USER
          : MCPStateAudiences.TENANT,
      tenantId: req.user?.tenantId,
      ...(lifecycleServer?.sourceType === 'PERSONAL' && { userId }),
    });
  } catch (error) {
    logger.error('[updateMCPServer]', error);
    if (error.code === 'CONFIGURATION_CONFLICT') return res.status(409).json({ error: error.code });
    const networkPolicyResponse = handleNetworkPolicyError(error, res);
    if (networkPolicyResponse) return networkPolicyResponse;
    const mcpErrorResponse = handleMCPError(error, res);
    if (mcpErrorResponse) {
      return mcpErrorResponse;
    }
    res.status(500).json({ message: error.message });
  }
};

/**
 * Delete MCP server
 * @route DELETE /api/mcp/servers/:serverName
 */
const deleteMCPServerController = async (req, res) => {
  try {
    const { id: userId, tenantId, role } = req.user;
    const { serverName } = req.params;
    const { serverId } = req.query;
    const storedServer = await db.findMCPServerByServerName(serverName);
    if (!tenantId || !storedServer?._id || storedServer.tenantId !== tenantId) {
      return res.status(404).json({ error: 'MCP_SERVER_NOT_FOUND' });
    }
    const server = await effectiveMCPServerScope(mongoose, storedServer);
    const canDelete =
      canDeleteMCPServer(req.user, server) ||
      canDeleteMCPServer(
        req.user,
        server,
        (await tenantAdministratorScope(mongoose, userId, role)) === tenantId,
      );
    if (!canDelete) {
      return server.sourceType === 'PERSONAL'
        ? res.status(404).json({ error: 'MCP_SERVER_NOT_FOUND' })
        : res.status(403).json({ error: 'MCP_SERVER_DELETE_FORBIDDEN' });
    }
    if (
      (serverId !== undefined && serverId !== String(server._id)) ||
      !(await getMCPServersRegistry().removeTenantServer(server, userId))
    ) {
      return res.status(404).json({ error: 'MCP_SERVER_NOT_FOUND' });
    }
    try {
      await getMCPManager().disconnectServerConnections(serverName);
    } catch (error) {
      logger.debug('[deleteMCPServer] Runtime connection cleanup deferred', {
        serverName,
        error: error?.message,
      });
    }
    emitMCPStateChanged({
      scope: MCPStateScopes.SERVER,
      audience:
        server.sourceType === 'PERSONAL' ? MCPStateAudiences.USER : MCPStateAudiences.TENANT,
      tenantId,
      ...(server.sourceType === 'PERSONAL' && { userId: String(server.author) }),
    });
    res.status(200).json({ success: true, message: 'MCP server deleted successfully' });
  } catch (error) {
    logger.error('[deleteMCPServer]', error);
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getMCPManagementHints,
  getMCPEnablementService,
  getMCPTools,
  getMCPServersList,
  getMCPEnablement,
  updateMCPEnablement,
  createMCPServerController,
  getMCPServerById,
  updateMCPServerController,
  deleteMCPServerController,
};
