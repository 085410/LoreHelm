const express = require('express');
const mongoose = require('mongoose');
const {
  MCPPermissionManagementError,
  MCPSecretRevealError,
  getRevealableMCPHeaderSecret,
  canDeleteMCPServer,
  canEditMCPConnection,
  requireAdmin,
  tenantAdministratorScope,
  effectiveMCPServerScope,
} = require('@lorehelm/api');
const { logger, SystemCapabilities } = require('@lorehelm/data-schemas');
const { PrincipalType } = require('@lorehelm/data-provider');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const { getMCPPermissionManagementService } = require('~/server/services/MCPPermissionManagement');
const { getMCPManager, getMCPServersRegistry } = require('~/config');
const db = require('~/models');
const {
  discoverMCPToolsForPermissionManagement,
} = require('~/server/services/MCPPermissionDiscovery');
const {
  emitMCPStateChanged,
  MCPStateAudiences,
  MCPStateScopes,
} = require('~/server/services/MCPStateEvents');
const router = express.Router();
const service = getMCPPermissionManagementService();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireManageMCPServers = requireCapability(SystemCapabilities.MANAGE_MCP_SERVERS);

router.use(requireJwtAuth, requireAdmin, requireAdminAccess, requireManageMCPServers);

function requester(req) {
  return {
    id: req.user.id,
    role: req.user.role,
    tenantId: req.user.tenantId,
  };
}

function sendError(res, error) {
  if (error instanceof MCPSecretRevealError) {
    return res.status(error.statusCode).json({ error: error.message, code: error.code });
  }
  if (error instanceof MCPPermissionManagementError) {
    return res.status(error.statusCode).json({ error: error.message, code: error.code });
  }
  logger.error('[MCP permission management] Unexpected error', error);
  return res.status(500).json({ error: 'Failed to manage MCP permissions' });
}

router.get('/servers', async (req, res) => {
  try {
    const tenantAdministrator =
      Boolean(req.user.tenantId) &&
      (await tenantAdministratorScope(mongoose, req.user.id, req.user.role)) === req.user.tenantId;
    const includePersonal = req.query.includePersonal === 'true';
    if (req.query.metadataOnly === 'true' || includePersonal) {
      // Assistant editors consume this lifecycle/health snapshot. Prevent a
      // cached GET response from keeping a disabled or unavailable service
      // visually active after the server has already synchronized its state.
      res.setHeader('Cache-Control', 'no-store');
    }
    return res
      .status(200)
      .json(
        await service.listServers(
          requester(req),
          req.query.metadataOnly === 'true',
          tenantAdministrator,
          includePersonal,
        ),
      );
  } catch (error) {
    return sendError(res, error);
  }
});

router.patch('/servers/:serverId/lifecycle', async (req, res) => {
  try {
    const status = req.body?.status;
    if (status !== 'ACTIVE' && status !== 'DISABLED') {
      return res.status(400).json({
        error: 'Invalid MCP server lifecycle status',
        code: 'INVALID_MCP_SERVER_STATUS',
      });
    }
    const storedServer = await db.findMCPServerByObjectId(req.params.serverId);
    const server = storedServer && (await effectiveMCPServerScope(mongoose, storedServer));
    if (!server || server.tenantId !== req.user.tenantId || server.sourceType === 'PERSONAL') {
      return res.status(404).json({ error: 'MCP server not found', code: 'MCP_SERVER_NOT_FOUND' });
    }
    if ((server.sourceType ?? 'TENANT_MANAGED') !== 'TENANT_MANAGED') {
      return res.status(403).json({
        error: 'Platform-managed MCP lifecycle is controlled by its catalog',
        code: 'PLATFORM_MCP_LIFECYCLE_FORBIDDEN',
      });
    }
    const updated = await getMCPServersRegistry().updateTenantServerLifecycle(
      req.params.serverId,
      status,
    );
    if (!updated) {
      return res.status(409).json({ error: 'MCP server changed', code: 'MCP_SERVER_CONFLICT' });
    }
    if (status === 'DISABLED') {
      await getMCPManager().disconnectServerConnections(updated.serverName);
    }
    let health = server.health;
    let tools = [];
    if (status === 'ACTIVE') {
      try {
        tools = await discoverMCPToolsForPermissionManagement({
          requester: requester(req),
          server: { ...server, status },
        });
        health = { status: 'AVAILABLE', checkedAt: new Date() };
      } catch (error) {
        health = {
          status: 'UNAVAILABLE',
          checkedAt: new Date(),
          reasonCode: error?.name?.slice?.(0, 120) || 'DISCOVERY_FAILED',
        };
      }
      await db.updateMCPServer(updated.serverName, { health });
    }
    emitMCPStateChanged({
      scope: MCPStateScopes.SERVER,
      audience: MCPStateAudiences.TENANT,
      tenantId: req.user.tenantId,
    });
    return res.status(200).json({
      id: server._id.toString(),
      serverName: server.serverName,
      title: server.config?.title,
      description: server.config?.description,
      icon: server.config?.iconPath,
      sourceType: 'TENANT_MANAGED',
      connectionEditable: canEditMCPConnection(req.user, server),
      deletable: canDeleteMCPServer(
        req.user,
        server,
        (await tenantAdministratorScope(mongoose, req.user.id, req.user.role)) ===
          req.user.tenantId,
      ),
      status,
      discoveryStatus:
        status === 'ACTIVE' && health?.status === 'AVAILABLE' ? 'ready' : 'unavailable',
      healthStatus: health?.status,
      healthCheckedAt: health?.checkedAt,
      tools: status === 'ACTIVE' && health?.status === 'AVAILABLE' ? tools : [],
    });
  } catch (error) {
    return sendError(res, error);
  }
});

