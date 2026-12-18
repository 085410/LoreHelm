const express = require('express');
const { createLorePierTenantHandlers, createTenantAdminHandlers } = require('@lorehelm/api');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const { requirePlatformCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const { registerUser } = require('~/server/services/AuthService');
const { tenantRepository: repository } = require('~/server/services/TenantBootstrap');
const { createTenantProvisioningService } = require('~/server/services/TenantProvisioning');
const db = require('~/models');

const router = express.Router();

const provisioning = createTenantProvisioningService({
  repository,
  models: db,
  registerUser,
});

const LorePier = createLorePierTenantHandlers({
  repository,
  findUsers: db.findUsers,
  findLorePierBindings: db.findLorePierBindings,
  claimLorePierBinding: db.claimLorePierBinding,
  updateLorePierBinding: db.updateLorePierBinding,
});
const handlers = createTenantAdminHandlers({
  repository,
  provisioning,
  findInitialAdminEnvelope: db.findInitialAdminEnvelope,
  deleteDisabledTenant: db.deleteDisabledTenant,
  updateTenantProfile: db.updateTenantProfile,
  listLorePierState: LorePier.listState,
});

router.use(requireJwtAuth, requirePlatformCapability(SystemCapabilities.MANAGE_TENANTS));

router.post('/', handlers.createTenant);
router.get('/', handlers.listTenants);
router.get('/:tenantId', handlers.getTenant);
router.delete('/:tenantId', handlers.deleteTenant);
router.post('/:tenantId/initial-admin', handlers.getInitialAdmin);
router.get('/:tenantId/lorepier/members', LorePier.listMembers);
router.post('/:tenantId/lorepier', LorePier.open);
router.patch('/:tenantId/status', handlers.updateTenantStatus);
router.patch('/:tenantId/profile', handlers.updateTenantProfile);

module.exports = router;
