const express = require('express');
const { MCPNetworkPolicyError, createMCPNetworkPolicyService } = require('@lorehelm/api');
const { logger, SystemCapabilities } = require('@lorehelm/data-schemas');
const { requirePlatformCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const {
  emitMCPStateChanged,
  MCPStateAudiences,
  MCPStateScopes,
} = require('~/server/services/MCPStateEvents');
const db = require('~/models');

const router = express.Router();
const service = createMCPNetworkPolicyService(db);

router.use(requireJwtAuth, requirePlatformCapability(SystemCapabilities.MANAGE_MCP_NETWORK_POLICY));

function actorId(req) {
  return req.user?.id ?? req.user?._id?.toString();
}

function emitNetworkPolicyChanged(policy) {
  if (policy?.scopeType === 'TENANT' && policy.tenantId) {
    emitMCPStateChanged({
      scope: MCPStateScopes.NETWORK_POLICY,
      audience: MCPStateAudiences.TENANT,
      tenantId: policy.tenantId,
    });
    return;
  }
  emitMCPStateChanged({
    scope: MCPStateScopes.NETWORK_POLICY,
    audience: MCPStateAudiences.PLATFORM,
  });
}

function serialize(policy, tenantNames = new Map()) {
  return {
    _id: policy._id.toString(),
    scopeType: policy.scopeType,
    tenantId: policy.tenantId,
    tenantName: policy.tenantId ? tenantNames.get(policy.tenantId) : undefined,
    host: policy.host,
    port: policy.port,
    status: policy.status,
    description: policy.description,
    createdBy: policy.createdBy?.toString(),
    updatedBy: policy.updatedBy?.toString(),
    createdAt: policy.createdAt,
    updatedAt: policy.updatedAt,
  };
}

async function tenantNameMap() {
  const tenants = await db.listTenants({ limit: 1000 });
  return new Map(tenants.map((tenant) => [tenant._id.toString(), tenant.name]));
}

function handleError(error, res) {
  if (error instanceof MCPNetworkPolicyError) {
    return res.status(error.statusCode).json({ error: error.code, message: error.message });
  }
  if (error?.code === 11000) {
    return res.status(409).json({
      error: 'MCP_NETWORK_POLICY_CONFLICT',
      message: 'An equivalent network policy already exists',
    });
  }
  logger.error('[MCP Network Policy] Platform API failed', error);
  return res.status(500).json({
    error: 'MCP_NETWORK_POLICY_INTERNAL_ERROR',
    message: 'MCP network policy operation failed',
  });
}

router.get('/', async (_req, res) => {
  try {
    const [policies, names] = await Promise.all([service.list(), tenantNameMap()]);
    return res.json({ policies: policies.map((policy) => serialize(policy, names)) });
  } catch (error) {
    return handleError(error, res);
  }
});

router.get('/tenants', async (_req, res) => {
  try {
    const tenants = await db.listTenants({ limit: 1000 });
    return res.json({
      tenants: tenants.map((tenant) => ({
        _id: tenant._id.toString(),
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
      })),
    });
  } catch (error) {
    return handleError(error, res);
  }
});

router.post('/', async (req, res) => {
  try {
    if (req.body?.scopeType === 'TENANT') {
      const tenant = await db.findTenantById(req.body.tenantId);
      if (!tenant || tenant.status !== 'ACTIVE') {
        throw new MCPNetworkPolicyError(400, 'MCP_NETWORK_TENANT_NOT_FOUND', 'Tenant not found');
      }
    }
    const policy = await service.create(req.body, actorId(req));
    emitNetworkPolicyChanged(policy);
    return res.status(201).json({ policy: serialize(policy) });
  } catch (error) {
    return handleError(error, res);
  }
});

router.patch('/:policyId', async (req, res) => {
  try {
    const policy = await service.update(req.params.policyId, req.body, actorId(req));
    emitNetworkPolicyChanged(policy);
    return res.json({ policy: serialize(policy) });
  } catch (error) {
    return handleError(error, res);
  }
});

router.delete('/:policyId', async (req, res) => {
  try {
    const policy = await service.delete(req.params.policyId);
    emitNetworkPolicyChanged(policy);
    return res.json({ policy: serialize(policy) });
  } catch (error) {
    return handleError(error, res);
  }
});

module.exports = router;