router.post('/servers/:serverId/reveal-secret', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  try {
    const storedServer = await db.findMCPServerByObjectId(req.params.serverId);
    const server = storedServer && (await effectiveMCPServerScope(mongoose, storedServer));
    if (!server || server.tenantId !== req.user.tenantId || server.sourceType === 'PERSONAL') {
      return res.status(404).json({
        error: 'MCP server not found',
        code: 'MCP_SERVER_NOT_FOUND',
      });
    }
    if (server.sourceType !== 'TENANT_MANAGED') {
      return res.status(403).json({
        error: 'Platform-managed MCP credentials cannot be revealed from a tenant instance',
        code: 'PLATFORM_MCP_SECRET_FORBIDDEN',
      });
    }
    if (!canEditMCPConnection(req.user, server)) {
      return res.status(403).json({
        error: 'MCP credentials are available to the creator only',
        code: 'MCP_SERVER_OWNER_REQUIRED',
      });
    }

    const config = await getMCPServersRegistry().getServerConfig(server.serverName, req.user.id);
    if (!config || config.dbId?.toString() !== server._id.toString()) {
      return res.status(404).json({
        error: 'MCP server not found',
        code: 'MCP_SERVER_NOT_FOUND',
      });
    }
    return res.status(200).json({ secret: getRevealableMCPHeaderSecret(config) });
  } catch (error) {
    return sendError(res, error);
  }
});

router.get('/servers/:serverId/members', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json(await service.listAuthorizedMembers(requester(req), req.params.serverId));
  } catch (error) {
    return sendError(res, error);
  }
});

router.get('/servers/:serverId/permissions', async (req, res) => {
  try {
    return res.status(200).json(
      await service.getPermissionState(requester(req), req.params.serverId, {
        principalType: req.query.principalType,
        principalId: req.query.principalId,
      }),
    );
  } catch (error) {
    return sendError(res, error);
  }
});

router.put('/servers/:serverId/permissions', async (req, res) => {
  try {
    const state = await service.updatePermissions(requester(req), req.params.serverId, req.body);
    const isUserPrincipal = req.body?.principalType === PrincipalType.USER;
    emitMCPStateChanged({
      scope: MCPStateScopes.AUTHORIZATION,
      audience: isUserPrincipal ? MCPStateAudiences.USER : MCPStateAudiences.TENANT,
      tenantId: req.user?.tenantId,
      userId: isUserPrincipal ? req.body?.principalId : undefined,
    });
    return res.status(200).json(state);
  } catch (error) {
    return sendError(res, error);
  }
});

router.put('/servers/:serverId/permission-members', async (req, res) => {
  try {
    const result = await service.updateLabelMembers(requester(req), req.params.serverId, req.body);
    emitMCPStateChanged({
      scope: MCPStateScopes.AUTHORIZATION,
      audience: MCPStateAudiences.TENANT,
      tenantId: req.user.tenantId,
    });
    return res.json(result);
  } catch (error) {
    return sendError(res, error);
  }
});

module.exports = router;
