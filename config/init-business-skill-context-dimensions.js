const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });

const LEGACY_REGION_NAMES = { 'CN-42': '湖北', 'CN-43': '湖南' };

function parseArgs(argv = process.argv.slice(2)) {
  const tenantArg = argv.find((arg) => arg.startsWith('--tenant='));
  const platform = argv.includes('--platform');
  if (platform === Boolean(tenantArg)) {
    throw new Error('Specify exactly one of --platform or --tenant=<tenantId>');
  }
  const tenantId = tenantArg?.slice('--tenant='.length).trim();
  if (!platform && !tenantId) {
    throw new Error('A non-empty --tenant=<tenantId> is required');
  }
  return {
    apply: argv.includes('--apply'),
    ownershipScope: platform ? 'PLATFORM' : 'TENANT',
    tenantId,
  };
}

function legacyValues(resources = []) {
  const values = new Set();
  const unsupported = new Set();
  for (const resource of resources) {
    let candidates = [];
    if (resource.selectorType === 'REGION' && Array.isArray(resource.selectorValues)) {
      candidates = resource.selectorValues;
    } else if (
      Array.isArray(resource.conditions) &&
      resource.conditions.length === 1 &&
      resource.conditions[0]?.type === 'REGION'
    ) {
      candidates = resource.conditions[0].values ?? [];
    }
    for (const value of candidates) {
      if (LEGACY_REGION_NAMES[value]) values.add(value);
      else unsupported.add(String(value));
    }
  }
  return { values, unsupported };
}

async function initialize(options) {
  const connect = require('./connect');
  await connect();
  const mongoose = require('mongoose');
  const { createModels } = require('@lorehelm/data-schemas');
  createModels(mongoose);
  if (options.apply) {
    await mongoose.models.ContextDimensionCatalog.createIndexes();
  }
  const ownership =
    options.ownershipScope === 'PLATFORM'
      ? { ownershipScope: 'PLATFORM', tenantId: { $exists: false } }
      : { ownershipScope: 'TENANT', tenantId: options.tenantId };
  const skills = await mongoose.models.BusinessSkill.find(ownership)
    .select('_id createdBy updatedBy')
    .lean();
  const skillIds = skills.map((skill) => skill._id);
  const revisions = await mongoose.models.BusinessSkillRevision.find({ skillId: { $in: skillIds } })
    .select('resources')
    .lean();
  const discovered = revisions.reduce(
    (result, revision) => {
      const current = legacyValues(revision.resources);
      current.values.forEach((value) => result.values.add(value));
      current.unsupported.forEach((value) => result.unsupported.add(value));
      return result;
    },
    { values: new Set(), unsupported: new Set() },
  );
  const existing = await mongoose.models.ContextDimensionCatalog.findOne({
    ...ownership,
    key: 'geo.region',
  }).lean();
  const existingKeys = new Set(existing?.values?.map((value) => value.key) ?? []);
  const missingValues = [...discovered.values].filter((value) => !existingKeys.has(value));
  const actorId = skills[0]?.updatedBy ?? skills[0]?.createdBy;

  if (options.apply && actorId && missingValues.length) {
    if (existing) {
      await mongoose.models.ContextDimensionCatalog.updateOne(
        { _id: existing._id },
        {
          $push: {
            values: {
              $each: missingValues.map((key) => ({
                key,
                name: LEGACY_REGION_NAMES[key],
                status: 'ACTIVE',
              })),
            },
          },
          $set: { updatedBy: actorId },
        },
      );
    } else {
      await mongoose.models.ContextDimensionCatalog.create({
        ...ownership,
        key: 'geo.region',
        name: '地理区域',
        description: '由历史技能适用规则补齐的地理区域条件。',
        valueType: 'ENUM',
        values: missingValues.map((key) => ({
          key,
          name: LEGACY_REGION_NAMES[key],
          status: 'ACTIVE',
        })),
        status: 'ACTIVE',
        createdBy: actorId,
        updatedBy: actorId,
      });
    }
  }

  return {
    dryRun: !options.apply,
    ownershipScope: options.ownershipScope,
    tenantId: options.tenantId,
    historicalSkillCount: skills.length,
    existingDimension: Boolean(existing),
    missingValues,
    unsupportedLegacyValues: [...discovered.unsupported],
  };
}

async function main(argv = process.argv.slice(2)) {
  const { closeCliRuntime } = require('./closeCli');
  try {
    console.log(JSON.stringify(await initialize(parseArgs(argv)), null, 2));
  } finally {
    await closeCliRuntime();
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error instanceof Error ? error.stack : error);
      process.exit(1);
    });
}

module.exports = { parseArgs, legacyValues, initialize, main };
