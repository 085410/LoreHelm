const express = require('express');
const mongoose = require('mongoose');
const { SystemCapabilities, getTenantId, logger } = require('@lorehelm/data-schemas');
const {
  BusinessSkillError,
  createCapabilityCatalogService,
  createBusinessSkillService,
  createRateWeaveToolAuthorization,
  capabilityCatalogAccess,
  createContextDimensionService,
  checkAccess,
  fingerprintMCPToolContract,
  resolveConfigurableMcpToolsForTenant,
  resolveMCPServiceScopeDescription,
  normalizeMCPToolInputSchema,
} = require('@lorehelm/api');
const { Constants, Permissions, PermissionTypes } = require('@lorehelm/data-provider');
const { requireJwtAuth } = require('~/server/middleware');
const { hasCapability, hasPlatformCapability } = require('~/server/middleware/roles/capabilities');
const { getMCPManager, getMCPServersRegistry } = require('~/config');
const { getMCPPermissionManagementService } = require('~/server/services/MCPPermissionManagement');
const { getRoleByName } = require('~/models');
const {
  createMCPProductToolInventory,
  discoverMCPProductTools,
} = require('~/server/services/AgentProductMCPDiscovery');

const router = express.Router();
let productDistributionService;
const authorizedBundles = createRateWeaveToolAuthorization(mongoose);
const service = createBusinessSkillService(mongoose, {
  authorizedBundles,
  unbindOfficialSkillBindings: async ({ catalogId, skillBindings, actorId }) => {
    const {
      createAgentProductDistributionServiceWired,
    } = require('~/server/services/AgentProductDistribution');
    productDistributionService ??= createAgentProductDistributionServiceWired();
    const result = await productDistributionService.updateCatalogAndSyncDistributions(
      catalogId,
      { skillBindings },
      actorId,
    );
    return { failed: result.synchronization.failed };
  },
});
const dimensionService = createContextDimensionService(mongoose);

function contractFromTool(provider, tool) {
  return {
    providerName: provider.name,
    ...(provider.description ? { providerDescription: provider.description } : {}),
    ...(provider.coverageDescription ? { coverageDescription: provider.coverageDescription } : {}),
    toolName: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
    ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
  };
}

async function resolveTenantCapabilityInventory(access) {
  if (access.toolUser && !access.canUseMCP) return { services: [], tools: [] };
  const service = getMCPPermissionManagementService();
  return await resolveConfigurableMcpToolsForTenant({
    requester: access.requester,
    listManagedServers: (requester, metadataOnly) =>
      service.listServers(requester, metadataOnly, false, false, Boolean(access.toolUser)),
  });
}

async function resolvePlatformCapabilityInventory() {
  const catalogs = await mongoose.models.MCPServiceCatalog.find({ status: 'ACTIVE' })
    .select('name description status health toolInventory semanticMetadata')
    .lean();
  const services = catalogs.map((catalog) => ({
    providerKind: 'PLATFORM_CATALOG',
    providerId: catalog._id.toString(),
    providerName: catalog.name,
    ...(catalog.description ? { providerDescription: catalog.description } : {}),
    sourceType: 'PLATFORM',
    providerStatus: catalog.status,
    discoveryStatus:
      catalog.health?.status === 'UNAVAILABLE' || !catalog.toolInventory ? 'unavailable' : 'ready',
    authoringAvailable: true,
    toolCount: catalog.toolInventory?.tools?.length ?? 0,
  }));
  const tools = catalogs.flatMap((catalog) =>
    (catalog.toolInventory?.tools ?? []).map((tool) => ({
      providerKind: 'PLATFORM_CATALOG',
      providerId: catalog._id.toString(),
      providerStatus: catalog.status,
      sourceType: 'PLATFORM',
      ...contractFromTool(
        {
          name: catalog.name,
          description: catalog.description,
          coverageDescription: resolveMCPServiceScopeDescription(
            catalog.description,
            catalog.semanticMetadata?.scopeDescription,
          ),
        },
        tool,
      ),
    })),
  );
  return { services, tools };
}

const toolInventories = new WeakMap();

