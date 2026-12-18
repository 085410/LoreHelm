const React = require('react');
const axios = require('axios');
const { renderHook, act, cleanup } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { afterEach, test, expect, jest: jestApi } = require('@jest/globals');
const { QueryKeys } = require('@lorehelm/data-provider');
const { useUpdateMCPServerMutation } = require('../../src/data-provider/MCP/mutations');
const {
  useUpdateMCPProductCatalogMutation,
} = require('../../src/data-provider/MCPProducts/mutations');

afterEach(() => {
  cleanup();
  jestApi.restoreAllMocks();
});

test.each(['server', 'catalog'])(
  '%s rename refreshes Skill and assistant views without an SSE event',
  async (source) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const keys = [
      [QueryKeys.mcpServer, 'stable-server-key'],
      [QueryKeys.mcpPermissionState, 'stable-server-id', 'role', 'ADMIN'],
      [QueryKeys.agentInventory, 'tenant-rate'],
      [QueryKeys.businessSkillCapabilityTools, 'TENANT', 'tenant-rate', 'admin-a'],
      [QueryKeys.businessSkillCapabilityTools, 'TENANT', 'tenant-rate', 'admin-b'],
      [QueryKeys.businessSkillCapabilityMappings, 'TENANT', 'air-query'],
      [QueryKeys.businessSkillCapabilities, 'TENANT', true],
      [QueryKeys.businessSkills, 'TENANT'],
      [QueryKeys.businessSkill, 'skill-id', 'TENANT'],
      [QueryKeys.assistantOverview, 'assistant-id'],
    ];
    keys.forEach((key) => client.setQueryData(key, { providerName: '原 MCP' }));
    client.setQueryData([QueryKeys.mcpServers], {
      'stable-server-key': { dbId: 'stable-server-id', consumeOnly: false, title: '原 MCP' },
    });
    const response =
      source === 'server'
        ? { serverName: 'stable-server-key', title: '新 MCP' }
        : { catalog: { _id: 'stable-catalog-id', key: 'stable-catalog-key', name: '新 MCP' } };
    const transport = jestApi.spyOn(axios, 'patch').mockResolvedValue({ data: response });
    const useRename =
      source === 'server' ? useUpdateMCPServerMutation : useUpdateMCPProductCatalogMutation;
    const hook = renderHook(() => useRename(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    try {
      await act(async () => {
        await hook.result.current.mutateAsync(
          source === 'server'
            ? { serverName: 'stable-server-key', data: { title: '新 MCP' } }
            : { catalogId: 'stable-catalog-id', payload: { name: '新 MCP' } },
        );
      });
      expect(transport).toHaveBeenCalledTimes(1);
      keys.forEach((key) => expect(client.getQueryState(key).isInvalidated).toBe(true));
      if (source === 'server') {
        expect(client.getQueryData([QueryKeys.mcpServers])['stable-server-key']).toMatchObject({
          dbId: 'stable-server-id',
          consumeOnly: false,
          title: '新 MCP',
        });
      }
    } finally {
      hook.unmount();
      client.clear();
    }
  },
);
