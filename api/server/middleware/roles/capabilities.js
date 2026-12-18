const mongoose = require('mongoose');
const {
  generateCapabilityCheck,
  capabilityContextMiddleware,
  tenantAdministratorScope,
} = require('@lorehelm/api');
const {
  getUserPrincipals,
  hasCapabilityForPrincipals,
  hasPlatformCapabilityForPrincipals,
} = require('~/models');

const {
  hasCapability,
  requireCapability,
  hasPlatformCapability,
  requirePlatformCapability,
  hasConfigCapability,
} = generateCapabilityCheck({
  isTenantAdministrator: async (user) =>
    Boolean(await tenantAdministratorScope(mongoose, user.id, user.role)),
  getUserPrincipals,
  hasCapabilityForPrincipals,
  hasPlatformCapabilityForPrincipals,
});

module.exports = {
  hasCapability,
  requireCapability,
  hasPlatformCapability,
  requirePlatformCapability,
  hasConfigCapability,
  capabilityContextMiddleware,
};