async function resolveToolContract(reference, access) {
  if (!mongoose.isObjectIdOrHexString(reference.providerId)) {
    throw new BusinessSkillError('Invalid MCP service id', 400, 'INVALID_ID');
  }
  if (reference.providerKind === 'PLATFORM_CATALOG') {
    if (access.ownershipScope !== 'PLATFORM') {
      throw new BusinessSkillError('Platform MCP service is not editable', 403, 'FORBIDDEN');
    }
    if (!toolInventories.has(access)) {
      toolInventories.set(access, resolvePlatformCapabilityInventory());
    }
    const tool = (await toolInventories.get(access)).tools.find(
      (item) => item.providerId === reference.providerId && item.toolName === reference.toolName,
    );
    if (!tool) {
      throw new BusinessSkillError(
        'Tool is not present in current discovery',
        409,
        'TOOL_NOT_FOUND',
      );
    }
    return {
      providerName: tool.providerName,
      ...(tool.providerDescription ? { providerDescription: tool.providerDescription } : {}),
      ...(tool.coverageDescription ? { coverageDescription: tool.coverageDescription } : {}),
      toolName: tool.toolName,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
      ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
    };
  }
  if (access.ownershipScope !== 'TENANT' || !access.tenantId) {
    throw new BusinessSkillError('Tenant MCP service is not editable', 403, 'FORBIDDEN');
  }
  if (!toolInventories.has(access)) {
    toolInventories.set(access, resolveTenantCapabilityInventory(access));
  }
  const tool = (await toolInventories.get(access)).tools.find(
    (item) => item.providerId === reference.providerId && item.toolName === reference.toolName,
  );
  if (!tool) {
    throw new BusinessSkillError('Tool is not present in current discovery', 409, 'TOOL_NOT_FOUND');
  }
  return {
    providerName: tool.providerName,
    ...(tool.providerDescription ? { providerDescription: tool.providerDescription } : {}),
    ...(tool.coverageDescription ? { coverageDescription: tool.coverageDescription } : {}),
    toolName: tool.toolName,
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
    ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
  };
}

const capabilityService = createCapabilityCatalogService(mongoose, { resolveToolContract });

router.use(requireJwtAuth);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

async function management(req) {
  const [platform, tenant] = await Promise.all([
    hasPlatformCapability(req.user, SystemCapabilities.MANAGE_BUSINESS_SKILL_CATALOG),
    hasCapability(req.user, SystemCapabilities.MANAGE_BUSINESS_SKILLS),
  ]);
  return { platform, tenant };
}

async function actor(req) {
  const access = await management(req);
  const userId = req.user?.id ?? req.user?._id?.toString();
  const scope = req.query.scope;
  if (scope != null && scope !== 'PLATFORM' && scope !== 'TENANT') {
    throw new BusinessSkillError('Invalid Skill scope', 400, 'INVALID_SCOPE');
  }
  if (access.platform && scope !== 'TENANT') return { userId, ownershipScope: 'PLATFORM' };
  if (scope === 'PLATFORM') {
    throw new BusinessSkillError('Platform Skill management is not allowed', 403, 'FORBIDDEN');
  }
  if (access.tenant && req.user?.tenantId) {
    return { userId, ownershipScope: 'TENANT', tenantId: req.user.tenantId };
  }
  throw new BusinessSkillError('Business Skill management is not allowed', 403, 'FORBIDDEN');
}

async function toolActor(req) {
  const access = await actor(req);
  return {
    ...access,
    requester: {
      id: req.user.id,
      role: req.user.role,
      tenantId: req.user.tenantId,
    },
  };
}

async function capabilityActor(req) {
  const access = await planActor(req);
  if (access.ownershipScope === 'PLATFORM') return access;
  const [manageTenantCapabilities, canUseMCP] = await Promise.all([
    hasCapability(req.user, SystemCapabilities.MANAGE_BUSINESS_SKILLS),
    checkAccess({
      req,
      user: req.user,
      permissionType: PermissionTypes.MCP_SERVERS,
      permissions: [Permissions.USE],
      getRoleByName,
    }),
  ]);
  return {
    ...access,
    canUseMCP,
    personalCapabilitiesOnly: !manageTenantCapabilities,
    requester: access.toolUser,
  };
}

