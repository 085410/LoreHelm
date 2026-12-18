const { getMCPDisplayName } = require('../../src/components/MCP/display');
const { getSelectedServerIcons } = require('../../src/components/MCP/mcpServerUtils');

test('selected server display and icon tooltip use projected business names without changing identity', () => {
  const server = {
    serverName: 'rate-mcp-stable-identity',
    config: {
      sourceType: 'PLATFORM_MANAGED',
      displayName: 'LoreHelm 湖南高值热点分析',
      title: 'old title',
      iconPath: '/icon.png',
    },
  };
  expect(getMCPDisplayName(server.config, 'Unavailable')).toBe('LoreHelm 湖南高值热点分析');
  expect(getSelectedServerIcons([server]).icons[0]).toMatchObject({
    serverName: server.serverName,
    displayName: 'LoreHelm 湖南高值热点分析',
  });
  const renamed = { ...server, config: { ...server.config, displayName: '新名称' } };
  expect(getMCPDisplayName(renamed.config, 'Unavailable')).toBe('新名称');
  expect(getSelectedServerIcons([renamed]).icons[0].serverName).toBe(server.serverName);
  expect(getMCPDisplayName({}, 'Unavailable')).toBe('Unavailable');
});
