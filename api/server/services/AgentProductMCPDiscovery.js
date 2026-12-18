const { createHash } = require('node:crypto');
const { logger } = require('@lorehelm/data-schemas');
const { Constants } = require('@lorehelm/data-provider');
const { normalizeMCPToolInputSchema, readMcpToolMetadata } = require('@lorehelm/api');
const { getMCPManager, getMCPServersRegistry } = require('~/config');

const CONNECTION_FINGERPRINT_IGNORED_FIELDS = new Set([
  'title',
  'description',
  'iconPath',
  'toolFunctions',
  'toolContracts',
  'tools',
  'capabilities',
  'updatedAt',
  'initDuration',
  'dbId',
  'source',
  'consumeOnly',
  'inspectionFailed',
  'lifecycleStatus',
  'catalogId',
  'entitlementId',
  'requiresOAuth',
  'oauthMetadata',
]);

function stableConnectionValue(value) {
  if (Array.isArray(value)) return value.map(stableConnectionValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !CONNECTION_FINGERPRINT_IGNORED_FIELDS.has(key))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableConnectionValue(entry)]),
  );
}

function fingerprintMCPProductConnection(config) {
  return createHash('sha256')
    .update(JSON.stringify(stableConnectionValue(config)))
    .digest('hex');
}

function createMCPProductToolInventory(config, discoveredTools, refreshedAt = new Date()) {
  const tools = new Map();
  for (const tool of discoveredTools ?? []) {
    if (
      typeof tool?.name !== 'string' ||
      !tool.name ||
      tool.name.includes(Constants.mcp_delimiter) ||
      tools.has(tool.name)
    ) {
      continue;
    }
    tools.set(tool.name, {
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
      ...(tool.outputSchema !== undefined
        ? { outputSchema: normalizeMCPToolInputSchema(tool.outputSchema) }
        : {}),
    });
  }
  return {
    connectionFingerprint: fingerprintMCPProductConnection(config),
    tools: [...tools.values()],
    refreshedAt,
  };
}

/**
 * Control-plane tool inventory for a tenant MCP server.
 * Uses the server document + management discovery, not the operator's runtime ACL.
 */
async function discoverExactToolNamesForAgentProduct(server) {
  try {
    const serverName = server.serverName;
    const serverId = server._id?.toString?.() ?? server._id;
    if (!serverId) {
      throw new Error('Persisted MCP server ID is unavailable');
    }
    const serverConfig = await getMCPServersRegistry().getTenantServerConfigById(
      serverId,
      serverName,
    );
    if (!serverConfig) {
      throw new Error('Persisted MCP server config is unavailable');
    }
    const result = await getMCPManager().discoverServerTools({
      serverName,
      configServers: { [serverName]: serverConfig },
    });
    const names = [];
    for (const tool of result.tools ?? []) {
      if (typeof tool?.name === 'string' && tool.name && !names.includes(tool.name)) {
        names.push(tool.name);
      }
    }
    return names;
  } catch (error) {
    logger.warn('[Agent Product Distribution] MCP tool discovery failed', {
      serverName: server?.serverName,
      error: error?.message ?? String(error),
    });
    return null;
  }
}

/**
 * Discovers a platform MCP product's exact tool catalog without exposing its
 * connection template. Network admission remains enforced by MCPManager.
 */
async function discoverMCPProductTools(catalog, user) {
  const serverName = `agent-product-catalog-${catalog.key}`;
  const template = await getMCPServersRegistry().decodePlatformTemplate(catalog.connectionTemplate);
  const result = await getMCPManager().discoverServerTools({
    requireComplete: true,
    serverName,
    user,
    configServers: {
      [serverName]: {
        ...template,
        source: 'config',
        catalogId: catalog._id.toString(),
        lifecycleStatus: catalog.status,
      },
    },
  });
  if (result.tools === null) throw new Error('MCP_INVENTORY_INCOMPLETE');
  const tools = new Map();
  for (const tool of result.tools ?? []) {
    if (
      typeof tool?.name !== 'string' ||
      !tool.name ||
      tool.name.includes(Constants.mcp_delimiter) ||
      tools.has(tool.name)
    ) {
      continue;
    }
    tools.set(tool.name, {
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
      ...(tool.outputSchema !== undefined
        ? { outputSchema: normalizeMCPToolInputSchema(tool.outputSchema) }
        : {}),
    });
  }
  return [...tools.values()];
}

async function readMCPProductTools(catalog) {
  const template = await getMCPServersRegistry().decodePlatformTemplate(catalog.connectionTemplate);
  if (catalog.toolInventory?.connectionFingerprint) {
    if (catalog.toolInventory.connectionFingerprint === fingerprintMCPProductConnection(template)) {
      return createMCPProductToolInventory(
        template,
        catalog.toolInventory.tools,
        catalog.toolInventory.refreshedAt,
      ).tools;
    }
    logger.warn('[Agent Products] Ignoring stale Platform MCP tool inventory', {
      catalogKey: catalog.key,
    });
    return [];
  }

  // Legacy platform catalogs may already contain an inspected declaration in
  // their own connection template. This is still platform-owned metadata.
  const tools = readMcpToolMetadata(template);
  if (tools.length) return tools;
  return [];
}

module.exports = {
  discoverExactToolNamesForAgentProduct,
  discoverMCPProductTools,
  createMCPProductToolInventory,
  fingerprintMCPProductConnection,
  readMCPProductTools,
};