async function planActor(req) {
  if (req.query.scope != null && !['PLATFORM', 'TENANT'].includes(req.query.scope)) {
    throw new BusinessSkillError('Invalid Skill scope', 400, 'INVALID_SCOPE');
  }
  if (req.query.scope === 'PLATFORM') return await actor(req);
  if (
    req.query.scope == null &&
    req.query.forPlan !== 'true' &&
    (await hasPlatformCapability(req.user, SystemCapabilities.MANAGE_BUSINESS_SKILL_CATALOG))
  ) {
    return { userId: req.user.id, ownershipScope: 'PLATFORM' };
  }
  const user = req.user;
  if (
    !user?.id ||
    !user.tenantId ||
    getTenantId() !== user.tenantId ||
    !(await checkAccess({
      req,
      user,
      permissionType: PermissionTypes.AGENTS,
      permissions:
        req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE'
          ? [Permissions.USE]
          : [Permissions.USE, Permissions.CREATE],
      getRoleByName,
    }))
  ) {
    throw new BusinessSkillError('Agent Orchestration authoring is not allowed', 403, 'FORBIDDEN');
  }
  return {
    userId: user.id,
    tenantId: user.tenantId,
    ownershipScope: 'TENANT',
    ownPlansOnly: true,
    toolUser: { id: user.id, tenantId: user.tenantId, role: user.role },
  };
}

function serialize(value) {
  if (value == null) return value;
  if (Array.isArray(value)) return value.map(serialize);
  if (value instanceof Date) return value.toISOString();
  if (value?._bsontype === 'ObjectId') return value.toString();
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, serialize(item)]));
  }
  return value;
}

function sendError(error, res) {
  if (error instanceof BusinessSkillError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
      ...(error.details ?? {}),
    });
  }
  if (error?.code === 11000) {
    return res
      .status(409)
      .json({ error: 'SKILL_KEY_CONFLICT', message: 'Skill key already exists' });
  }
  logger.error('[Business Skills] API failed', error);
  return res
    .status(500)
    .json({ error: 'BUSINESS_SKILL_INTERNAL_ERROR', message: 'Skill operation failed' });
}

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    sendError(error, res);
  }
};

