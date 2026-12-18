const { test, expect } = require('@jest/globals');
const { refreshSelectedToolNames } = require('../../src/components/BusinessSkills/names');

const selected = Object.freeze({
  providerKind: 'MCP_SERVER',
  providerId: 'stable-server-id',
  providerName: '原服务名',
  providerStatus: 'ACTIVE',
  toolName: 'query_air',
  currentFingerprint: 'reviewed-fingerprint',
  description: 'Reviewed semantics',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  sourceType: 'TENANT',
  mappedCapabilityKeys: [],
});

test('refreshes a selected tool name without adopting new metadata or changing its reviewed contract', () => {
  const live = {
    ...selected,
    providerName: '新服务名',
    mappedCapabilityKeys: ['another-capability'],
  };
  const result = refreshSelectedToolNames([selected], [live]);
  expect(result).toEqual([{ ...selected, providerName: '新服务名' }]);
  expect(result[0].inputSchema).toBe(selected.inputSchema);
  expect(selected.providerName).toBe('原服务名');
});

test.each(
  [
    [],
    [{ ...selected, providerName: '停用服务', providerStatus: 'DISABLED' }],
    [{ ...selected, providerName: '新接口服务', currentFingerprint: 'changed-contract' }],
    [{ ...selected, providerName: '其他来源', providerKind: 'PLATFORM_CATALOG' }],
    [{ ...selected, providerName: '其他服务', providerId: 'different-server-id' }],
    [{ ...selected, providerName: '其他工具', toolName: 'query_hourly' }],
  ].map((live) => ({ live })),
)(
  'retains the historical selection when its tool is unavailable or no longer matches',
  ({ live }) => {
    expect(refreshSelectedToolNames([selected], live)[0]).toBe(selected);
  },
);
