const { logger } = require('@lorehelm/data-schemas');
const { MODEL_SERVICE_DEFINITIONS, isCustomModelServiceProviderId } = require('@lorehelm/api');
const { loadConfigModels } = require('~/server/services/Config');

const managedProviderNames = new Set(
  MODEL_SERVICE_DEFINITIONS.map((provider) => provider.displayName),
);

const getModelsConfig = (req) => loadModels(req);

async function loadModels(req) {
  if (!req.user?.id || !req.user?.tenantId) {
    return {};
  }
  const customModelsConfig = await loadConfigModels(req);
  return Object.fromEntries(
    Object.entries(customModelsConfig).filter(
      ([provider, models]) =>
        (managedProviderNames.has(provider) || isCustomModelServiceProviderId(provider)) &&
        Array.isArray(models) &&
        models.length > 0,
    ),
  );
}

async function modelController(req, res) {
  try {
    const modelConfig = await loadModels(req);
    res.send(modelConfig);
  } catch (error) {
    logger.error('Error fetching models:', error);
    res.status(500).send({ error: error.message });
  }
}

module.exports = { modelController, loadModels, getModelsConfig };
