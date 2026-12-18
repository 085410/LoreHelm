const MCP_NETWORK_POLICY_INDEXES = [
  {
    collection: 'mcpnetworkpolicies',
    key: { scopeType: 1, host: 1, port: 1 },
    options: {
      unique: true,
      partialFilterExpression: { scopeType: 'PLATFORM_SHARED' },
      name: 'mcp_network_platform_address_unique',
    },
    match: { scopeType: 'PLATFORM_SHARED' },
    group: { _id: { scopeType: '$scopeType', host: '$host', port: '$port' } },
  },
  {
    collection: 'mcpnetworkpolicies',
    key: { scopeType: 1, tenantId: 1, host: 1, port: 1 },
    options: {
      unique: true,
      partialFilterExpression: { scopeType: 'TENANT' },
      name: 'mcp_network_tenant_address_unique',
    },
    match: { scopeType: 'TENANT' },
    group: {
      _id: { scopeType: '$scopeType', tenantId: '$tenantId', host: '$host', port: '$port' },
    },
  },
  {
    collection: 'mcpnetworkpolicies',
    key: { status: 1, scopeType: 1, tenantId: 1 },
    options: { name: 'mcp_network_effective_lookup' },
  },
];

async function preflightMCPNetworkPolicyIndexes(connection) {
  if (!connection?.db) throw new Error('Mongo connection is not ready');
  const duplicates = {};
  for (const definition of MCP_NETWORK_POLICY_INDEXES.filter(({ options }) => options.unique)) {
    duplicates[definition.options.name] = await connection.db
      .collection(definition.collection)
      .aggregate([
        { $match: definition.match },
        { $group: { ...definition.group, count: { $sum: 1 }, ids: { $push: '$_id' } } },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray();
  }
  return { ok: Object.values(duplicates).every((groups) => groups.length === 0), duplicates };
}

async function ensureMCPNetworkPolicyIndexes(connection) {
  const preflight = await preflightMCPNetworkPolicyIndexes(connection);
  if (!preflight.ok) {
    const error = new Error('M1.7D MCP network policy index preflight found duplicate data');
    error.code = 'MCP_NETWORK_POLICY_DUPLICATES';
    error.duplicates = preflight.duplicates;
    throw error;
  }
  const created = [];
  for (const definition of MCP_NETWORK_POLICY_INDEXES) {
    const name = await connection.db
      .collection(definition.collection)
      .createIndex(definition.key, definition.options);
    created.push({ collection: definition.collection, name });
  }
  return { preflight, created };
}

module.exports = {
  MCP_NETWORK_POLICY_INDEXES,
  preflightMCPNetworkPolicyIndexes,
  ensureMCPNetworkPolicyIndexes,
};
