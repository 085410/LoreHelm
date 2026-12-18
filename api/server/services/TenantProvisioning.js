const { TenantProvisioningService } = require('@lorehelm/api');

function requireFunction(value, name) {
  if (typeof value !== 'function') {
    throw new TypeError(`Tenant provisioning dependency ${name} must be a function`);
  }
}

function createTenantProvisioningService({ repository, models, registerUser }) {
  requireFunction(models?.initializeRoles, 'initializeRoles');
  requireFunction(models?.findUser, 'findUser');
  requireFunction(registerUser, 'registerUser');

  return new TenantProvisioningService({
    repository,
    initializeRoles: () => models.initializeRoles(),
    findUser: (criteria) => models.findUser(criteria),
    findInitialAdminEnvelope: models.findInitialAdminEnvelope,
    registerUser: (user, additionalData, options) => registerUser(user, additionalData, options),
  });
}

module.exports = { createTenantProvisioningService };
