const express = require('express');
const mongoose = require('mongoose');
const { customAlphabet } = require('nanoid');
const { SystemCapabilities, logger } = require('@lorehelm/data-schemas');
const {
  Constants,
  WORKFLOW_MAINTENANCE,
  WORKFLOW_MAINTENANCE_CODE,
  WORKFLOW_MAINTENANCE_MESSAGE,
} = require('@lorehelm/data-provider');
const {
  AgentProductError,
  BusinessSkillError,
  createBusinessSkillService,
  resolveUserModelCredentialBinding,
  createOfficialWorkflowService,
  WorkflowError,
} = require('@lorehelm/api');
const { requireJwtAuth } = require('~/server/middleware');
const { requirePlatformCapability } = require('~/server/middleware/roles/capabilities');
const {
  createAgentProductDistributionServiceWired,
  prepareOfficialAgentForUser,
} = require('~/server/services/AgentProductDistribution');
const { createMCPProductDistributionService } = require('~/server/services/MCPProductDistribution');
const { readMCPProductTools } = require('~/server/services/AgentProductMCPDiscovery');
const db = require('~/models');

const router = express.Router();
const CATALOG_KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;
const catalogIdSuffix = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', 12);
const FORBIDDEN_CATALOG_FIELDS = [
  'file_search',
  'fileIds',
  'file_ids',
  'tool_resources',
  'api_key',
  'apiKey',
  'connectionTemplate',
  'credentials',
  'oauth',
  'obo',
  'modelServiceId',
  'modelCredentialOwnerUserId',
  'modelCredentialOwnerTenantId',
  'workflow',
];

function generateAgentCatalogKey() {
  return `rate-agent-${catalogIdSuffix()}`;
}

let service;
let mcpProductService;
let businessSkillService;
function getService() {
  service ??= createAgentProductDistributionServiceWired();
  return service;
}
function getMCPProductService() {
  mcpProductService ??= createMCPProductDistributionService();
  return mcpProductService;
}
function getBusinessSkillService() {
  businessSkillService ??= createBusinessSkillService(mongoose);
  return businessSkillService;
}

router.use(requireJwtAuth, requirePlatformCapability(SystemCapabilities.MANAGE_AGENT_CATALOG));

function actorId(req) {
  return req.user?.id ?? req.user?._id?.toString();
}

async function resolveCatalogModelCredential(req, modelRequirement) {
  return await resolveUserModelCredentialBinding({
    repository: db,
    scope: { tenantId: req.user.tenantId, userId: actorId(req) },
    provider: modelRequirement.provider,
    model: modelRequirement.model,
  });
}

function rejectForbiddenFields(body) {
  for (const field of FORBIDDEN_CATALOG_FIELDS) {
    if (body?.[field] !== undefined) {
      throw new AgentProductError(
        'Catalog must not include tenant files, credentials, or connection secrets',
        400,
        'FORBIDDEN_CATALOG_FIELD',
      );
    }
  }
}

function parseMcpDependencies(value) {
  if (!Array.isArray(value)) {
    throw new AgentProductError('Invalid MCP dependencies', 400, 'INVALID_MCP_DEPENDENCIES');
  }
  const dependencies = new Map();
  for (const item of value) {
    const catalogKey =
      typeof item?.catalogKey === 'string' ? item.catalogKey.trim().toLowerCase() : '';
    if (!CATALOG_KEY_PATTERN.test(catalogKey)) {
      throw new AgentProductError('Invalid MCP catalog key', 400, 'INVALID_MCP_CATALOG_KEY');
    }
    if (!Array.isArray(item?.tools) || item.tools.length === 0) {
      throw new AgentProductError(
        'MCP dependency tools must be a non-empty list of exact tool names',
        400,
        'INVALID_MCP_TOOLS',
      );
    }
    const tools = dependencies.get(catalogKey) ?? new Set();
    for (const tool of item.tools) {
      if (typeof tool !== 'string' || !tool.trim() || tool !== tool.trim()) {
        throw new AgentProductError('Invalid MCP tool name', 400, 'INVALID_MCP_TOOLS');
      }
      if (tool.includes(Constants.mcp_delimiter)) {
        throw new AgentProductError(
          'MCP dependency tools must be exact tool names, not tenant serialized keys',
          400,
          'INVALID_MCP_TOOLS',
        );
      }
      tools.add(tool);
    }
    dependencies.set(catalogKey, tools);
  }
  return Array.from(dependencies, ([catalogKey, tools]) => ({
    catalogKey,
    tools: Array.from(tools),
  }));
}

