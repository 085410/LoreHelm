import path from 'node:path';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { execFileSync } from 'node:child_process';
import { Types } from 'mongoose';
import { filterChatMCPServerConfigs, UserMCPPreferenceService } from '../../src/mcp/enablement';
import {
  normalizeMCPToolInputSchema,
  readMcpAuthoringToolMetadata,
  readMcpToolMetadata,
  sanitizeMCPToolInputSchema,
} from '../../src/mcp/metadata';
import type { MCPServerDocument } from '@lorehelm/data-schemas';
import type { TMCPEnablementServer } from '@lorehelm/data-provider';

const server: TMCPEnablementServer = {
  serverId: 'authorized-id',
  serverName: 'source',
  sourceType: 'TENANT_MANAGED',
  serverEnabled: true,
  discoveryStatus: 'ready',
  tools: [{ name: 'read_data', enabled: true }],
};
const configs = { source: { dbId: 'authorized-id' }, unrelated: { dbId: 'other-id' }, yaml: {} };
test('chat requires the exact authorized service identity and an enabled authorized tool', () => {
  expect(filterChatMCPServerConfigs(configs, { servers: [server] })).toEqual({
    source: configs.source,
  });
  expect(
    filterChatMCPServerConfigs(configs, { servers: [{ ...server, serverId: 'foreign-id' }] }),
  ).toEqual({});
  expect(
    filterChatMCPServerConfigs(configs, { servers: [{ ...server, serverName: 'unrelated' }] }),
  ).toEqual({});
});
test.each([
  { serverEnabled: false },
  { healthStatus: 'UNAVAILABLE' },
  { healthStatus: 'UNAVAILABLE', discoveryStatus: 'unavailable', tools: [] },
  { tools: [] },
  { tools: [{ name: 'read_data', enabled: false }] },
])('authorized but unusable source is not a chat candidate: %j', (change) => {
  expect(filterChatMCPServerConfigs(configs, { servers: [{ ...server, ...change }] })).toEqual({});
});
test('an authorized unavailable service stays available for connection or authentication recovery', () => {
  expect(
    filterChatMCPServerConfigs(configs, {
      servers: [{ ...server, discoveryStatus: 'unavailable', tools: [] }],
    }),
  ).toEqual({ source: configs.source });
});

test('the service list resolves healthy inventory within one discovery budget even if other servers hang', async () => {
  jest.useFakeTimers();
  try {
    const tenantId = 'tenant';
    const records = [
      'slow-authorized',
      'healthy',
      'slow-without-tool-grant',
      'denied',
      'known-offline',
    ].map(
      (serverName) =>
        ({
          _id: new Types.ObjectId(),
          tenantId,
          serverName,
          ...(serverName === 'known-offline' && {
            health: { status: 'UNAVAILABLE', checkedAt: new Date() },
          }),
        }) as MCPServerDocument,
    );
    const discoverTools = jest.fn(({ server }: { server: MCPServerDocument }) =>
      server.serverName === 'healthy'
        ? Promise.resolve([{ name: 'read_data' }, { name: 'denied_tool' }])
        : new Promise<never>(() => {}),
    );
    const service = new UserMCPPreferenceService(
      {
        canUseServer: async (_user, server) => server._id !== records[3]._id,
        getAllowedTools: async () => ['read_data'],
        hasToolGrant: async (_user, server) =>
          server._id === records[0]._id || server._id === records[4]._id,
      },
      {
        listMCPServers: async () => records,
        findUserMCPPreference: async () => null,
        setUserMCPPreference: jest.fn(),
        deleteDefaultUserMCPPreference: jest.fn(),
        isMCPServerRuntimeEnabled: async () => true,
        discoverTools,
      },
    );
    const requester = { id: 'user', tenantId, role: 'USER' };
    const inventory = service.listEnablement(requester, undefined, 'center');
    await jest.advanceTimersByTimeAsync(0);
    expect(discoverTools.mock.calls.map(([{ server }]) => server.serverName)).toEqual([
      'slow-authorized',
      'healthy',
      'slow-without-tool-grant',
    ]);
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(inventory).resolves.toEqual({
      servers: [
        expect.objectContaining({
          serverName: 'slow-authorized',
          discoveryStatus: 'unavailable',
          tools: [],
        }),
        expect.objectContaining({
          serverName: 'healthy',
          discoveryStatus: 'ready',
          tools: [expect.objectContaining({ name: 'read_data' })],
        }),
        expect.objectContaining({
          serverName: 'known-offline',
          discoveryStatus: 'unavailable',
          tools: [],
        }),
      ],
    });
    discoverTools.mockClear().mockResolvedValue([{ name: 'read_data' }]);
    const chatInventory = await service.listEnablement(requester, undefined, 'chat');
    expect(chatInventory.servers.map((row) => row.serverName)).not.toContain('known-offline');
    expect(discoverTools.mock.calls.map(([{ server }]) => server.serverName)).not.toContain(
      'known-offline',
    );
  } finally {
    jest.useRealTimers();
  }
});

