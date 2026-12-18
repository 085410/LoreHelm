const { test, expect } = require('@jest/globals');
const { QueryClient } = require('@tanstack/react-query');
const { QueryKeys } = require('@lorehelm/data-provider');
const { invalidateMCPStateQueries } = require('../../src/hooks/MCP/mcpStateQueries');

test.each(['server', 'catalog', 'entitlement', undefined])(
  'MCP %s changes invalidate the skill tool selector for cached administrator accounts',
  (scope) => {
    const client = new QueryClient();
    try {
      const keys = ['admin-a', 'admin-b'].flatMap((id) => [
        [QueryKeys.businessSkillCapabilityTools, 'TENANT', 'tenant-rate', id],
        [QueryKeys.businessSkillCapabilityMappings, 'TENANT', `cap-${id}`],
        [QueryKeys.businessSkillCapabilities, 'TENANT', true],
        [QueryKeys.businessSkillCapabilities, 'TENANT', `cap-${id}`, 'usage'],
      ]);
      keys.forEach((key) => client.setQueryData(key, { services: [], tools: [] }));
      invalidateMCPStateQueries(client, scope);
      keys.forEach((key) => expect(client.getQueryState(key).isInvalidated).toBe(true));
    } finally {
      client.clear();
    }
  },
);

test('personal tool enablement does not invalidate tenant authoring metadata', () => {
  const client = new QueryClient();
  const key = [QueryKeys.businessSkillCapabilityTools, 'TENANT', 'tenant-rate', 'admin-a'];
  try {
    client.setQueryData(key, { services: [], tools: [] });
    invalidateMCPStateQueries(client, 'enablement');
    expect(client.getQueryState(key).isInvalidated).toBe(false);
  } finally {
    client.clear();
  }
});
