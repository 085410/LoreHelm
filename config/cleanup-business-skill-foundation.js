const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });

const LEGACY_CAPABILITY_KEYS = Object.freeze([
  'air_quality.location.directory',
  'air_quality.observation.current',
  'air_quality.observation.timeseries',
  'air_quality.concentration.aggregate',
  'air_quality.ranking.concentration',
  'air_quality.ranking.good_rate',
  'air_quality.ranking.composite_index',
  'air_quality.comparison.yoy',
  'air_quality.assessment.target_attainability',
  'air_quality.capacity.remaining',
  'air_quality.accumulation.summary',
  'air_quality.audit.daily',
  'air_quality.adjustment.dust',
  'air_quality.hotspot.summary',
]);

const LEGACY_PROVISIONS = Object.freeze({
  'hubei-air-quality': Object.freeze({
    query_air_quality: Object.freeze([
      'air_quality.observation.current',
      'air_quality.observation.timeseries',
      'air_quality.concentration.aggregate',
      'air_quality.ranking.concentration',
      'air_quality.ranking.good_rate',
      'air_quality.ranking.composite_index',
      'air_quality.comparison.yoy',
      'air_quality.assessment.target_attainability',
      'air_quality.capacity.remaining',
      'air_quality.accumulation.summary',
    ]),
  }),
  'hunan-air-quality': Object.freeze({
    TOOL_AIR_GET_STATION_LIST: Object.freeze(['air_quality.location.directory']),
    TOOL_AIR_AVG_CONC: Object.freeze(['air_quality.concentration.aggregate']),
    TOOL_AIR_GOOD_RATE_RANK: Object.freeze(['air_quality.ranking.good_rate']),
    TOOL_AIR_ZINDEX_RANK: Object.freeze(['air_quality.ranking.composite_index']),
    TOOL_AIR_DAILY_BY_STATION: Object.freeze(['air_quality.observation.timeseries']),
    TOOL_AIR_REAL_HOUR: Object.freeze(['air_quality.observation.current']),
    TOOL_AIR_HIST_HOUR: Object.freeze(['air_quality.observation.timeseries']),
    TOOL_AIR_AUDIT_DAILY: Object.freeze(['air_quality.audit.daily']),
    TOOL_AIR_MARGIN_QUERY: Object.freeze(['air_quality.capacity.remaining']),
    TOOL_AIR_TARGET_ANALYSIS: Object.freeze(['air_quality.assessment.target_attainability']),
    TOOL_AIR_TARGET_EG_ANALYSIS: Object.freeze(['air_quality.assessment.target_attainability']),
    TOOL_AIR_TARGET_HPS_ANALYSIS: Object.freeze(['air_quality.assessment.target_attainability']),
    TOOL_AIR_DUST_REMOVE: Object.freeze(['air_quality.adjustment.dust']),
    TOOL_AIR_HOTSPOT_ANALYSIS: Object.freeze(['air_quality.hotspot.summary']),
    TOOL_AIR_YOY_ANALYSIS: Object.freeze(['air_quality.comparison.yoy']),
    TOOL_AIR_ALL_YOY_ANALYSIS: Object.freeze(['air_quality.comparison.yoy']),
  }),
});

function parseArgs(argv = process.argv.slice(2)) {
  const unknown = argv.filter((value) => value !== '--apply' && value !== '--dry-run');
  if (unknown.length || (argv.includes('--apply') && argv.includes('--dry-run'))) {
    throw new Error('Usage: node config/cleanup-business-skill-foundation.js [--dry-run|--apply]');
  }
  return { apply: argv.includes('--apply') };
}

function removeLegacyProvisions(metadata, catalogKey) {
  const targets = LEGACY_PROVISIONS[catalogKey] ?? {};
  const removed = [];
  const tools = [];
  for (const mapping of metadata?.tools ?? []) {
    const targetKeys = new Set(targets[mapping.toolName] ?? []);
    if (!targetKeys.size) {
      tools.push(mapping);
      continue;
    }
    const capabilities = (mapping.capabilities ?? []).filter((provision) => {
      if (!targetKeys.has(provision.key)) return true;
      removed.push({ toolName: mapping.toolName, capabilityKey: provision.key });
      return false;
    });
    if (capabilities.length) tools.push({ ...mapping, capabilities });
  }
  return { metadata: metadata ? { ...metadata, tools } : metadata, removed };
}

