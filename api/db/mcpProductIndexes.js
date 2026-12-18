const MCP_PRODUCT_INDEXES = [
  {
    collection: 'mcpservicecatalogs',
    key: { key: 1 },
    options: { unique: true },
    duplicateMatch: { key: { $exists: true, $ne: null } },
    duplicateGroup: { _id: '$key' },
  },
  {
    collection: 'tenantmcpentitlements',
    key: { tenantId: 1, catalogId: 1 },
    options: { unique: true },
    duplicateMatch: {
      tenantId: { $exists: true, $ne: null },
      catalogId: { $exists: true, $ne: null },
    },
    duplicateGroup: { _id: { tenantId: '$tenantId', catalogId: '$catalogId' } },
  },
  {
    collection: 'mcpservers',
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

/**
 * Performs the duplicate check required before creating M1.6 unique indexes.
 * This uses the raw connection deliberately: it is a control-plane migration
 * and must not inherit a tenant-scoped model query.
 */
async function preflightMCPProductIndexes(connection) {
  if (!connection?.db) {
    throw new Error('Mongo connection is not ready');
  }

  const duplicates = {};
  for (const definition of MCP_PRODUCT_INDEXES) {
    duplicates[definition.collection] = await findDuplicateGroups(connection.db, definition);
  }

  return {
    ok: Object.values(duplicates).every((groups) => groups.length === 0),
    duplicates,
  };
}

/**
 * Creates the M1.6 indexes only after the complete duplicate preflight passes.
 * MongoDB createIndex is idempotent for an equivalent existing index. It does
 * not drop or rewrite any existing index.
 */
async function ensureMCPProductIndexes(connection) {
  const preflight = await preflightMCPProductIndexes(connection);
  if (!preflight.ok) {
    const error = new Error('M1.6 MCP product index preflight found duplicate data');
    error.code = 'MCP_PRODUCT_INDEX_DUPLICATES';
    error.duplicates = preflight.duplicates;
    throw error;
  }

  const created = [];
  for (const definition of MCP_PRODUCT_INDEXES) {
    const name = await connection.db
      .collection(definition.collection)
      .createIndex(definition.key, definition.options);
    created.push({ collection: definition.collection, name });
  }

  return { preflight, created };
}

module.exports = {
  MCP_PRODUCT_INDEXES,
  preflightMCPProductIndexes,
  ensureMCPProductIndexes,
};
