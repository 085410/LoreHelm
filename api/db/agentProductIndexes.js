const AGENT_PRODUCT_INDEXES = [
  {
    collection: 'agentcatalogs',
    key: { key: 1 },
    options: { unique: true },
    duplicateMatch: { key: { $exists: true, $ne: null } },
    duplicateGroup: { _id: '$key' },
  },
  {
    collection: 'tenantagententitlements',
    key: { tenantId: 1, catalogId: 1 },
    options: { unique: true },
    duplicateMatch: {
      tenantId: { $exists: true, $ne: null },
      catalogId: { $exists: true, $ne: null },
    },
    duplicateGroup: { _id: { tenantId: '$tenantId', catalogId: '$catalogId' } },
  },
  {
    collection: 'agents',
    key: { entitlementId: 1 },
    options: { unique: true, sparse: true },
    duplicateMatch: { entitlementId: { $exists: true, $ne: null } },
    duplicateGroup: { _id: '$entitlementId' },
  },
];

async function findDuplicateGroups(db, definition) {
  return db
    .collection(definition.collection)
    .aggregate([
      { $match: definition.duplicateMatch },
      {
        $group: {
          ...definition.duplicateGroup,
          count: { $sum: 1 },
          ids: { $push: '$_id' },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $sort: { count: -1 } },
    ])
    .toArray();
}

async function preflightAgentProductIndexes(connection) {
  if (!connection?.db) {
    throw new Error('Mongo connection is not ready');
  }

  const duplicates = {};
  for (const definition of AGENT_PRODUCT_INDEXES) {
    duplicates[definition.collection] = await findDuplicateGroups(connection.db, definition);
  }

  return {
    ok: Object.values(duplicates).every((groups) => groups.length === 0),
    duplicates,
  };
}

async function ensureAgentProductIndexes(connection) {
  const preflight = await preflightAgentProductIndexes(connection);
  if (!preflight.ok) {
    const error = new Error('M1.8C Agent product index preflight found duplicate data');
    error.code = 'AGENT_PRODUCT_INDEX_DUPLICATES';
    error.duplicates = preflight.duplicates;
    throw error;
  }

  const created = [];
  for (const definition of AGENT_PRODUCT_INDEXES) {
    const name = await connection.db
      .collection(definition.collection)
      .createIndex(definition.key, definition.options);
    created.push({ collection: definition.collection, name });
  }

  return { preflight, created };
}

module.exports = {
  AGENT_PRODUCT_INDEXES,
  preflightAgentProductIndexes,
  ensureAgentProductIndexes,
};
