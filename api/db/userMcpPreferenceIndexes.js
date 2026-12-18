const USER_MCP_PREFERENCE_INDEXES = [
  {
    collection: 'usermcppreferences',
    key: { tenantId: 1, userId: 1, serverId: 1 },
    options: { unique: true },
  },
  {
    collection: 'usermcppreferences',
    key: { serverId: 1 },
    options: {},
  },
];

async function preflightUserMCPPreferenceIndexes(connection) {
  if (!connection?.db) {
    throw new Error('Mongo connection is not ready');
  }
  const duplicates = await connection.db
    .collection('usermcppreferences')
    .aggregate([
      {
        $match: {
          tenantId: { $exists: true, $ne: null },
          userId: { $exists: true, $ne: null },
          serverId: { $exists: true, $ne: null },
        },
      },
      {
        $group: {
          _id: { tenantId: '$tenantId', userId: '$userId', serverId: '$serverId' },
          count: { $sum: 1 },
          ids: { $push: '$_id' },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $sort: { count: -1 } },
    ])
    .toArray();

  return { ok: duplicates.length === 0, duplicates };
}

async function ensureUserMCPPreferenceIndexes(connection) {
  const preflight = await preflightUserMCPPreferenceIndexes(connection);
  if (!preflight.ok) {
    const error = new Error('M1.7A user MCP preference index preflight found duplicate data');
    error.code = 'USER_MCP_PREFERENCE_DUPLICATES';
    error.duplicates = preflight.duplicates;
    throw error;
  }

  const created = [];
  for (const definition of USER_MCP_PREFERENCE_INDEXES) {
    const name = await connection.db
      .collection(definition.collection)
      .createIndex(definition.key, definition.options);
    created.push({ collection: definition.collection, name });
  }
  return { preflight, created };
}

module.exports = {
  USER_MCP_PREFERENCE_INDEXES,
  preflightUserMCPPreferenceIndexes,
  ensureUserMCPPreferenceIndexes,
};