test('MCP Center replaces old tool names with the current official catalog while applying each user’s grants', async () => {
  const tenantId = 'tenant';
  const catalogId = new Types.ObjectId();
  const distributed = {
    _id: new Types.ObjectId(),
    catalogId,
    tenantId,
    serverName: 'rate-weather-forecast',
    sourceType: 'PLATFORM_MANAGED',
  } as MCPServerDocument;
  const connectionTemplate = { type: 'streamable-http', url: 'https://fixture.invalid/mcp' };
  const oldNames = ['get_forecast', 'get_current', 'get_today', 'search_city', 'list_cities'];
  const newNames = ['list_weather_realtime_latest', 'query_weather_daily_forecast'];
  const contracts = (names: string[]) =>
    names.map((name) => ({ name, inputSchema: { type: 'object' } }));
  const getMCPServerTools = jest.fn(async () =>
    Object.fromEntries(
      oldNames.map((name) => [
        `${name}_mcp_${distributed.serverName}`,
        { function: { name, parameters: { type: 'object' } } },
      ]),
    ),
  );
  const discoverServerTools = jest.fn();
  const logger = { warn: jest.fn() };
  const catalog = {
    key: distributed.serverName,
    status: 'ACTIVE',
    connectionTemplate,
    toolInventory: { connectionFingerprint: '', tools: contracts(oldNames) },
  };
  const findMCPServiceCatalogById = async () => catalog;
  const dependencies: Record<string, unknown> = {
    'node:crypto': require('node:crypto'),
    '@lorehelm/data-provider': { Constants: { mcp_delimiter: '_mcp_' } },
    '@lorehelm/data-schemas': { logger },
    '@lorehelm/api': {
      normalizeMCPToolInputSchema,
      readMcpAuthoringToolMetadata,
      readMcpToolMetadata,
      sanitizeMCPToolInputSchema,
    },
    '~/config': {
      getMCPServersRegistry: () => ({
        getTenantServerConfigById: async () => connectionTemplate,
        decodePlatformTemplate: async (template: object) => template,
      }),
      getMCPManager: () => ({ discoverServerTools }),
    },
    '~/models': { findMCPServiceCatalogById },
    '~/server/services/Config': { getMCPServerTools },
  };
  const loadService = (file: string) => {
    const module = { exports: {} };
    runInNewContext(
      readFileSync(path.resolve(__dirname, '../../../../api/server/services', file), 'utf8'),
      {
        module,
        require: (name: string) => {
          if (!(name in dependencies)) throw new Error(`Unexpected dependency ${name}`);
          return dependencies[name];
        },
      },
    );
    return module.exports;
  };
  const products = loadService(
    'AgentProductMCPDiscovery.js',
  ) as typeof import('../../../../api/server/services/AgentProductMCPDiscovery.js');
  dependencies['./AgentProductMCPDiscovery'] = products;
  const { discoverMCPToolsForPermissionManagement } = loadService(
    'MCPPermissionDiscovery.js',
  ) as typeof import('../../../../api/server/services/MCPPermissionDiscovery.js');
  catalog.toolInventory = products.createMCPProductToolInventory(
    connectionTemplate,
    contracts(oldNames),
  );

  const service = new UserMCPPreferenceService(
    {
      canUseServer: async () => true,
      hasToolGrant: async () => true,
      getAllowedTools: async (user, _server, names) =>
        names.filter((name) =>
          (user.id === 'member' ? [...oldNames, ...newNames] : [newNames[0]]).includes(name),
        ),
    },
    {
      listMCPServers: async () => [distributed],
      findUserMCPPreference: async () => null,
      setUserMCPPreference: jest.fn(),
      deleteDefaultUserMCPPreference: jest.fn(),
      isMCPServerRuntimeEnabled: async () => true,
      discoverTools: discoverMCPToolsForPermissionManagement,
    },
  );
  const requester = { id: 'member', tenantId, role: 'USER' };
  const listed = async (id = requester.id) =>
    (await service.listEnablement({ ...requester, id }, undefined, 'center')).servers[0];
  expect((await listed()).tools.map(({ name }) => name)).toEqual(oldNames);

  catalog.toolInventory = products.createMCPProductToolInventory(
    connectionTemplate,
    contracts(newNames),
  );
  expect((await listed()).tools.map(({ name }) => name)).toEqual(newNames);
  expect((await listed('restricted')).tools.map(({ name }) => name)).toEqual([newNames[0]]);

  catalog.connectionTemplate = { ...connectionTemplate, url: 'https://changed.invalid/mcp' };
  expect(await listed()).toMatchObject({ discoveryStatus: 'unavailable', tools: [] });
  expect(getMCPServerTools).not.toHaveBeenCalled();
  expect(discoverServerTools).not.toHaveBeenCalled();
});

test('real controller and tenant ACL separate creator ownership from grants to other accounts', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, 'fixtures/mcp-visibility.cjs')],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED: real controller and Mongo ACL');
  expect(output).toContain('port released');
}, 65000);
