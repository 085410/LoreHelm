const {
  startMCPInspection,
  MCPNetworkPolicyError,
  validateMCPNetworkEndpoint,
  createMCPNetworkPolicyService,
  isMCPDomainAllowed,
  publishMCPInventoryChange,
} = require('@lorehelm/api');
const { getMCPServersRegistry } = require('~/config');
const { getAppConfig } = require('./Config');
const { createMCPProductToolInventory } = require('./AgentProductMCPDiscovery');
const db = require('~/models');

const dependencies = {
  config: (kind, provider) =>
    kind === 'PLATFORM_CATALOG'
      ? getMCPServersRegistry().decodePlatformTemplate(provider.connectionTemplate)
      : getMCPServersRegistry().getTenantServerConfigById(
          String(provider._id),
          provider.serverName,
        ),
  network: async (kind, tenantId) => {
    const config = await getAppConfig(kind === 'PLATFORM_CATALOG' ? { baseOnly: true } : {});
    const staticAllowedAddresses = config.mcpSettings?.allowedAddresses ?? [];
    const dynamicAllowedAddresses = await createMCPNetworkPolicyService(db).resolveAllowedAddresses(
      kind === 'PLATFORM_CATALOG' ? { platformOnly: true } : { tenantId },
    );
    return {
      allowedAddresses: [...staticAllowedAddresses, ...dynamicAllowedAddresses],
      validate: async (url) => {
        if (
          !(await isMCPDomainAllowed({ url }, config.mcpSettings?.allowedDomains, [
            ...staticAllowedAddresses,
            ...dynamicAllowedAddresses,
          ]))
        )
          throw new MCPNetworkPolicyError(
            403,
            'MCP_DOMAIN_NOT_ALLOWED',
            'MCP endpoint is not allowed',
          );
        await validateMCPNetworkEndpoint({
          url,
          endpointName: 'MCP daily inspection',
          staticAllowedAddresses,
          dynamicAllowedAddresses,
        });
      },
    };
  },
  inventory: createMCPProductToolInventory,
  invalidate: (server) => getMCPServersRegistry().invalidateServerDiscoveryCache(server.serverName),
  changed: publishMCPInventoryChange,
};

module.exports = () => startMCPInspection(dependencies);
module.exports.dependencies = dependencies;
