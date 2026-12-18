const { createValidatedPreAuthTenantMiddleware } = require('@lorehelm/api');
const { tenantAuthBootstrap } = require('~/server/services/TenantBootstrap');

module.exports = {
  validatedPreAuthTenant: createValidatedPreAuthTenantMiddleware({ tenantAuthBootstrap }),
  /** Admin login uses the same tenant-bound selector contract as local login. */
  validatedAdminPreAuthTenant: createValidatedPreAuthTenantMiddleware({ tenantAuthBootstrap }),
};
