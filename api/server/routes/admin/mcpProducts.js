const express = require('express');
const { SystemCapabilities, logger } = require('@lorehelm/data-schemas');
const {
  MCP_SERVICE_NAME_PATTERN,
  MCPServerUserInputSchema,
  isMCPConnectionHeaderNameAllowed,
  normalizeMCPServiceDisplayName,
} = require('@lorehelm/data-provider');
const {
  MCPServiceNameConflictError,
  MCPCatalogKeyError,
  MCPSecretRevealError,
  getRevealableMCPHeaderSecret,
  redactServerSecrets,
  testPlatformMCPConnection,
  parseMCPServiceCatalogKey,
} = require('@lorehelm/api');
const {
  MCPNetworkPolicyError,
  createMCPNetworkPolicyService,
  inspectMCPNetworkEndpoint,
  validateMCPNetworkEndpoint,
} = require('@lorehelm/api');
const { requireJwtAuth } = require('~/server/middleware');
const { requirePlatformCapability } = require('~/server/middleware/roles/capabilities');
const {
  MCPProductError,
  createMCPProductDistributionService,
} = require('~/server/services/MCPProductDistribution');
const { getMCPServersRegistry } = require('~/config');
const {
  emitMCPStateChanged,
  MCPStateAudiences,
  MCPStateScopes,
} = require('~/server/services/MCPStateEvents');
const db = require('~/models');

const router = express.Router();
let service;
const networkPolicyService = createMCPNetworkPolicyService(db);
function getService() {
  service ??= createMCPProductDistributionService();
  return service;
}

router.use(requireJwtAuth, requirePlatformCapability(SystemCapabilities.MANAGE_MCP_CATALOG));

router
  .route('/catalogs/:catalogId/semantics')
  .get(async (req, res) => {
    try {
      res.json(
        await require('@lorehelm/api').manageMCPSemantics({
          actor: { scope: 'PLATFORM' },
          id: req.params.catalogId,
        }),
      );
    } catch (error) {
      res.status(error.statusCode ?? 500).json({ error: error.code ?? 'METADATA_FAILED' });
    }
  })
  .patch(async (req, res) => {
    try {
      res.json(
        await require('@lorehelm/api').manageMCPSemantics({
          actor: { scope: 'PLATFORM' },
          id: req.params.catalogId,
          patch: req.body,
        }),
      );
    } catch (error) {
      res.status(error.statusCode ?? 500).json({ error: error.code ?? 'METADATA_FAILED' });
    }
  });

function actorId(req) {
  return req.user?.id ?? req.user?._id?.toString();
}

function validatePlatformCredentialConfig(connectionTemplate) {
  if (connectionTemplate.obo != null) {
    throw new MCPProductError(
      'OBO is unsupported for platform-managed MCP servers',
      400,
      'PLATFORM_OBO_UNSUPPORTED',
    );
  }
  if (connectionTemplate.apiKey?.source === 'user') {
    throw new MCPProductError(
      'Platform-managed MCP credentials must be provided by LoreHelm Platform',
      400,
      'PLATFORM_USER_API_KEY_UNSUPPORTED',
    );
  }
  const configuredHeaders = [
    ...Object.keys(connectionTemplate.headers ?? {}),
    ...Object.keys(connectionTemplate.oauth_headers ?? {}),
  ];
  if (connectionTemplate.apiKey?.custom_header) {
    configuredHeaders.push(connectionTemplate.apiKey.custom_header);
  }
  const forbiddenHeader = configuredHeaders.find(
    (headerName) => !isMCPConnectionHeaderNameAllowed(headerName),
  );
  if (forbiddenHeader) {
    throw new MCPProductError(
      `MCP header is reserved or invalid: ${forbiddenHeader}`,
      400,
      'MCP_RESERVED_HEADER',
    );
  }
  if (
    connectionTemplate.apiKey?.authorization_type === 'custom' &&
    !connectionTemplate.apiKey.custom_header
  ) {
    throw new MCPProductError(
      'Custom API key authentication requires a header name',
      400,
      'MCP_CUSTOM_HEADER_REQUIRED',
    );
  }
  const apiKey = connectionTemplate.apiKey;
  if (apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS') {
    if (
      apiKey.source !== 'admin' ||
      apiKey.authorization_type === 'basic' ||
      apiKey.key ||
      !apiKey.client_credentials?.token_url ||
      !apiKey.client_credentials?.client_id
    ) {
      throw new MCPProductError(
        'Invalid MCP dynamic credential configuration',
        400,
        'INVALID_DYNAMIC_CREDENTIAL',
      );
    }
  } else if (apiKey?.client_credentials) {
    throw new MCPProductError(
      'Static MCP credentials cannot include a token endpoint',
      400,
      'INVALID_DYNAMIC_CREDENTIAL',
    );
  }
}

