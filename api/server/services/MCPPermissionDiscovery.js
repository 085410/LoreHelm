const { Constants } = require('@lorehelm/data-provider');
const { logger } = require('@lorehelm/data-schemas');
const { readMcpAuthoringToolMetadata, sanitizeMCPToolInputSchema } = require('@lorehelm/api');
const {
  cacheMCPServerTools,
  getMCPServerTools,
  updateMCPServerTools,
} = require('~/server/services/Config');
const { getMCPManager, getMCPServersRegistry } = require('~/config');
const db = require('~/models');
const { readMCPProductTools } = require('./AgentProductMCPDiscovery');

/**
 * Permission-page queries can overlap while the server list selects its first
 * server. Coalesce only identical tenant/user/server discovery work because the
 * underlying tool cache and effective MCP config are user scoped.
 */
const inFlightDiscoveries = new Map();

function getDiscoveryKey({ requester, server }) {
  const serverId = server._id?.toString?.() || server.serverName;
  return `${requester.tenantId}:${requester.id}:${serverId}`;
}

function readTenantConfig(server) {
  const serverId = server._id?.toString?.();
  if (!serverId) return;
  return getMCPServersRegistry().getTenantServerConfigById(serverId, server.serverName);
}

function readMCPPermissionToolMetadata(server) {
  return readMcpAuthoringToolMetadata(server, {
    readTenantConfig,
    findCatalog: db.findMCPServiceCatalogById,
    readCatalogTools: readMCPProductTools,
  });
}

async function cacheToolFunctions({ requester, serverName, serverConfig, serverTools }) {
  try {
    await cacheMCPServerTools({
      userId: requester.id,
      serverName,
      serverConfig,
      serverTools,
    });
  } catch (error) {
    logger.warn(
      `[MCPPermissionDiscovery] Unable to cache tools for ${serverName}; using current discovery result`,
      error,
    );
  }
}

async function cacheDiscoveredTools({ requester, serverName, serverConfig, tools }) {
  try {
    await updateMCPServerTools({
      userId: requester.id,
      serverName,
      serverConfig,
      tools,
    });
  } catch (error) {
    logger.warn(
      `[MCPPermissionDiscovery] Unable to cache tools for ${serverName}; using current discovery result`,
      error,
    );
  }
}

/**
 * Reuses the same MCP registry/cache/manager tool discovery path as /api/mcp/tools,
 * but returns a small management-safe shape for one persisted server.
 */
async function discoverMCPTools({ requester, server }) {
  const serverName = server.serverName;
  const serverConfig = await readTenantConfig(server);
  if (!serverConfig) {
    throw new Error('Persisted MCP server config is unavailable');
  }
  let serverTools = await getMCPServerTools(requester.id, serverName, serverConfig);
  if (!serverTools) {
    serverTools = await getMCPManager().getServerToolFunctions(requester.id, serverName);
    if (serverTools) {
      await cacheToolFunctions({ requester, serverName, serverConfig, serverTools });
    }
  }

  const tools = new Map();
  if (serverTools) {
    for (const [toolKey, toolData] of Object.entries(serverTools)) {
      if (!toolData?.function || !toolKey.includes(Constants.mcp_delimiter)) {
        continue;
      }
      const toolName = toolKey.split(Constants.mcp_delimiter)[0];
      if (!toolName || tools.has(toolName)) {
        continue;
      }
      tools.set(toolName, {
        name: toolName,
        description: toolData.function.description || '',
        inputSchema: sanitizeMCPToolInputSchema(toolData.function.parameters),
      });
    }
  }

  if (tools.size === 0) {
    const result = await getMCPManager().discoverServerTools({
      serverName,
      user: requester,
      serverConfig,
    });
    if (result.tools?.length) {
      await cacheDiscoveredTools({
        requester,
        serverName,
        serverConfig,
        tools: result.tools,
      });
    }
    for (const tool of result.tools ?? []) {
      if (!tool?.name || tools.has(tool.name)) {
        continue;
      }
      tools.set(tool.name, {
        name: tool.name,
        description: tool.description || '',
        inputSchema: sanitizeMCPToolInputSchema(tool.inputSchema),
      });
    }
  }

  if (tools.size === 0) {
    throw new Error('MCP tools are unavailable');
  }
  return [...tools.values()];
}

async function discoverMCPToolsForPermissionManagement(args) {
  // Official instances must reflect the current catalog even if a user still
  // has grants and cached discovery results for tools removed from it.
  if (args.server.sourceType === 'PLATFORM_MANAGED') {
    const tools = await readMCPPermissionToolMetadata(args.server);
    if (!tools.length) throw new Error('MCP tools are unavailable');
    return tools;
  }

  const key = getDiscoveryKey(args);
  const existing = inFlightDiscoveries.get(key);
  if (existing) {
    return await existing;
  }

  const discovery = discoverMCPTools(args);
  inFlightDiscoveries.set(key, discovery);
  try {
    return await discovery;
  } finally {
    if (inFlightDiscoveries.get(key) === discovery) {
      inFlightDiscoveries.delete(key);
    }
  }
}

module.exports = { discoverMCPToolsForPermissionManagement, readMCPPermissionToolMetadata };
