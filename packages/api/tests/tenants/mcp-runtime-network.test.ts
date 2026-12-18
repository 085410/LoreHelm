jest.mock('@langchain/mistralai', () => ({}));

import express from 'express';
import { Keyv } from 'keyv';
import mongoose from 'mongoose';
import { networkInterfaces } from 'node:os';
import { createServer } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createModels, tenantStorage } from '@lorehelm/data-schemas';
import type { Server } from 'node:http';
import type { ParsedServerConfig } from '../../src/mcp/types';
import type { MCPOAuthTokens } from '../../src/mcp/oauth';
import { MCPServersRegistry } from '../../src/mcp/registry/MCPServersRegistry';
import { MCPConnection } from '../../src/mcp/connection';
import { MCPManager } from '../../src/mcp/MCPManager';
import { FlowStateManager } from '../../src/flow/manager';

const models = createModels(mongoose);
const user = new models.User({ email: 'network@fixture.invalid', role: 'USER', provider: 'local' });
const host = Object.values(networkInterfaces())
  .flat()
  .find((item) => item && !item.internal && item.family === 'IPv4')?.address;
const registry = MCPServersRegistry.createInstance(mongoose);
const run = <T>(work: () => T): T =>
  tenantStorage.run({ tenantId: 'runtime-network-fixture', userId: user.id }, work);
let server: Server;
let port: number;
let connection: MCPConnection;
let config: ParsedServerConfig;
let allowedAddresses: string[];
let toolRequests: number;
const activeTransports = new Set<StreamableHTTPServerTransport>();

beforeEach(async () => {
  if (!host) throw new Error('A local private non-loopback address is required');
  toolRequests = 0;
  const app = express();
  app.use(express.json());
  app.all('/mcp', async (req, res) => {
    if (req.method !== 'POST') return res.status(405).end();
    if (req.body?.method === 'tools/call') toolRequests++;
    const sdk = new McpServer({ name: 'runtime-network-fixture', version: '1' });
    sdk.registerTool('read_data', {}, () => ({ content: [{ type: 'text', text: '42' }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    activeTransports.add(transport);
    res.on('close', () => {
      activeTransports.delete(transport);
      void sdk.close();
    });
    await sdk.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  server = app.listen(0, '0.0.0.0');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture port unavailable');
  port = address.port;
  config = {
    type: 'streamable-http',
    url: `http://${host}:${port}/mcp`,
    source: 'user',
    sourceType: 'PERSONAL',
    requiresOAuth: false,
  };
  allowedAddresses = [`${host}:${port}`];
  jest.spyOn(registry, 'resolveAllowlists').mockImplementation(async () => ({
    allowedAddresses: [...allowedAddresses],
    useSSRFProtection: true,
  }));
  connection = new MCPConnection({
    serverName: 'runtime-network-fixture',
    serverConfig: config,
    useSSRFProtection: true,
    allowedAddresses: [...allowedAddresses],
  });
  await run(() => connection.connectClient());
}, 15000);

afterEach(async () => {
  await connection?.disconnect();
  for (const transport of activeTransports) await transport.close();
  activeTransports.clear();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await new Promise<void>((resolve, reject) => {
      const probe = createServer();
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', () =>
        probe.close((error) => (error ? reject(error) : resolve())),
      );
    });
  }
  jest.restoreAllMocks();
});

function caller(serverConfig: ParsedServerConfig = config) {
  const manager = new MCPManager();
  const getConnection = jest.spyOn(manager, 'getConnection').mockResolvedValue(connection);
  const onDispatch = jest.fn();
  const onResult = jest.fn();
  const invoke = () =>
    run(() =>
      manager.callTool({
        serverName: 'runtime-network-fixture',
        serverConfig,
        user,
        toolName: 'read_data',
        provider: 'openai',
        flowManager: new FlowStateManager<MCPOAuthTokens | null>(new Keyv(), { ci: true }),
        onDispatch,
        onResult,
      }),
    );
  return { invoke, getConnection, onDispatch, onResult };
}

test('revoking a private-IP whitelist prevents a second call through the same live MCP connection', async () => {
  const { invoke, getConnection, onDispatch, onResult } = caller();
  await invoke();
  expect(toolRequests).toBe(1);
  expect(await connection.isConnected()).toBe(true);
  allowedAddresses = [];
  await invoke();
  expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ isError: true }));
  expect(toolRequests).toBe(1);
  expect(onDispatch).toHaveBeenCalledTimes(1);
  expect(getConnection).toHaveBeenCalledTimes(2);
  expect(registry.resolveAllowlists).toHaveBeenLastCalledWith({ userId: user.id, role: 'USER' });
});

test('an unapproved client-credentials token endpoint blocks dispatch even with an allowed MCP endpoint', async () => {
  const { invoke, onDispatch, onResult } = caller({
    ...config,
    apiKey: {
      source: 'admin',
      authorization_type: 'bearer',
      credential_source: 'OAUTH2_CLIENT_CREDENTIALS',
      client_credentials: {
        token_url: `http://${host}:${port === 65535 ? port - 1 : port + 1}/token`,
        client_id: 'isolated-fixture-client',
        client_secret: 'isolated-fixture-secret',
      },
    },
  });
  await invoke();
  expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ isError: true }));
  expect(toolRequests).toBe(0);
  expect(onDispatch).not.toHaveBeenCalled();
});