function parseCatalogInput(body, { partial = false } = {}) {
  const input = {};
  if (!partial || body.key !== undefined) {
    if (partial) throw new MCPProductError('Catalog key is immutable', 400, 'KEY_IMMUTABLE');
    input.key = parseMCPServiceCatalogKey(body.key);
  }
  for (const field of ['name', 'description', 'icon']) {
    if (!partial || body[field] !== undefined) {
      let value = typeof body[field] === 'string' ? body[field].trim() : '';
      if (field === 'name') {
        value = normalizeMCPServiceDisplayName(value);
      }
      if (field === 'name' && !value) {
        throw new MCPProductError('Catalog name is required', 400, 'INVALID_CATALOG_NAME');
      }
      if (field === 'name' && (value.length > 160 || !MCP_SERVICE_NAME_PATTERN.test(value))) {
        throw new MCPProductError('Invalid catalog name', 400, 'INVALID_CATALOG_NAME');
      }
      // An explicit empty icon on PATCH clears the optional visual asset.
      // Other optional fields retain their existing empty-to-undefined behavior.
      input[field] = partial && field === 'icon' ? value : value || undefined;
    }
  }
  if (body.status !== undefined) {
    if (!['ACTIVE', 'DISABLED'].includes(body.status)) {
      throw new MCPProductError('Invalid catalog status', 400, 'INVALID_CATALOG_STATUS');
    }
    input.status = body.status;
  } else if (!partial) {
    input.status = 'ACTIVE';
  }
  if (!partial || body.connectionTemplate !== undefined) {
    const parsed = MCPServerUserInputSchema.safeParse(body.connectionTemplate);
    if (!parsed.success) {
      throw new MCPProductError('Invalid MCP connection template', 400, 'INVALID_CONNECTION');
    }
    validatePlatformCredentialConfig(parsed.data);
    input.connectionTemplate = parsed.data;
  }
  if (partial && Object.keys(input).length === 0) {
    throw new MCPProductError('No catalog fields to update', 400, 'EMPTY_UPDATE');
  }
  return input;
}

function publicSemanticMetadata(metadata) {
  if (!metadata) return undefined;
  const { scopeDescription: _legacy, ...current } = metadata.toObject?.() ?? metadata;
  return current;
}

async function serializeCatalog(catalog) {
  const template = await getMCPServersRegistry().decodePlatformTemplate(catalog.connectionTemplate);
  return {
    _id: catalog._id.toString(),
    key: catalog.key,
    name: catalog.name,
    description: catalog.description,
    icon: catalog.icon,
    status: catalog.status,
    health: catalog.health,
    semanticMetadata: publicSemanticMetadata(catalog.semanticMetadata),
    connectionTemplate: redactServerSecrets(template, { canEdit: true }),
    createdBy: catalog.createdBy?.toString(),
    updatedBy: catalog.updatedBy?.toString(),
    createdAt: catalog.createdAt,
    updatedAt: catalog.updatedAt,
  };
}

