const mongoose = require('mongoose');
const { createMCPPermissionManagementService, effectiveMCPServerScope } = require('@lorehelm/api');
const {
  discoverMCPToolsForPermissionManagement,
  readMCPPermissionToolMetadata,
} = require('~/server/services/MCPPermissionDiscovery');
const db = require('~/models');

let service;

/** Shared organization MCP inventory/permission service used by admin UI and Agent authoring. */
function getMCPPermissionManagementService() {
  service ??= createMCPPermissionManagementService(mongoose, {
    listMCPServers: async () =>
      await Promise.all(
        (await db.listMCPServers()).map((server) => effectiveMCPServerScope(mongoose, server)),
      ),
    findMCPServerByObjectId: async (id) => {
      const server = await db.findMCPServerByObjectId(id);
      return server && (await effectiveMCPServerScope(mongoose, server));
    },
    findUsers: (criteria, fields, options) => db.findUsers(criteria, fields, options),
    findRolesByNames: (names, fields) => db.findRolesByNames(names, fields),
    discoverTools: discoverMCPToolsForPermissionManagement,
    readMetadata: ({ server }) => readMCPPermissionToolMetadata(server),
    isServerAuthoringAvailable: (server, tenantId) =>
      db.isMCPServerRuntimeEnabled(server, tenantId),
    findMCPServiceCatalogNamesByIds: db.findMCPServiceCatalogNamesByIds,
    findMCPServiceCatalogById: db.findMCPServiceCatalogById,
  });
  return service;
}

module.exports = { getMCPPermissionManagementService };