router.get(
  '/management',
  handle(async (req, res) => res.json(await management(req))),
);
router.get(
  '/capabilities',
  handle(async (req, res) => {
    const planOptions = req.query.forPlan === 'true';
    const access = planOptions ? await planActor(req) : await capabilityActor(req);
    const capabilities = await capabilityService.list(access, {
      includeDisabled: !planOptions && req.query.includeDisabled === 'true',
    });
    const allowedBundles =
      planOptions && access.toolUser
        ? await authorizedBundles(
            access.toolUser,
            await mongoose.models.CapabilityToolMapping.find({
              ownershipScope: 'TENANT',
              tenantId: access.tenantId,
              status: 'ACTIVE',
              capabilityKey: {
                $in: capabilities
                  .filter((item) => item.kind === 'TOOL_BUNDLE')
                  .map(({ key }) => key),
              },
            })
              .select('providerKind providerId toolName capabilityKey')
              .lean(),
          )
        : undefined;
    res.json({
      capabilities: serialize(
        capabilities
          .filter(
            (item) =>
              !allowedBundles || item.kind !== 'TOOL_BUNDLE' || allowedBundles.has(item.key),
          )
          .map((capability) => ({
            ...capability,
            canEdit:
              !planOptions &&
              capability.canEdit !== false &&
              capability.ownershipScope === access.ownershipScope &&
              (access.ownershipScope === 'PLATFORM' || capability.tenantId === access.tenantId),
          })),
      ),
    });
  }),
);
router.post(
  '/capabilities',
  handle(async (req, res) => {
    const created = await capabilityService.create(req.body ?? {}, await capabilityActor(req));
    res.status(201).json(serialize({ ...created, canEdit: true }));
  }),
);
router.patch(
  '/capabilities/:capabilityId',
  handle(async (req, res) =>
    res.json(
      serialize(
        await capabilityService.update(
          req.params.capabilityId,
          req.body ?? {},
          await capabilityActor(req),
        ),
      ),
    ),
  ),
);
router.post(
  '/capabilities/:capabilityId/status',
  handle(async (req, res) => {
    const status = req.body?.status;
    const version = Number(req.body?.version);
    if (!['ACTIVE', 'DISABLED'].includes(status) || !Number.isInteger(version)) {
      throw new BusinessSkillError('Invalid capability status update', 400, 'INVALID_STATUS');
    }
    res.json(
      serialize(
        await capabilityService.setStatus(
          req.params.capabilityId,
          status,
          version,
          await capabilityActor(req),
        ),
      ),
    );
  }),
);
router.delete(
  '/capabilities/:capabilityId',
  handle(async (req, res) => {
    const version = Number(req.query.version);
    if (!Number.isInteger(version)) {
      throw new BusinessSkillError('Capability version is required', 400, 'VERSION_REQUIRED');
    }
    res.json(
      await capabilityService.remove(req.params.capabilityId, version, await capabilityActor(req)),
    );
  }),
);
router.get(
  '/capabilities/:capabilityId/usage',
  handle(async (req, res) =>
    res.json(await capabilityService.usage(req.params.capabilityId, await capabilityActor(req))),
  ),
);
router.get(
  '/capabilities/:capabilityKey/mappings',
  handle(async (req, res) =>
    res.json({
      mappings: serialize(
        await capabilityService.listMappings(req.params.capabilityKey, await capabilityActor(req)),
      ),
    }),
  ),
);
router.post(
  '/capabilities/:capabilityKey/mappings',
  handle(async (req, res) => {
    const body = req.body ?? {};
    const items = Array.isArray(body.mappings) ? body.mappings : [body];
    const created = await capabilityService.addMappings(
      req.params.capabilityKey,
      items,
      await capabilityActor(req),
    );
    res
      .status(201)
      .json(
        Array.isArray(body.mappings) ? { mappings: serialize(created) } : serialize(created[0]),
      );
  }),
);
router.patch(
  '/capability-mappings/:mappingId',
  handle(async (req, res) =>
    res.json(
      serialize(
        await capabilityService.updateMapping(
          req.params.mappingId,
          req.body ?? {},
          await capabilityActor(req),
        ),
      ),
    ),
  ),
);
router.delete(
  '/capability-mappings/:mappingId',
  handle(async (req, res) => {
    const version = Number(req.query.version);
    if (!Number.isInteger(version)) {
      throw new BusinessSkillError('Mapping version is required', 400, 'VERSION_REQUIRED');
    }
    res.json(
      await capabilityService.removeMapping(
        req.params.mappingId,
        version,
        await capabilityActor(req),
      ),
    );
  }),
);
router.get(
  '/capability-tools',
  handle(async (req, res) => {
    const access = await capabilityActor(req);
    const inventory =
      access.ownershipScope === 'PLATFORM'
        ? await resolvePlatformCapabilityInventory()
        : await resolveTenantCapabilityInventory(access);
    const tools = inventory.tools.map((tool) => {
      const contract = {
        providerName: tool.providerName,
        ...(tool.providerDescription ? { providerDescription: tool.providerDescription } : {}),
        ...(tool.coverageDescription ? { coverageDescription: tool.coverageDescription } : {}),
        toolName: tool.toolName,
        ...(tool.description ? { description: tool.description } : {}),
        inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
        ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
      };
      return {
        ...tool,
        currentFingerprint: fingerprintMCPToolContract(contract, {
          providerKind: tool.providerKind,
          providerId: tool.providerId,
        }),
      };
    });
    const identities = tools.map((tool) => ({
      providerKind: tool.providerKind,
      providerId: new mongoose.Types.ObjectId(tool.providerId),
      toolName: tool.toolName,
    }));
    const visibleKeys = access.toolUser
      ? await mongoose.models.CapabilityCatalog.distinct('key', {
          ownershipScope: 'TENANT',
          tenantId: access.tenantId,
          ...capabilityCatalogAccess(access),
        })
      : undefined;
    const mapped = identities.length
      ? await mongoose.models.CapabilityToolMapping.find({
          $or: identities,
          ...(visibleKeys ? { capabilityKey: { $in: visibleKeys } } : {}),
          ...(access.ownershipScope === 'PLATFORM'
            ? { ownershipScope: 'PLATFORM', tenantId: { $exists: false } }
            : { ownershipScope: 'TENANT', tenantId: access.tenantId }),
        })
          .select('providerKind providerId toolName capabilityKey')
          .lean()
      : [];
    res.json({
      services: serialize(inventory.services),
      tools: serialize(
        tools.map((tool) => ({
          ...tool,
          mappedCapabilityKeys: mapped
            .filter(
              (item) =>
                item.providerKind === tool.providerKind &&
                item.providerId.toString() === tool.providerId &&
                item.toolName === tool.toolName,
            )
            .map((item) => item.capabilityKey),
        })),
      ),
    });
  }),
);
router.post(
  '/capability-tools/sync',
  handle(async (req, res) => {
    const access = await toolActor(req);
    const providerId = req.body?.providerId;
    if (!mongoose.isObjectIdOrHexString(providerId)) {
      throw new BusinessSkillError('Invalid MCP service id', 400, 'INVALID_ID');
    }
    let reference;
    let discovered;
    if (access.ownershipScope === 'PLATFORM') {
      const catalog = await mongoose.models.MCPServiceCatalog.findOne({
        _id: providerId,
        status: 'ACTIVE',
      });
      if (!catalog)
        throw new BusinessSkillError('Active MCP service not found', 404, 'MCP_NOT_FOUND');
      discovered = await discoverMCPProductTools(catalog, req.user);
      catalog.toolInventory = createMCPProductToolInventory(
        await getMCPServersRegistry().decodePlatformTemplate(catalog.connectionTemplate),
        discovered,
      );
      catalog.updatedBy = new mongoose.Types.ObjectId(access.userId);
      await catalog.save();
      reference = { providerKind: 'PLATFORM_CATALOG', providerId };
      discovered = discovered.map((tool) =>
        contractFromTool(
          {
            name: catalog.name,
            description: catalog.description,
            coverageDescription: resolveMCPServiceScopeDescription(
              catalog.description,
              catalog.semanticMetadata?.scopeDescription,
            ),
          },
          tool,
        ),
      );
    } else {
      const visibleService = (await resolveTenantCapabilityInventory(access)).services.find(
        (service) =>
          service.providerId === providerId &&
          service.providerStatus === 'ACTIVE' &&
          service.authoringAvailable,
      );
      const server = visibleService
        ? await mongoose.models.MCPServer.findOne({
            _id: providerId,
            tenantId: access.tenantId,
            status: 'ACTIVE',
          })
        : null;
      if (!server)
        throw new BusinessSkillError('Active MCP service not found', 404, 'MCP_NOT_FOUND');
      const serverConfig = await getMCPServersRegistry().getTenantServerConfigById(
        server._id.toString(),
        server.serverName,
      );
      if (!serverConfig)
        throw new BusinessSkillError(
          'MCP configuration is unavailable',
          409,
          'MCP_CONFIG_UNAVAILABLE',
        );
      const result = await getMCPManager().discoverServerTools({
        requireComplete: true,
        serverName: server.serverName,
        user: req.user,
        configServers: { [server.serverName]: serverConfig },
      });
      if (result.tools === null)
        throw new BusinessSkillError(
          'MCP inventory could not be read completely',
          409,
          'MCP_INVENTORY_INCOMPLETE',
        );
      const names = new Set();
      const contracts = [];
      for (const tool of result.tools ?? []) {
        if (
          typeof tool?.name !== 'string' ||
          !tool.name ||
          tool.name.includes(Constants.mcp_delimiter) ||
          names.has(tool.name)
        )
          continue;
        names.add(tool.name);
        contracts.push({
          name: tool.name,
          description: typeof tool.description === 'string' ? tool.description : '',
          inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
          ...(tool.outputSchema !== undefined
            ? { outputSchema: normalizeMCPToolInputSchema(tool.outputSchema) }
            : {}),
        });
      }
      await mongoose.models.MCPServer.updateOne(
        { _id: server._id, tenantId: access.tenantId, status: 'ACTIVE' },
        { $set: { 'config.toolContracts': contracts } },
      );
      await getMCPServersRegistry().invalidateServerDiscoveryCache(server.serverName);
      reference = { providerKind: 'MCP_SERVER', providerId };
      discovered = contracts.map((tool) =>
        contractFromTool(
          {
            name: server.config?.title || server.serverName,
            description: server.config?.description,
            coverageDescription: resolveMCPServiceScopeDescription(
              server.config?.description,
              server.semanticMetadata?.scopeDescription,
            ),
          },
          tool,
        ),
      );
    }
    const result = await capabilityService.reconcileProvider(reference, access, discovered);
    res.json(result);
  }),
);
router.get(
  '/context-dimensions',
  handle(async (req, res) => {
    const dimensions = await dimensionService.list(
      req.query.forPlan === 'true' ? await planActor(req) : await actor(req),
    );
    res.json({ dimensions: serialize(dimensions) });
  }),
);
router.post(
  '/context-dimensions',
  handle(async (req, res) =>
    res
      .status(201)
      .json(serialize(await dimensionService.create(req.body ?? {}, await actor(req)))),
  ),
);
router.patch(
  '/context-dimensions/:dimensionId',
  handle(async (req, res) =>
    res.json(
      serialize(
        await dimensionService.update(req.params.dimensionId, req.body ?? {}, await actor(req)),
      ),
    ),
  ),
);
router.post(
  '/context-dimensions/:dimensionId/disable',
  handle(async (req, res) =>
    res.json(serialize(await dimensionService.disable(req.params.dimensionId, await actor(req)))),
  ),
);
router.get(
  '/',
  handle(async (req, res) => {
    const access = await planActor(req);
    const skills = await service.list(access, {
      bindableOnly: req.query.bindable === 'true',
    });
    res.json({ skills: serialize(skills) });
  }),
);
router.get(
  '/bindings',
  handle(async (req, res) => {
    const ids = typeof req.query.ids === 'string' && req.query.ids ? req.query.ids.split(',') : [];
    if (ids.length > 100 || ids.some((id) => !mongoose.isObjectIdOrHexString(id))) {
      throw new BusinessSkillError('Invalid Skill binding ids', 400, 'INVALID_BINDING_IDS');
    }
    const skills = await service.resolveBindingSummaries(ids, await planActor(req));
    res.json({ skills: serialize(skills) });
  }),
);
router.get(
  '/:id',
  handle(async (req, res) =>
    res.json(serialize(await service.get(req.params.id, await planActor(req)))),
  ),
);
router.post(
  '/',
  handle(async (req, res) =>
    res.status(201).json(serialize(await service.create(req.body ?? {}, await planActor(req)))),
  ),
);
router.patch(
  '/:id',
  handle(async (req, res) =>
    res.json(serialize(await service.update(req.params.id, req.body ?? {}, await planActor(req)))),
  ),
);
router.post(
  '/:id/publish',
  handle(async (req, res) =>
    res.json(serialize(await service.publish(req.params.id, await planActor(req)))),
  ),
);
router.post(
  '/:id/disable',
  handle(async (req, res) =>
    res.json(serialize(await service.disable(req.params.id, await planActor(req)))),
  ),
);
router.post(
  '/:id/enable',
  handle(async (req, res) =>
    res.json(serialize(await service.enable(req.params.id, await planActor(req)))),
  ),
);
router.delete(
  '/:id/draft',
  handle(async (req, res) =>
    res.json(serialize(await service.discardDraft(req.params.id, await planActor(req)))),
  ),
);
router.delete(
  '/:id',
  handle(async (req, res) =>
    res.json(serialize(await service.deleteSkill(req.params.id, await planActor(req)))),
  ),
);

module.exports = router;
