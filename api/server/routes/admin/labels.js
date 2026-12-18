const express = require('express');
const mongoose = require('mongoose');
const {
  createTenantRoleLabelHandlers,
  emitTenantAgentInventoryChanged,
} = require('@lorehelm/api');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const {
  emitMCPStateChanged,
  MCPStateAudiences,
  MCPStateScopes,
} = require('~/server/services/MCPStateEvents');

const router = express.Router();
const handlers = createTenantRoleLabelHandlers(mongoose);
const read = requireCapability(SystemCapabilities.READ_USERS);
const manage = requireCapability(SystemCapabilities.MANAGE_USERS);

function publishChange(req, res, next) {
  res.once('finish', () => {
    if (res.statusCode < 300) {
      void emitTenantAgentInventoryChanged(req.user.tenantId);
      emitMCPStateChanged({
        scope: MCPStateScopes.AUTHORIZATION,
        audience: MCPStateAudiences.TENANT,
        tenantId: req.user.tenantId,
      });
    }
  });
  next();
}

router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN));
router.get('/', read, handlers.list);
router.get('/:labelId/members', read, handlers.members);
router.post('/', manage, handlers.create);
router.patch('/members/:userId', manage, publishChange, handlers.assign);
router.patch('/:labelId', manage, handlers.rename);
router.delete('/:labelId', manage, publishChange, handlers.remove);

module.exports = router;