function parseModelRequirement(value) {
  const provider = typeof value?.provider === 'string' ? value.provider.trim() : '';
  const model = typeof value?.model === 'string' ? value.model.trim() : '';
  if (!provider || !model) {
    throw new AgentProductError(
      'modelRequirement.provider and model are required',
      400,
      'INVALID_MODEL',
    );
  }
  if (value?.apiKey != null || value?.api_key != null || value?.credentials != null) {
    throw new AgentProductError(
      'Catalog must not store model credentials',
      400,
      'FORBIDDEN_CATALOG_FIELD',
    );
  }
  return { provider, model };
}

function parseSkillBindingIds(value) {
  if (!Array.isArray(value)) {
    throw new AgentProductError('Invalid Skill bindings', 400, 'INVALID_SKILL_BINDINGS');
  }
  const ids = value.map((item) => item?.skillId).filter((id) => typeof id === 'string');
  if (ids.length !== value.length || new Set(ids).size !== ids.length) {
    throw new AgentProductError(
      'Invalid or duplicate Skill bindings',
      400,
      'INVALID_SKILL_BINDINGS',
    );
  }
  return ids;
}

function parseCatalogInput(body, { partial = false } = {}) {
  rejectForbiddenFields(body);
  const input = {};
  if (!partial || body.orchestrationMode !== undefined) {
    input.orchestrationMode = body.orchestrationMode ?? 'rateweave';
    if (!['rateweave', 'workflow'].includes(input.orchestrationMode))
      throw new AgentProductError('Invalid orchestration mode', 400, 'INVALID_EXECUTION_MODE');
  }
  if (!partial || body.toolExecutionMode !== undefined) {
    input.toolExecutionMode = body.toolExecutionMode ?? 'SKILL_DERIVED';
    if (!['DIRECT_MCP', 'SKILL_DERIVED'].includes(input.toolExecutionMode))
      throw new AgentProductError('Invalid tool execution mode', 400, 'INVALID_EXECUTION_MODE');
  }
  if (!partial || body.key !== undefined) {
    if (partial) throw new AgentProductError('Catalog key is immutable', 400, 'KEY_IMMUTABLE');
    let key = generateAgentCatalogKey();
    if (body.key !== undefined) {
      key = typeof body.key === 'string' ? body.key.trim().toLowerCase() : '';
    }
    if (!CATALOG_KEY_PATTERN.test(key)) {
      throw new AgentProductError('Invalid catalog key', 400, 'INVALID_CATALOG_KEY');
    }
    input.key = key;
  }
  for (const field of ['name', 'description', 'icon', 'instructions', 'greeting']) {
    if (!partial || body[field] !== undefined) {
      const value = typeof body[field] === 'string' ? body[field].trim() : '';
      if (field === 'name' && !value) {
        throw new AgentProductError(`Catalog ${field} is required`, 400, 'INVALID_CATALOG_FIELD');
      }
      input[field] = value;
    }
  }
  if (!partial || body.modelRequirement !== undefined) {
    input.modelRequirement =
      input.orchestrationMode === 'workflow'
        ? { provider: '', model: '' }
        : parseModelRequirement(body.modelRequirement);
  }
  if (body.webSearch !== undefined) {
    if (typeof body.webSearch !== 'boolean') {
      throw new AgentProductError('webSearch must be a boolean', 400, 'INVALID_WEB_SEARCH');
    }
    input.webSearch = body.webSearch;
  } else if (!partial) {
    input.webSearch = false;
  }
  if (!partial || body.mcpDependencies !== undefined) {
    input.mcpDependencies = parseMcpDependencies(body.mcpDependencies ?? []);
  }
  if (!partial || body.platformKnowledgeCatalogIds !== undefined) {
    if (
      !Array.isArray(body.platformKnowledgeCatalogIds ?? []) ||
      (body.platformKnowledgeCatalogIds ?? []).some(
        (id) => typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id),
      )
    ) {
      throw new AgentProductError(
        'Invalid official knowledge dependencies',
        400,
        'PLATFORM_KNOWLEDGE_DEPENDENCY_INVALID',
      );
    }
    input.platformKnowledgeCatalogIds = [...new Set(body.platformKnowledgeCatalogIds ?? [])];
  }
  if (!partial || body.skillBindings !== undefined) {
    input.skillBindingIds = parseSkillBindingIds(body.skillBindings ?? []);
  }
  if (body.status !== undefined) {
    if (!['ACTIVE', 'DISABLED'].includes(body.status)) {
      throw new AgentProductError('Invalid catalog status', 400, 'INVALID_CATALOG_STATUS');
    }
    input.status = body.status;
  } else if (!partial) {
    input.status = 'ACTIVE';
  }
  if (
    partial &&
    Object.keys(input).length === 0 &&
    body.workflowVersionId === undefined &&
    body.builtinTools === undefined
  ) {
    throw new AgentProductError('No catalog fields to update', 400, 'EMPTY_UPDATE');
  }
  return input;
}