function handleError(error, res) {
  if (error instanceof MCPCatalogKeyError) {
    return res.status(error.statusCode).json({ error: error.code, message: error.message });
  }
  if (error instanceof MCPSecretRevealError) {
    return res.status(error.statusCode).json({ error: error.code, message: error.message });
  }
  if (error instanceof MCPNetworkPolicyError) {
    return res.status(error.statusCode).json({ error: error.code, message: error.message });
  }
  if (error instanceof MCPServiceNameConflictError) {
    return res.status(error.statusCode).json({ error: error.code, message: error.message });
  }
  if (error instanceof MCPProductError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
      ...(error.details && { details: error.details }),
    });
  }
  if (error?.code === 11000) {
    return res.status(409).json({ error: 'CATALOG_KEY_CONFLICT', message: 'Catalog key exists' });
  }
  logger.error('[MCP Products] Platform API failed', error);
  return res
    .status(500)
    .json({ error: 'MCP_PRODUCT_INTERNAL_ERROR', message: 'MCP product operation failed' });
}

async function validateCatalogNetworkPolicy(input) {
  const url = input.connectionTemplate?.url;
  if (!url) return;
  const dynamicAllowedAddresses = await networkPolicyService.resolveAllowedAddresses({
    platformOnly: true,
  });
  await validateMCPNetworkEndpoint({
    url,
    endpointName: 'MCP service catalog',
    staticAllowedAddresses: getMCPServersRegistry().getAllowedAddresses(),
    dynamicAllowedAddresses,
  });
  const tokenUrl = input.connectionTemplate?.apiKey?.client_credentials?.token_url;
  if (tokenUrl) {
    await validateMCPNetworkEndpoint({
      url: tokenUrl,
      endpointName: 'MCP token endpoint',
      staticAllowedAddresses: getMCPServersRegistry().getAllowedAddresses(),
      dynamicAllowedAddresses,
    });
  }
}

router.get('/catalogs', async (_req, res) => {
  try {
    const catalogs = await getService().listCatalogs();
    res.json({ catalogs: await Promise.all(catalogs.map(serializeCatalog)) });
  } catch (error) {
    handleError(error, res);
  }
});

router.post('/catalogs/network-access/check', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const allowedAddresses = await networkPolicyService.resolveAllowedAddresses({
      platformOnly: true,
    });
    return res.json(
      await inspectMCPNetworkEndpoint({
        url: req.body?.url,
        endpointName: 'MCP service catalog',
        staticAllowedAddresses: getMCPServersRegistry().getAllowedAddresses(),
        allowedAddresses,
      }),
    );
  } catch (error) {
    return res.status(400).json({ error: 'INVALID_MCP_ENDPOINT', message: error.message });
  }
});

router.post('/catalogs/:catalogId/reveal-secret', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  try {
    const catalog = await getService().getCatalog(req.params.catalogId);
    const template = await getMCPServersRegistry().decodePlatformTemplate(
      catalog.connectionTemplate,
    );
    return res.json({ secret: getRevealableMCPHeaderSecret(template) });
  } catch (error) {
    return handleError(error, res);
  }
});

async function checkCatalogHealth(catalog) {
  return testPlatformMCPConnection(
    catalog._id.toString(),
    require('~/server/services/MCPInspection').dependencies,
  );
}

router.post('/catalogs/:catalogId/test-connection', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  try {
    const catalog = await getService().getCatalog(req.params.catalogId);
    const result = await checkCatalogHealth(catalog, req);
    return res.json(result);
  } catch (error) {
    return handleError(error, res);
  }
});

router.post('/catalogs', async (req, res) => {
  try {
    const input = parseCatalogInput(req.body);
    if (
      input.connectionTemplate.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      !input.connectionTemplate.apiKey.client_credentials?.client_secret
    ) {
      throw new MCPProductError('MCP client secret is required', 400, 'MCP_CLIENT_SECRET_REQUIRED');
    }
    await validateCatalogNetworkPolicy(input);
    let catalog = await getService().createCatalog(input, actorId(req));
    await checkCatalogHealth(catalog, req);
    catalog = await getService().getCatalog(catalog._id.toString());
    emitMCPStateChanged({
      scope: MCPStateScopes.CATALOG,
      audience: MCPStateAudiences.PLATFORM,
    });
    res.status(201).json({ catalog: await serializeCatalog(catalog) });
  } catch (error) {
    handleError(error, res);
  }
});

