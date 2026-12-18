const { TenantAuthBootstrap, TenantRepository, TenantResolver } = require('@lorehelm/api');
const db = require('~/models');

const tenantRepository = new TenantRepository({
  findTenantById: db.findTenantById,
  findTenantBySlug: db.findTenantBySlug,
  createTenant: db.createTenant,
  updateTenantStatus: db.updateTenantStatus,
  listTenants: db.listTenants,
});

const tenantResolver = new TenantResolver(tenantRepository);
const tenantAuthBootstrap = new TenantAuthBootstrap(tenantRepository, tenantResolver);

module.exports = {
  tenantAuthBootstrap,
  tenantRepository,
  tenantResolver,
};