function serializeCatalog(catalog) {
  return {
    _id: catalog._id.toString(),
    key: catalog.key,
    name: catalog.name,
    description: catalog.description,
    icon: catalog.icon,
    status: catalog.status,
    orchestrationMode: catalog.orchestrationMode ?? 'rateweave',
    greeting: catalog.greeting ?? '',
    builtinTools: catalog.builtinTools ?? [],
    workflow: catalog.workflow
      ? {
          workflowId: catalog.workflow.workflowId,
          versionId: catalog.workflow.versionId,
          version: catalog.workflow.version,
        }
      : undefined,
    toolExecutionMode: catalog.toolExecutionMode ?? 'DIRECT_MCP',
    instructions: catalog.instructions,
    modelRequirement: catalog.modelRequirement,
    webSearch: catalog.webSearch,
    mcpDependencies: catalog.mcpDependencies,
    platformKnowledgeCatalogIds: (catalog.platformKnowledgeCatalogIds ?? []).map(String),
    skillBindings: (catalog.skillBindings ?? []).map((item) => ({
      skillId: String(item.skillId),
      ...(item.revisionId ? { revisionId: String(item.revisionId) } : {}),
    })),
    createdBy: catalog.createdBy?.toString(),
    updatedBy: catalog.updatedBy?.toString(),
    createdAt: catalog.createdAt,
    updatedAt: catalog.updatedAt,
  };
}

function serializeAgent(agent) {
  if (!agent) return undefined;
  return {
    id: agent.id,
    sourceType: agent.sourceType ?? 'PLATFORM_MANAGED',
    author: null,
  };
}

function serializeRepublishResult(result) {
  const { entitlement, agent, dependencyIssues } = result;
  return {
    status: 'REPUBLISHED',
    catalogId: entitlement.catalogId?.toString?.() ?? entitlement.catalogId,
    tenantId: entitlement.tenantId,
    entitlementId: entitlement._id?.toString?.() ?? entitlement._id,
    provisionedAgentId:
      entitlement.provisionedAgentId?.toString?.() ?? entitlement.provisionedAgentId,
    agentId: agent.id,
    updatedAt: agent.updatedAt,
    version: Array.isArray(agent.versions) ? agent.versions.length : undefined,
    versionCreated: true,
    dependencyIssues,
  };
}

function handleError(error, res) {
  if (error instanceof WorkflowError)
    return res.status(error.status).json({ error: error.code, message: error.message });
  if (BusinessSkillError && error instanceof BusinessSkillError) {
    return res.status(error.statusCode).json({ error: error.code, message: error.message });
  }
  if (error instanceof AgentProductError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
      ...(error.details && { details: error.details }),
    });
  }
  if (error?.code === 11000) {
    return res.status(409).json({ error: 'CATALOG_KEY_CONFLICT', message: 'Catalog key exists' });
  }
  if (error?.statusCode === 409 && error?.code === 'AGENT_MODEL_SERVICE_UNAVAILABLE') {
    return res.status(409).json({ error: error.code, message: error.message });
  }
  logger.error('[Agent Products] Platform API failed', error);
  return res
    .status(500)
    .json({ error: 'AGENT_PRODUCT_INTERNAL_ERROR', message: 'Agent product operation failed' });
}