router.patch('/catalogs/:catalogId', async (req, res) => {
  try {
    const input = parseCatalogInput(req.body, { partial: true });
    if (
      input.connectionTemplate?.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      !input.connectionTemplate.apiKey.client_credentials?.client_secret
    ) {
      const existing = await getService().getCatalog(req.params.catalogId);
      if (
        existing.connectionTemplate?.apiKey?.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' ||
        !existing.connectionTemplate.apiKey.client_credentials?.client_secret
      ) {
        throw new MCPProductError(
          'MCP client secret is required',
          400,
          'MCP_CLIENT_SECRET_REQUIRED',
        );
      }
    }
    if (input.connectionTemplate) await validateCatalogNetworkPolicy(input);
    const result = await getService().updateCatalog(req.params.catalogId, input, actorId(req));
    if (input.status === 'ACTIVE' && Object.keys(input).length === 1) {
      await checkCatalogHealth(result.catalog, req);
      result.catalog = await getService().getCatalog(req.params.catalogId);
    }
    emitMCPStateChanged({
      scope: MCPStateScopes.CATALOG,
      audience: MCPStateAudiences.PLATFORM,
    });
    for (const tenantId of result.distributionSync.updatedTenants) {
      emitMCPStateChanged({
        scope: MCPStateScopes.CATALOG,
        audience: MCPStateAudiences.TENANT,
        tenantId,
      });
    }
    res.json({
      catalog: await serializeCatalog(result.catalog),
      distributionSync: result.distributionSync,
    });
  } catch (error) {
    handleError(error, res);
  }
});

router.delete('/catalogs/:catalogId', async (req, res) => {
  try {
    await getService().deleteCatalog(req.params.catalogId);
    emitMCPStateChanged({
      scope: MCPStateScopes.CATALOG,
      audience: MCPStateAudiences.PLATFORM,
    });
    return res.json({ message: 'MCP catalog deleted' });
  } catch (error) {
    return handleError(error, res);
  }
});

router.get('/catalogs/:catalogId/distribution', async (req, res) => {
  try {
    const result = await getService().listDistribution(req.params.catalogId);
    res.json({ catalog: await serializeCatalog(result.catalog), tenants: result.tenants });
  } catch (error) {
    handleError(error, res);
  }
});

router.put('/catalogs/:catalogId/entitlements/:tenantId', async (req, res) => {
  try {
    if (!['ACTIVE', 'DISABLED'].includes(req.body?.status)) {
      throw new MCPProductError('Invalid entitlement status', 400, 'INVALID_ENTITLEMENT_STATUS');
    }
    if (req.body.status === 'ACTIVE') {
      const result = await getService().enableEntitlement(
        req.params.catalogId,
        req.params.tenantId,
        actorId(req),
      );
      emitMCPStateChanged({
        scope: MCPStateScopes.ENTITLEMENT,
        audience: MCPStateAudiences.TENANT,
        tenantId: req.params.tenantId,
      });
      return res.json({
        entitlement: result.entitlement,
        server: { _id: result.server._id, serverName: result.server.serverName },
      });
    }
    const entitlement = await getService().disableEntitlement(
      req.params.catalogId,
      req.params.tenantId,
      actorId(req),
    );
    emitMCPStateChanged({
      scope: MCPStateScopes.ENTITLEMENT,
      audience: MCPStateAudiences.TENANT,
      tenantId: req.params.tenantId,
    });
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
    emitMCPStateChanged({
      scope: MCPStateScopes.ENTITLEMENT,
      audience: MCPStateAudiences.TENANT,
      tenantId: req.params.tenantId,
    });
    return res.json({
      status: 'REVOKED',
      catalogId: req.params.catalogId,
      tenantId: req.params.tenantId,
      entitlementId: result.entitlement._id?.toString?.() ?? result.entitlement._id,
      deletedServerId: result.deletedServerId,
    });
  } catch (error) {
    return handleError(error, res);
  }
});

module.exports = router;
