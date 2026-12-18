const mongoose = require('mongoose');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const { PermissionBits, ResourceType, SystemRoles } = require('@lorehelm/data-provider');
const { canAccessResource } = require('./canAccessResource');
const { findMCPServerByServerName, findMCPServerByObjectId } = require('~/models');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const {
  canSeePersonalMCPServer,
  effectiveMCPServerScope,
  isTenantManagedMCPServer,
  ownsMCPServer,
  tenantAdministratorScope,
} = require('@lorehelm/api');

/**
 * MCP Server name resolver function
 * Resolves MCP server name (e.g., "my-mcp-server") to MongoDB ObjectId
 *
 * @param {string} serverName - Server name from route parameter
 * @returns {Promise<Object|null>} MCP server document with _id field, or null if not found
 */
const resolveMCPServerName = async (serverName) => {
  return await findMCPServerByServerName(serverName);
};

/**
 * MCP Server-specific middleware factory that creates middleware to check MCP server access permissions.
 * This middleware extends the generic canAccessResource to handle MCP server custom ID resolution.
 *
 * @param {Object} options - Configuration options
 * @param {number} options.requiredPermission - The permission bit required (1=view, 2=edit, 4=delete, 8=share)
 * @param {string} [options.resourceIdParam='serverName'] - The name of the route parameter containing the MCP server custom ID
 * @returns {Function} Express middleware function
 *
 * @example
 * // Basic usage for viewing MCP servers
 * router.get('/servers/:serverName',
 *   canAccessMCPServerResource({ requiredPermission: 1 }),
 *   getMCPServer
 * );
 *
 * @example
 * // Custom resource ID parameter and edit permission
 * router.patch('/servers/:id',
 *   canAccessMCPServerResource({
 *     requiredPermission: 2,
 *     resourceIdParam: 'id'
 *   }),
 *   updateMCPServer
 * );
 */
const canAccessMCPServerResource = (options) => {
  const { requiredPermission, resourceIdParam = 'serverName', resolveById = false } = options;

  if (!requiredPermission || typeof requiredPermission !== 'number') {
    throw new Error(
      'canAccessMCPServerResource: requiredPermission is required and must be a number',
    );
  }

  const sharedAccess = canAccessResource({
    resourceType: ResourceType.MCPSERVER,
    requiredPermission,
    resourceIdParam,
    idResolver: resolveById ? findMCPServerByObjectId : resolveMCPServerName,
  });
  return async (req, res, next) => {
    try {
      const storedServer = await (resolveById ? findMCPServerByObjectId : resolveMCPServerName)(
        req.params[resourceIdParam],
      );
      const server = storedServer && (await effectiveMCPServerScope(mongoose, storedServer));
      if (
        !server ||
        server.tenantId !== req.user?.tenantId ||
        !canSeePersonalMCPServer(req.user, server)
      )
        return res.status(404).json({ error: 'MCP_SERVER_NOT_FOUND' });
      if ((requiredPermission & PermissionBits.SHARE) !== 0) {
        if (server.sourceType === 'PERSONAL')
          return res.status(403).json({ error: 'PERSONAL_MCP_NOT_SHAREABLE' });
        if (
          req.user.role !== SystemRoles.ADMIN ||
          !(await hasCapability(req.user, SystemCapabilities.ACCESS_ADMIN)) ||
          !(await hasCapability(req.user, SystemCapabilities.MANAGE_MCP_SERVERS))
        )
          return res.status(403).json({ error: 'MCP_MANAGEMENT_REQUIRED' });
      }
      if (
        ownsMCPServer(req.user, server) &&
        (requiredPermission === PermissionBits.VIEW || requiredPermission === PermissionBits.EDIT)
      )
        return next();
      if (
        isTenantManagedMCPServer(server) &&
        (await tenantAdministratorScope(mongoose, req.user.id, req.user.role)) === server.tenantId
      )
        return next();
      return sharedAccess(req, res, next);
    } catch {
      return res.status(500).json({ error: 'MCP_ACCESS_CHECK_FAILED' });
    }
  };
};

module.exports = {
  canAccessMCPServerResource,
};