router.get('/catalogs', async (_req, res) => {
  try {
    const catalogs = await getService().listCatalogs();
    res.json({ catalogs: catalogs.map(serializeCatalog) });
  } catch (error) {
    handleError(error, res);
  }
});

router.get(
  '/mcp-inventory',
  requirePlatformCapability(SystemCapabilities.MANAGE_MCP_CATALOG),
  async (req, res) => {
    try {
      // This inventory feeds the official-assistant editor. Never let an
      // intermediary replay an earlier lifecycle/health snapshot after an MCP
      // catalog update; the endpoint remains metadata-only.
      res.set('Cache-Control', 'no-store');
      const catalogs = await getMCPProductService().listCatalogs();
      const products = await Promise.all(
        catalogs.map(async (catalog) => {
          let tools = [];
          let discoveryStatus = 'unavailable';
          if (catalog.status === 'ACTIVE' && catalog.health?.status !== 'UNAVAILABLE') {
            try {
              tools = await readMCPProductTools(catalog, req.user);
              discoveryStatus = tools.length > 0 ? 'ready' : 'unavailable';
            } catch (error) {
              logger.warn('[Agent Products] MCP product metadata unavailable', {
                catalogKey: catalog.key,
                error: error?.message ?? String(error),
              });
            }
          }
          return {
            catalogId: catalog._id.toString(),
            catalogKey: catalog.key,
            name: catalog.name,
            description: catalog.description,
            status: catalog.status,
            healthStatus: catalog.health?.status ?? 'UNKNOWN',
            healthCheckedAt: catalog.health?.checkedAt,
            discoveryStatus,
            tools,
          };
        }),
      );
      return res.json({ products });
    } catch (error) {
      return handleError(error, res);
    }
  },
);

router.post('/catalogs', async (req, res) => {
  try {
    const input = parseCatalogInput(req.body);
    if (input.toolExecutionMode !== 'SKILL_DERIVED')
      throw new AgentProductError('New assistants require skills', 400, 'INVALID_EXECUTION_MODE');
    input.skillBindings = input.skillBindingIds?.length
      ? await getBusinessSkillService().validateBindings(input.skillBindingIds, {
          userId: actorId(req),
          ownershipScope: 'PLATFORM',
        })
      : [];
    delete input.skillBindingIds;
    if (req.body.builtinTools !== undefined)
      input.builtinTools = await require('~/server/services/Workflow').builtins.prepare(
        req,
        req.body.builtinTools,
      );
    const modelCredential =
      input.orchestrationMode === 'workflow'
        ? null
        : await resolveCatalogModelCredential(req, input.modelRequirement);
    if (modelCredential) {
      Object.assign(input, modelCredential);
    }
    if (input.orchestrationMode === 'workflow')
      input.workflow = await createOfficialWorkflowService(mongoose).create(
        { tenantId: req.user.tenantId, userId: actorId(req) },
        input.name,
        input.description,
      );
    const catalog = await getService().createCatalog(input, actorId(req));
    res.status(201).json({ catalog: serializeCatalog(catalog) });
  } catch (error) {
    handleError(error, res);
  }
});

router.get('/catalogs/:catalogId', async (req, res) => {
  try {
    const catalog = await getService().getCatalog(req.params.catalogId);
    res.json({ catalog: serializeCatalog(catalog) });
  } catch (error) {
    handleError(error, res);
  }
});

router.post('/catalogs/:catalogId/start', async (req, res) => {
  try {
    const agent = await prepareOfficialAgentForUser(req.user, req.params.catalogId);
    if (!agent) return res.status(404).json({ error: 'OFFICIAL_AGENT_NOT_FOUND' });
    return res.json({ id: agent.id });
  } catch (error) {
    return handleError(error, res);
  }
});

