const express = require('express');
const { createCurrentTenantHandler } = require('@lorehelm/api');
const { requireJwtAuth } = require('~/server/middleware');
const { tenantRepository } = require('~/server/services/TenantBootstrap');

const router = express.Router();
const getCurrentTenant = createCurrentTenantHandler({ repository: tenantRepository });

router.get('/current', requireJwtAuth, getCurrentTenant);

module.exports = router;
