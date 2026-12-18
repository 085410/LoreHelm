const { reconcileMCPInventory, publishMCPInventoryChange } = require('@lorehelm/api');
const { tenantStorage, logger } = require('@lorehelm/data-schemas');
const {
  normalizeMCPServiceComparisonName,
  normalizeMCPServiceDisplayName,
} = require('@lorehelm/data-provider');
const {
  MCPServiceNameConflictCodes,
  MCPServiceNameConflictError,
  assertMCPServiceCatalogNameAvailable,
  assertTenantMCPServiceNameAvailable,
  parseMCPServiceCatalogKey,
  isMCPNameKeyDuplicateError,
} = require('@lorehelm/api');
const { getMCPManager, getMCPServersRegistry } = require('~/config');
const { tenantRepository } = require('~/server/services/TenantBootstrap');
const {
  createAgentProductDistributionServiceWired,
} = require('~/server/services/AgentProductDistribution');
const db = require('~/models');

class MCPProductError extends Error {
  constructor(message, statusCode = 400, code = 'MCP_PRODUCT_ERROR', details) {
    super(message);
    this.name = 'MCPProductError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function objectId(value) {
  return value?._id?.toString?.() ?? value?.toString?.() ?? String(value ?? '');
}

function createMCPProductDistributionService({
  models = db,
  repository = tenantRepository,
  registry = getMCPServersRegistry(),
  disconnectRuntime = (serverName) => getMCPManager().disconnectServerConnections(serverName),
  refreshDependentAgents = (catalogKey, tenantId, actorId) =>
    createAgentProductDistributionServiceWired().refreshTenantAgentsForMcpCatalog(
      catalogKey,
      tenantId,
      actorId,
    ),
  runInTenant = (tenantId, actorId, fn) => {
    const current = tenantStorage.getStore() ?? {};
    return tenantStorage.run({ ...current, tenantId, userId: actorId }, fn);
  },
} = {}) {
  function hasAdminCredential(template, existingTemplate) {
    const apiKey = template?.apiKey;
    if (apiKey?.source !== 'admin') return true;
    const existing = existingTemplate?.apiKey;
    if (apiKey.credential_source === 'OAUTH2_CLIENT_CREDENTIALS') {
      return Boolean(
        apiKey.client_credentials?.client_secret ||
          (existing?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
            existing.client_credentials?.client_secret),
      );
    }
    return Boolean(
      apiKey.key ||
        (existing?.source === 'admin' &&
          existing.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' &&
          (apiKey.authorization_type === 'basic') === (existing.authorization_type === 'basic') &&
          existing.key),
    );
  }

  async function getCatalog(catalogId) {
    const catalog = await models.findMCPServiceCatalogById(catalogId);
    if (!catalog) throw new MCPProductError('MCP catalog not found', 404, 'CATALOG_NOT_FOUND');
    return catalog;
  }

  async function createCatalog(input, actorId) {
    const key = parseMCPServiceCatalogKey(input.key);
    if (!hasAdminCredential(input.connectionTemplate)) {
      throw new MCPProductError(
        'Platform API key secret is required when creating a catalog',
        400,
        'PLATFORM_API_KEY_REQUIRED',
      );
    }
    const name = normalizeMCPServiceDisplayName(input.name);
    await assertMCPServiceCatalogNameAvailable(models, name);
    const connectionTemplate = await registry.encodePlatformTemplate({
      ...input.connectionTemplate,
      title: key.replaceAll('.', '-'),
    });
    try {
      return await models.createMCPServiceCatalog({
        ...input,
        name,
        key,
        connectionTemplate,
        actorId,
      });
    } catch (error) {
      if (isMCPNameKeyDuplicateError(error)) {
        throw new MCPServiceNameConflictError(MCPServiceNameConflictCodes.CATALOG);
      }
      throw error;
    }
  }

  async function replaceProvisionedNameKey(catalog, entitlement, server, expectedName, nextName) {
    return await runInTenant(entitlement.tenantId, objectId(entitlement.updatedBy), async () => {
      return await models.replaceMCPServerDisplayNameKey({
        serverId: server._id,
        serverName: server.serverName,
        tenantId: entitlement.tenantId,
        catalogId: catalog._id,
        entitlementId: entitlement._id,
        expectedDisplayNameKey: normalizeMCPServiceComparisonName(expectedName),
        nextDisplayNameKey: nextName ? normalizeMCPServiceComparisonName(nextName) : undefined,
      });
    });
  }

  async function rollbackProvisionedNameKeys(catalog, staged, previousName, nextName) {
    for (const { entitlement, server } of staged) {
      try {
        await replaceProvisionedNameKey(catalog, entitlement, server, nextName, previousName);
      } catch (error) {
        logger.error('[MCP Product Distribution] Name-key rollback failed', {
          catalogId: objectId(catalog._id),
          tenantId: entitlement.tenantId,
          serverId: objectId(server._id),
          error: error?.code ?? error?.message ?? 'UNKNOWN_ERROR',
        });
      }
    }
  }

  async function stageCatalogNameChange(catalog, nextName) {
    const entitlements = await models.listTenantMCPEntitlementsByCatalog(catalog._id);
    const targets = [];
    for (const entitlement of entitlements) {
      if (!entitlement.provisionedServerId) continue;
      const server = await validateProvisionedServer(entitlement, catalog);
      await runInTenant(entitlement.tenantId, objectId(entitlement.updatedBy), async () => {
        await assertTenantMCPServiceNameAvailable(models, nextName, objectId(server._id));
      });
      targets.push({ entitlement, server });
    }

    const staged = [];
    try {
      for (const target of targets) {
        const updated = await replaceProvisionedNameKey(
          catalog,
          target.entitlement,
          target.server,
          catalog.name,
          nextName,
        );
        if (!updated) {
          throw new MCPProductError(
            'MCP distribution changed during catalog rename',
            409,
            'ENTITLEMENT_CONFLICT',
          );
        }
        staged.push(target);
      }
      return staged;
    } catch (error) {
      await rollbackProvisionedNameKeys(catalog, staged, catalog.name, nextName);
      if (isMCPNameKeyDuplicateError(error)) {
        throw new MCPServiceNameConflictError(MCPServiceNameConflictCodes.TENANT);
      }
      throw error;
    }
  }

  async function updateCatalog(catalogId, input, actorId) {
    if (input.key !== undefined) {
      throw new MCPProductError('Catalog key is immutable', 400, 'KEY_IMMUTABLE');
    }
    const current = await getCatalog(catalogId);
    const nextName =
      input.name === undefined ? undefined : normalizeMCPServiceDisplayName(input.name);
    const updates = {
      ...input,
      ...(nextName !== undefined && { name: nextName }),
      actorId,
    };
    const nameChanged =
      nextName !== undefined &&
      normalizeMCPServiceComparisonName(nextName) !==
        normalizeMCPServiceComparisonName(current.name);
    const activating = input.status === 'ACTIVE' && current.status !== 'ACTIVE';
    const authoritativeName = nextName ?? current.name;
    if (nameChanged || activating) {
      await assertMCPServiceCatalogNameAvailable(models, authoritativeName, objectId(current._id));
      updates.nameKey = normalizeMCPServiceComparisonName(authoritativeName);
    }
    if (input.connectionTemplate) {
      if (!hasAdminCredential(input.connectionTemplate, current.connectionTemplate)) {
        throw new MCPProductError(
          'Platform API key secret is required when enabling API key authentication',
          400,
          'PLATFORM_API_KEY_REQUIRED',
        );
      }
      updates.connectionTemplate = await registry.encodePlatformTemplate(
        {
          ...input.connectionTemplate,
          title: current.connectionTemplate?.title ?? current.key.replaceAll('.', '-'),
        },
        current.connectionTemplate,
      );
      updates.health = {
        status: 'UNKNOWN',
        checkedAt: new Date(),
        reasonCode: 'CONNECTION_CHANGED',
      };
    }
    const staged =
      nameChanged || activating ? await stageCatalogNameChange(current, authoritativeName) : [];
    let updated;
    try {
      updated = await models.updateMCPServiceCatalog(catalogId, updates);
    } catch (error) {
      if (nameChanged) {
        await rollbackProvisionedNameKeys(current, staged, current.name, authoritativeName);
      }
      if (isMCPNameKeyDuplicateError(error)) {
        throw new MCPServiceNameConflictError(MCPServiceNameConflictCodes.CATALOG);
      }
      throw error;
    }
    if (!updated) {
      if (nameChanged) {
        await rollbackProvisionedNameKeys(current, staged, current.name, authoritativeName);
      }
      throw new MCPProductError('MCP catalog not found', 404, 'CATALOG_NOT_FOUND');
    }
    if (!input.connectionTemplate) {
      return {
        catalog: updated,
        distributionSync: { updatedTenants: [], failedTenants: [] },
      };
    }

    const logicalTemplate = await registry.decodePlatformTemplate(updated.connectionTemplate);
    if (
      updated.connectionTemplate?.apiKey?.source === 'admin' &&
      updated.connectionTemplate.apiKey.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' &&
      updated.connectionTemplate.apiKey.key &&
      !logicalTemplate.apiKey?.key
    ) {
      throw new MCPProductError(
        'Platform credential could not be prepared for tenant distribution',
        500,
        'PLATFORM_CREDENTIAL_DECRYPTION_FAILED',
      );
    }
    if (
      updated.connectionTemplate?.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      updated.connectionTemplate.apiKey.client_credentials?.client_secret &&
      !logicalTemplate.apiKey?.client_credentials?.client_secret
    ) {
      throw new MCPProductError(
        'Platform client secret could not be prepared for tenant distribution',
        500,
        'PLATFORM_CREDENTIAL_DECRYPTION_FAILED',
      );
    }
    if (updated.connectionTemplate?.oauth?.client_secret && !logicalTemplate.oauth?.client_secret) {
      throw new MCPProductError(
        'Platform OAuth credential could not be prepared for tenant distribution',
        500,
        'PLATFORM_CREDENTIAL_DECRYPTION_FAILED',
      );
    }

    const entitlements = await models.listTenantMCPEntitlementsByCatalog(updated._id);
    const distributionSync = { updatedTenants: [], failedTenants: [] };
    for (const entitlement of entitlements) {
      if (!entitlement.provisionedServerId) continue;
      try {
        const server = await validateProvisionedServer(entitlement, updated);
        await runInTenant(entitlement.tenantId, actorId, async () => {
          await registry.updatePlatformManagedServer(server.serverName, logicalTemplate, {
            serverId: objectId(server._id),
            tenantId: entitlement.tenantId,
            catalogId: objectId(updated._id),
            entitlementId: objectId(entitlement._id),
          });
          await disconnectRuntime(server.serverName);
        });
        await refreshDependentAgents(updated.key, entitlement.tenantId, actorId);
        distributionSync.updatedTenants.push(entitlement.tenantId);
      } catch (error) {
        distributionSync.failedTenants.push(entitlement.tenantId);
        logger.error('[MCP Product Distribution] Platform catalog sync failed', {
          catalogId: objectId(updated._id),
          tenantId: entitlement.tenantId,
          entitlementId: objectId(entitlement._id),
          error: error?.code ?? error?.message ?? 'UNKNOWN_ERROR',
        });
      }
    }
    return { catalog: updated, distributionSync };
  }

  /** Stores the platform-owned Builder inventory without touching tenant runtime instances. */
  async function updateCatalogToolInventory(catalogId, toolInventory, actorId) {
    await getCatalog(catalogId);
    const updated = await models.updateMCPServiceCatalog(catalogId, {
      toolInventory,
      actorId,
    });
    if (!updated) throw new MCPProductError('MCP catalog not found', 404, 'CATALOG_NOT_FOUND');
    await reconcileMCPInventory('PLATFORM_CATALOG', catalogId, toolInventory.tools);
    await publishMCPInventoryChange('PLATFORM_CATALOG', undefined, catalogId);
    return updated;
  }

  /** Persists the latest bounded connection outcome without changing lifecycle or distribution. */
  async function updateCatalogHealth(catalogId, health, actorId) {
    await getCatalog(catalogId);
    const updated = await models.updateMCPServiceCatalog(catalogId, { health, actorId });
    if (!updated) throw new MCPProductError('MCP catalog not found', 404, 'CATALOG_NOT_FOUND');
    return updated;
  }

  async function deleteCatalog(catalogId) {
    const catalog = await getCatalog(catalogId);
    const [entitlements, provisionedServers, agentCatalogDependencies] = await Promise.all([
      models.listTenantMCPEntitlementsByCatalog(catalog._id),
      models.countMCPServersByCatalog(catalog._id),
      models.countAgentCatalogDependenciesByMCPKey(catalog.key),
    ]);
    if (entitlements.length > 0 || provisionedServers > 0 || agentCatalogDependencies > 0) {
      throw new MCPProductError(
        'MCP catalog is still distributed or referenced by an Agent catalog',
        409,
        'RESOURCE_IN_USE',
        {
          tenantEntitlements: entitlements.length,
          provisionedServers,
          agentCatalogDependencies,
        },
      );
    }
    const deleted = await models.deleteMCPServiceCatalog(catalogId);
    if (!deleted) throw new MCPProductError('MCP catalog not found', 404, 'CATALOG_NOT_FOUND');
    return deleted;
  }

  async function validateProvisionedServer(entitlement, catalog) {
    if (!entitlement.provisionedServerId) return null;
    return await runInTenant(entitlement.tenantId, objectId(entitlement.updatedBy), async () => {
      const server = await models.findMCPServerByObjectId(entitlement.provisionedServerId);
      if (!server) {
        throw new MCPProductError(
          'Provisioned MCP server is missing',
          409,
          'PROVISIONED_SERVER_MISSING',
        );
      }
      if (
        server.tenantId !== entitlement.tenantId ||
        (server.sourceType ?? 'TENANT_MANAGED') !== 'PLATFORM_MANAGED' ||
        objectId(server.catalogId) !== objectId(catalog._id) ||
        objectId(server.entitlementId) !== objectId(entitlement._id)
      ) {
        throw new MCPProductError(
          'Provisioned MCP server provenance mismatch',
          409,
          'PROVISIONED_SERVER_MISMATCH',
        );
      }
      return server;
    });
  }

  async function enableEntitlement(catalogId, tenantId, actorId) {
    const catalog = await getCatalog(catalogId);
    if (catalog.status !== 'ACTIVE') {
      throw new MCPProductError(
        'Disabled MCP catalog cannot be provisioned',
        409,
        'CATALOG_DISABLED',
      );
    }
    const tenant = await repository.findActiveByCanonicalId(tenantId);
    if (!tenant) throw new MCPProductError('Active tenant not found', 404, 'TENANT_NOT_ACTIVE');

    const existingEntitlement = await models.findTenantMCPEntitlement({
      tenantId: tenant._id,
      catalogId: catalog._id,
    });
    let existingServer = null;
    if (existingEntitlement?.provisionedServerId) {
      existingServer = await validateProvisionedServer(existingEntitlement, catalog);
    }
    await runInTenant(tenant._id, actorId, async () => {
      await assertTenantMCPServiceNameAvailable(
        models,
        catalog.name,
        existingServer ? objectId(existingServer._id) : undefined,
      );
    });

    let entitlement = await models.getOrCreateDisabledTenantMCPEntitlement({
      tenantId: tenant._id,
      catalogId: catalog._id,
      actorId,
    });

    try {
      let server = await validateProvisionedServer(entitlement, catalog);
      if (!server) {
        server = await runInTenant(tenant._id, actorId, async () => {
          const recovered = await models.findMCPServerByEntitlementId(entitlement._id);
          if (recovered) {
            if (
              recovered.tenantId !== tenant._id ||
              (recovered.sourceType ?? 'TENANT_MANAGED') !== 'PLATFORM_MANAGED' ||
              objectId(recovered.catalogId) !== objectId(catalog._id)
            ) {
              throw new MCPProductError(
                'Recovered MCP server provenance mismatch',
                409,
                'PROVISIONED_SERVER_MISMATCH',
              );
            }
            return recovered;
          }

          const logicalTemplate = await registry.decodePlatformTemplate(catalog.connectionTemplate);
          if (logicalTemplate.obo != null) {
            throw new MCPProductError(
              'OBO is unsupported for platform-managed MCP servers',
              400,
              'PLATFORM_OBO_UNSUPPORTED',
            );
          }
          const result = await registry.provisionPlatformServer(
            logicalTemplate,
            catalog.name,
            objectId(catalog._id),
            objectId(entitlement._id),
          );
          const created = await models.findMCPServerByObjectId(result.config.dbId);
          if (!created) {
            throw new MCPProductError(
              'Provisioned MCP server could not be resolved',
              500,
              'PROVISION_RESOLUTION_FAILED',
            );
          }
          return created;
        });

        entitlement = await models.setTenantMCPEntitlementServer({
          entitlementId: entitlement._id,
          tenantId: tenant._id,
          catalogId: catalog._id,
          serverId: server._id,
          actorId,
        });
        if (!entitlement) {
          throw new MCPProductError(
            'Entitlement changed during provisioning',
            409,
            'ENTITLEMENT_CONFLICT',
          );
        }
      } else {
        const nameKeyServer = await replaceProvisionedNameKey(
          catalog,
          entitlement,
          server,
          catalog.name,
          catalog.name,
        );
        if (!nameKeyServer) {
          throw new MCPProductError(
            'Provisioned MCP server changed during activation',
            409,
            'ENTITLEMENT_CONFLICT',
          );
        }
      }

      const latestCatalog = await getCatalog(catalogId);
      if (latestCatalog.status !== 'ACTIVE') {
        throw new MCPProductError(
          'MCP catalog was disabled during provisioning',
          409,
          'CATALOG_DISABLED',
        );
      }
      const active = await models.setTenantMCPEntitlementStatus({
        entitlementId: entitlement._id,
        tenantId: tenant._id,
        catalogId: catalog._id,
        status: 'ACTIVE',
        actorId,
        requireProvisioned: true,
      });
      if (!active) {
        throw new MCPProductError(
          'Entitlement could not be activated',
          409,
          'ENTITLEMENT_CONFLICT',
        );
      }
      await refreshDependentAgents(catalog.key, tenant._id, actorId);
      return { entitlement: active, server };
    } catch (error) {
      const latest = await models.findTenantMCPEntitlement({
        tenantId: tenant._id,
        catalogId: catalog._id,
      });
      // A concurrent enable may already have completed successfully. Never let
      // the losing request disable that valid ACTIVE entitlement.
      if (latest?.status !== 'ACTIVE') {
        await models.setTenantMCPEntitlementStatus({
          entitlementId: entitlement._id,
          tenantId: tenant._id,
          catalogId: catalog._id,
          status: 'DISABLED',
          actorId,
        });
      }
      if (
        !existingEntitlement &&
        !latest?.provisionedServerId &&
        (error instanceof MCPServiceNameConflictError || isMCPNameKeyDuplicateError(error))
      ) {
        await models.deleteTenantMCPEntitlement({
          entitlementId: entitlement._id,
          tenantId: tenant._id,
          catalogId: catalog._id,
        });
      }
      if (isMCPNameKeyDuplicateError(error)) {
        throw new MCPServiceNameConflictError(MCPServiceNameConflictCodes.TENANT);
      }
      throw error;
    }
  }

  async function disableEntitlement(catalogId, tenantId, actorId) {
    const catalog = await getCatalog(catalogId);
    const entitlement = await models.findTenantMCPEntitlement({ tenantId, catalogId: catalog._id });
    if (!entitlement) return null;
    const server = entitlement.provisionedServerId
      ? await validateProvisionedServer(entitlement, catalog)
      : null;
    const disabled = await models.setTenantMCPEntitlementStatus({
      entitlementId: entitlement._id,
      tenantId,
      catalogId: catalog._id,
      status: 'DISABLED',
      actorId,
    });
    if (disabled) {
      if (server) {
        await runInTenant(tenantId, actorId, async () => {
          await disconnectRuntime(server.serverName);
        });
      }
      await refreshDependentAgents(catalog.key, tenantId, actorId);
    }
    return disabled;
  }

  async function revokeEntitlement(catalogId, tenantId, actorId) {
    const catalog = await getCatalog(catalogId);
    const tenant = await repository.findByCanonicalId(tenantId);
    if (!tenant) throw new MCPProductError('Tenant not found', 404, 'TENANT_NOT_FOUND');

    const entitlement = await models.findTenantMCPEntitlement({
      tenantId: tenant._id,
      catalogId: catalog._id,
    });
    if (!entitlement) {
      throw new MCPProductError(
        'MCP distribution is not assigned to this tenant',
        404,
        'ENTITLEMENT_NOT_FOUND',
      );
    }

    let deletedServerId;
    if (entitlement.provisionedServerId) {
      let server;
      try {
        server = await validateProvisionedServer(entitlement, catalog);
      } catch (error) {
        if (!(error instanceof MCPProductError) || error.code !== 'PROVISIONED_SERVER_MISSING') {
          throw error;
        }
        const recovered = await runInTenant(tenant._id, actorId, () =>
          models.findMCPServerByEntitlementId(entitlement._id),
        );
        if (recovered) {
          throw new MCPProductError(
            'Provisioned MCP server provenance mismatch',
            409,
            'PROVISIONED_SERVER_MISMATCH',
          );
        }
      }

      if (server) {
        deletedServerId = objectId(server._id);
        await runInTenant(tenant._id, actorId, async () => {
          await disconnectRuntime(server.serverName);
          try {
            await registry.removePlatformManagedServer(server.serverName, {
              serverId: objectId(server._id),
              tenantId: tenant._id,
              catalogId: objectId(catalog._id),
              entitlementId: objectId(entitlement._id),
            });
          } catch (error) {
            if (error?.message === 'PLATFORM_MANAGED_MCP_PROVENANCE_MISMATCH') {
              throw new MCPProductError(
                'Provisioned MCP server provenance mismatch',
                409,
                'PROVISIONED_SERVER_MISMATCH',
              );
            }
            throw error;
          }
        });
      }
    } else {
      const recovered = await runInTenant(tenant._id, actorId, () =>
        models.findMCPServerByEntitlementId(entitlement._id),
      );
      if (recovered) {
        throw new MCPProductError(
          'Provisioned MCP server provenance mismatch',
          409,
          'PROVISIONED_SERVER_MISMATCH',
        );
      }
    }

    const deletedEntitlement = await models.deleteTenantMCPEntitlement({
      entitlementId: entitlement._id,
      tenantId: tenant._id,
      catalogId: catalog._id,
      ...(entitlement.provisionedServerId && {
        provisionedServerId: entitlement.provisionedServerId,
      }),
    });
    if (!deletedEntitlement) {
      throw new MCPProductError(
        'MCP distribution changed during revocation',
        409,
        'ENTITLEMENT_CONFLICT',
      );
    }

    logger.info('[MCP Product Distribution] Tenant distribution revoked', {
      catalogId: objectId(catalog._id),
      tenantId: tenant._id,
      entitlementId: objectId(entitlement._id),
      deletedServerId,
      actorId,
    });
    await refreshDependentAgents(catalog.key, tenant._id, actorId);
    return { entitlement: deletedEntitlement, deletedServerId };
  }

  async function listDistribution(catalogId) {
    const catalog = await getCatalog(catalogId);
    const [tenants, entitlements] = await Promise.all([
      repository.listTenantsForPlatformAdmin({ limit: 1000, offset: 0 }),
      models.listTenantMCPEntitlementsByCatalog(catalog._id),
    ]);
    const byTenant = new Map(entitlements.map((item) => [item.tenantId, item]));
    return {
      catalog,
      tenants: await Promise.all(
        tenants.map(async (tenant) => {
          const entitlement = byTenant.get(tenant._id);
          let provisionState = entitlement?.provisionedServerId ? 'PROVISIONED' : 'NOT_PROVISIONED';
          if (entitlement?.provisionedServerId) {
            try {
              await validateProvisionedServer(entitlement, catalog);
            } catch (error) {
              provisionState = 'ERROR';
              logger.warn('[MCP Product Distribution] Invalid provisioned server', {
                tenantId: tenant._id,
                catalogId: objectId(catalog._id),
                error: error.message,
              });
            }
          }
          return {
            tenant: {
              _id: tenant._id,
              slug: tenant.slug,
              name: tenant.name,
              avatar: tenant.avatar,
              status: tenant.status,
            },
            entitlementId: entitlement ? objectId(entitlement._id) : undefined,
            status: entitlement?.status ?? 'DISABLED',
            provisionedServerId: entitlement?.provisionedServerId
              ? objectId(entitlement.provisionedServerId)
              : undefined,
            provisionState,
          };
        }),
      ),
    };
  }

  return {
    createCatalog,
    updateCatalog,
    updateCatalogToolInventory,
    updateCatalogHealth,
    deleteCatalog,
    listCatalogs: () => models.listMCPServiceCatalogs(),
    getCatalog,
    listDistribution,
    enableEntitlement,
    disableEntitlement,
    revokeEntitlement,
  };
}

module.exports = { MCPProductError, createMCPProductDistributionService };