router.patch('/catalogs/:catalogId', async (req, res) => {
  try {
    const input = parseCatalogInput(req.body, { partial: true });
    if (WORKFLOW_MAINTENANCE && req.body.workflowVersionId !== undefined)
      throw new AgentProductError(WORKFLOW_MAINTENANCE_MESSAGE, 503, WORKFLOW_MAINTENANCE_CODE);
    const existingCatalog = await getService().getCatalog(req.params.catalogId);
    if (req.body.builtinTools !== undefined)
      input.builtinTools = await require('~/server/services/Workflow').builtins.prepare(
        req,
        req.body.builtinTools,
      );
    if (req.body.workflowVersionId !== undefined)
      input.workflow = await createOfficialWorkflowService(mongoose).selectVersion(
        existingCatalog,
        { tenantId: req.user.tenantId, userId: actorId(req) },
        req.body.workflowVersionId,
      );
    if (input.skillBindingIds) {
      const existingIds = (existingCatalog?.skillBindings ?? []).map(({ skillId }) =>
        String(skillId),
      );
      input.skillBindings = await getBusinessSkillService().validateBindings(
        input.skillBindingIds,
        {
          userId: actorId(req),
          ownershipScope: 'PLATFORM',
        },
        { persistedIds: existingIds, persistedBindings: existingCatalog?.skillBindings },
      );
      delete input.skillBindingIds;
    }
    if (input.modelRequirement) {
      const modelChanged =
        existingCatalog.modelRequirement.provider !== input.modelRequirement.provider ||
        existingCatalog.modelRequirement.model !== input.modelRequirement.model;
      const bindingMissing =
        !existingCatalog.modelServiceId ||
        !existingCatalog.modelCredentialOwnerUserId ||
        !existingCatalog.modelCredentialOwnerTenantId;
      if (modelChanged || bindingMissing) {
        const modelCredential = await resolveCatalogModelCredential(req, input.modelRequirement);
        if (modelCredential) {
          Object.assign(input, modelCredential);
        }
      }
    }
    const result = await getService().updateCatalogAndSyncDistributions(
      req.params.catalogId,
      input,
      actorId(req),
    );
    res.json({
      catalog: serializeCatalog(result.catalog),
      synchronization: result.synchronization,
    });
  } catch (error) {
    handleError(error, res);
  }
});

router.delete('/catalogs/:catalogId', async (req, res) => {
  try {
    await getService().deleteCatalog(req.params.catalogId);
    return res.json({ message: 'Agent catalog deleted' });
  } catch (error) {
    return handleError(error, res);
  }
});

router.get('/catalogs/:catalogId/distribution', async (req, res) => {
  try {
    const result = await getService().listDistribution(req.params.catalogId);
    res.json({
      catalog: serializeCatalog(result.catalog),
      tenants: result.tenants,
    });
  } catch (error) {
    handleError(error, res);
  }
});

router.put('/catalogs/:catalogId/entitlements/:tenantId', async (req, res) => {
  try {
    if (!['ACTIVE', 'DISABLED'].includes(req.body?.status)) {
      throw new AgentProductError('Invalid entitlement status', 400, 'INVALID_ENTITLEMENT_STATUS');
    }
    if (req.body.status === 'ACTIVE') {
      const result = await getService().enableEntitlement(
        req.params.catalogId,
        req.params.tenantId,
        actorId(req),
      );
      return res.json({
        entitlement: result.entitlement,
        agent: serializeAgent(result.agent),
        dependencyIssues: result.dependencyIssues,
      });
    }
    const entitlement = await getService().disableEntitlement(
      req.params.catalogId,
      req.params.tenantId,
      actorId(req),
    );
    return res.json({ entitlement, status: 'DISABLED' });
  } catch (error) {
    handleError(error, res);
  }
});

router.delete('/catalogs/:catalogId/entitlements/:tenantId', async (req, res) => {
  try {
    const result = await getService().revokeEntitlement(
      req.params.catalogId,
      req.params.tenantId,
      actorId(req),
    );
    return res.json({
      message: 'Agent distribution revoked',
      entitlementId: result.entitlement._id?.toString?.() ?? result.entitlement._id,
      deletedAgentId: result.deletedAgentId,
    });
  } catch (error) {
    return handleError(error, res);
  }
});

router.post('/catalogs/:catalogId/entitlements/:tenantId/republish', async (req, res) => {
  try {
    const result = await getService().republishEntitlement(
      req.params.catalogId,
      req.params.tenantId,
      actorId(req),
    );
    return res.json(serializeRepublishResult(result));
  } catch (error) {
    return handleError(error, res);
  }
});

module.exports = router;