async function cleanup({ apply = false, mongoose, models }) {
  const Capability = models.CapabilityCatalog;
  const Revision = models.BusinessSkillRevision;
  const Catalog = models.MCPServiceCatalog;
  const Server = models.MCPServer;
  const capabilityRecords = await Capability.find({ key: { $in: LEGACY_CAPABILITY_KEYS } })
    .select('key +builtIn ownershipScope tenantId')
    .lean();
  const deletable = capabilityRecords.filter(
    (item) => item.builtIn === true && item.ownershipScope == null && item.tenantId == null,
  );
  const conflicts = capabilityRecords
    .filter((item) => !deletable.some((candidate) => String(candidate._id) === String(item._id)))
    .map((item) => ({ key: item.key, id: String(item._id), reason: 'SOURCE_NOT_CONFIRMED' }));
  const skillReferences = await Revision.find({
    'requiredCapabilities.key': { $in: LEGACY_CAPABILITY_KEYS },
  })
    .select('skillId revision state requiredCapabilities.key')
    .lean();
  const catalogDocs = await Catalog.find({ key: { $in: Object.keys(LEGACY_PROVISIONS) } })
    .select('key semanticMetadata')
    .lean();
  const serverDocs = await Server.find({ serverName: { $in: Object.keys(LEGACY_PROVISIONS) } })
    .select('serverName tenantId semanticMetadata')
    .lean();
  const mappingChanges = [];
  for (const document of catalogDocs) {
    const result = removeLegacyProvisions(document.semanticMetadata, document.key);
    if (result.removed.length)
      mappingChanges.push({
        collection: 'mcpservicecatalogs',
        id: String(document._id),
        identity: document.key,
        next: result.metadata,
        removed: result.removed,
      });
  }
  for (const document of serverDocs) {
    const result = removeLegacyProvisions(document.semanticMetadata, document.serverName);
    if (result.removed.length)
      mappingChanges.push({
        collection: 'mcpservers',
        id: String(document._id),
        identity: document.serverName,
        tenantId: document.tenantId,
        next: result.metadata,
        removed: result.removed,
      });
  }
  if (apply) {
    if (deletable.length) {
      await Capability.deleteMany({
        _id: { $in: deletable.map((item) => item._id) },
        builtIn: true,
        ownershipScope: { $exists: false },
      });
    }
    for (const change of mappingChanges) {
      const Model = change.collection === 'mcpservicecatalogs' ? Catalog : Server;
      await Model.updateOne({ _id: change.id }, { $set: { semanticMetadata: change.next } });
    }
  }
  return {
    mode: apply ? 'APPLY' : 'DRY_RUN',
    database: mongoose.connection.name,
    capabilitiesToDelete: deletable.map((item) => ({ id: String(item._id), key: item.key })),
    provisionsToRemove: mappingChanges.flatMap((change) =>
      change.removed.map((item) => ({
        collection: change.collection,
        identity: change.identity,
        ...item,
      })),
    ),
    affectedSkillReferences: skillReferences.map((item) => ({
      skillId: String(item.skillId),
      revision: item.revision,
      state: item.state,
      capabilityKeys: item.requiredCapabilities
        .map((requirement) => requirement.key)
        .filter((key) => LEGACY_CAPABILITY_KEYS.includes(key)),
    })),
    conflicts,
  };
}

async function main(argv = process.argv.slice(2)) {
  const { apply } = parseArgs(argv);
  const connect = require('./connect');
  const { closeCliRuntime } = require('./closeCli');
  try {
    await connect();
    const mongoose = require('mongoose');
    const { createModels } = require('@lorehelm/data-schemas');
    const models = createModels(mongoose);
    const report = await cleanup({ apply, mongoose, models });
    console.log(JSON.stringify(report, null, 2));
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

module.exports = {
  LEGACY_CAPABILITY_KEYS,
  LEGACY_PROVISIONS,
  parseArgs,
  removeLegacyProvisions,
  cleanup,
  main,
};
