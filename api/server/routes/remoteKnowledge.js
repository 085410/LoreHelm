const { Router } = require('express');
const { CacheKeys } = require('@lorehelm/data-provider');
const {
  createRemoteKnowledgeRouter,
  createRemoteKnowledgeMCPAdapter,
  createOntologyManagement,
  loadOntologyConfigs,
  requireOntologyAvailable,
} = require('@lorehelm/api');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const { getMCPManager, getFlowStateManager } = require('~/config');
const { createNativeMCPPermissionContext, resolveAllMcpConfigs } = require('~/server/services/MCP');
const { requireJwtAuth } = require('~/server/middleware');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { getLogStores } = require('~/cache');
const db = require('~/models');

const router = Router();
const registry = { findTenant: db.findTenantOntology };
const management = createOntologyManagement({
  ...registry,
  save: db.saveTenantOntology,
  principalName: async (tenantId, type, id) => {
    if (type === 'group') {
      const group = await db.findGroupById(id);
      return group?.tenantId === tenantId ? group.name : null;
    }
    const user = await db.findUser({ _id: id, tenantId }, '_id tenantId name username email');
    return user?.tenantId === tenantId ? user.name || user.username || user.email : null;
  },
});
const manageKnowledge = requireCapability(SystemCapabilities.MANAGE_KNOWLEDGE_BASES);
router.use(requireJwtAuth, requireOntologyAvailable);
router.get('/connection', manageKnowledge, management.read);
router.post('/connection/discover', manageKnowledge, management.discover);
router.post('/connection/sources', manageKnowledge, management.attach);
router.patch('/connection/sources/:sourceId', manageKnowledge, management.enable);
router.put('/permissions/:sourceId', manageKnowledge, management.permissions);
router.use(
  createRemoteKnowledgeRouter({
    ...createRemoteKnowledgeMCPAdapter({
      resolveConfigs: resolveAllMcpConfigs,
      permissionContext: createNativeMCPPermissionContext,
      getManager: getMCPManager,
      getFlowManager: () => getFlowStateManager(getLogStores(CacheKeys.FLOWS)),
      tokenMethods: {
        findToken: db.findToken,
        createToken: db.createToken,
        updateToken: db.updateToken,
        deleteTokens: db.deleteTokens,
      },
      findPluginAuthsByKeys: db.findPluginAuthsByKeys,
    }),
    configsForTenant: (tenantId) => loadOntologyConfigs(tenantId, registry),
    principals: (userId, role) => db.getUserPrincipals({ userId, role }),
  }),
);

module.exports = router;
