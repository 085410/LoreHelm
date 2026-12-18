/**
 * Read-only Tenant Control Plane backfill inventory.
 * It never inserts, updates, or deletes tenant or business documents.
 */
const path = require('path');
const mongoose = require('mongoose');
const { createModels } = require('@lorehelm/data-schemas');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');

async function inspectTenantBackfill() {
  await connect();
  createModels(mongoose);

  const Tenant = mongoose.models.Tenant;
  const canonicalTenantIds = new Set(await Tenant.distinct('_id'));
  const collections = [];

  for (const [modelName, model] of Object.entries(mongoose.models)) {
    if (modelName === 'Tenant' || !model.schema.path('tenantId')) {
      continue;
    }

    // Use the raw collection deliberately: this is a global migration inventory and must not
    // inherit ambient tenant filters when strict isolation is enabled later.
    const tenantIds = (
      await model.collection.distinct('tenantId', { tenantId: { $type: 'string' } })
    ).sort();
    const missingTenantEntity = tenantIds.filter((tenantId) => !canonicalTenantIds.has(tenantId));
    const tenantIdMissing = await model.collection.countDocuments({
      $or: [{ tenantId: { $exists: false } }, { tenantId: null }, { tenantId: '' }],
    });

    collections.push({
      model: modelName,
      collection: model.collection.name,
      tenantIds,
      missingTenantEntity,
      tenantIdMissing,
    });
  }

  return {
    mode: 'read-only',
    tenantEntities: await Tenant.find({}).select('_id slug status').sort({ _id: 1 }).lean(),
    collections,
  };
}

if (require.main === module) {
  inspectTenantBackfill()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = { inspectTenantBackfill };
