const { CacheKeys } = require('@lorehelm/data-provider');
const { AppService, logger } = require('@lorehelm/data-schemas');
const {
  createAppConfigService,
  clearMcpConfigCache,
  MODEL_SERVICE_DEFINITIONS,
  modelServicesToCustomEndpoints,
} = require('@lorehelm/api');
const { setCachedTools, invalidateCachedTools } = require('./getCachedTools');
const { loadAndFormatTools } = require('~/server/services/start/tools');
const loadCustomConfig = require('./loadCustomConfig');
const getLogStores = require('~/cache/getLogStores');
const paths = require('~/config/paths');
const db = require('~/models');

const loadBaseConfig = async () => {
  /** @type {TCustomConfig} */
  const config = (await loadCustomConfig()) ?? {};
  /** @type {Record<string, FunctionTool>} */
  const systemTools = loadAndFormatTools({
    adminFilter: config.filteredTools,
    adminIncluded: config.includedTools,
    directory: paths.structuredTools,
  });
  return AppService({ config, paths, systemTools });
};

const {
  getAppConfig: getCachedAppConfig,
  clearAppConfigCache,
  clearOverrideCache,
} = createAppConfigService({
  loadBaseConfig,
  setCachedTools,
  getCache: getLogStores,
  cacheKeys: CacheKeys,
  getApplicableConfigs: db.getApplicableConfigs,
  getUserPrincipals: db.getUserPrincipals,
});

const managedProviderNames = new Set(
  MODEL_SERVICE_DEFINITIONS.flatMap((provider) => [
    provider.displayName,
    ...(provider.aliases ?? []),
  ]).map((name) => name.toLowerCase()),
);

async function getAppConfig(options) {
  const config = await getCachedAppConfig(options);
  const userId = options?.userId;
  const tenantId = options?.tenantId;
  const managedEndpoints =
    userId && tenantId
      ? modelServicesToCustomEndpoints(
          await db.listModelServiceRuntimeConfigs({ userId, tenantId: tenantId.toString() }),
        )
      : [];
  const configuredCustom = Array.isArray(config?.endpoints?.custom)
    ? config.endpoints.custom.filter(
        (endpoint) => !managedProviderNames.has(endpoint.name?.toLowerCase()),
      )
    : [];
  return {
    ...config,
    endpoints: {
      ...(config?.endpoints ?? {}),
      custom: userId && tenantId ? [...configuredCustom, ...managedEndpoints] : configuredCustom,
    },
  };
}

/**
 * Invalidate all config-related caches after an admin config mutation.
 * Clears the base config, per-principal override caches, tool caches,
 * and the MCP config-source server cache.
 * @param {string} [tenantId] - Optional tenant ID to scope override cache clearing.
 */
async function invalidateConfigCaches(tenantId) {
  const results = await Promise.allSettled([
    clearAppConfigCache(),
    clearOverrideCache(tenantId),
    invalidateCachedTools({ invalidateGlobal: true }),
    clearMcpConfigCache(),
  ]);
  const labels = [
    'clearAppConfigCache',
    'clearOverrideCache',
    'invalidateCachedTools',
    'clearMcpConfigCache',
  ];
  for (let i = 0; i < results.length; i++) {
    if (results[i].status === 'rejected') {
      logger.error(`[invalidateConfigCaches] ${labels[i]} failed:`, results[i].reason);
    }
  }
}

module.exports = {
  getAppConfig,
  clearAppConfigCache,
  invalidateConfigCaches,
};
