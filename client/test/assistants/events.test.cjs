const { beforeAll, afterAll, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const express = require('express');
const net = require('node:net');
const { QueryClient, QueryClientProvider, useQuery } = require('@tanstack/react-query');
const { renderHook, cleanup, waitFor, act } = require('@testing-library/react');

let server;
let port;
let provider;
let useAgentStateEvents;
let agent = { id: 'agent_shared', name: '初始配置' };
let connections = 0;
const streams = new Set();
const clients = [];
const previousBrowser = process.browser;
const base = document.createElement('base');

beforeAll(async () => {
  const app = express();
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', window.location.origin);
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.get('/api/agents/events', (req, res) => {
    expect(req.headers.authorization).toBe('Bearer fixture-token');
    res.setHeader('Content-Type', 'text/event-stream');
    res.flushHeaders();
    res.write(': connected\n\n');
    connections++;
    streams.add(res);
    res.on('close', () => streams.delete(res));
  });
  app.get('/api/agents/agent_shared/expanded', (_req, res) => res.json(agent));
  server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  port = server.address().port;
  process.browser = true;
  base.href = `http://127.0.0.1:${port}/`;
  document.head.append(base);
  provider = require('@lorehelm/data-provider');
  provider.setTokenHeader('fixture-token');
  ({ useAgentStateEvents } = require('../../src/hooks/Agents/useAgentStateEvents'));
});

afterEach(async () => {
  cleanup();
  clients.forEach((client) => client.clear());
  await waitFor(() => expect(streams.size).toBe(0));
});

afterAll(async () => {
  provider.setTokenHeader(undefined);
  if (previousBrowser === undefined) delete process.browser;
  else process.browser = previousBrowser;
  base.remove();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => probe.close(resolve));
});

function mount(enabled) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  for (const key of [
    provider.QueryKeys.agents,
    provider.QueryKeys.agentInventory,
    provider.QueryKeys.agentKnowledgeBases,
  ]) {
    client.setQueryData([key], []);
  }
  return {
    client,
    ...renderHook(
      () => {
        useAgentStateEvents(enabled);
        return useQuery(
          [provider.QueryKeys.agent, 'agent_shared', 'expanded'],
          () => provider.dataService.getExpandedAgentById({ agent_id: 'agent_shared' }),
          { enabled },
        );
      },
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    ),
  };
}

test('real SSE refreshes details, reconnects and catches updates missed during disconnect', async () => {
  const { client, result, unmount } = mount(true);
  await waitFor(() => expect(result.current.data?.name).toBe('初始配置'));
  await waitFor(() => expect(streams.size).toBe(1));
  agent = { ...agent, name: '其他管理员已保存' };
  await act(async () => {
    for (const response of streams)
      response.write('event: AGENT_STATE_CHANGED\ndata: {"type":"AGENT_STATE_CHANGED"}\n\n');
  });
  await waitFor(() => expect(result.current.data?.name).toBe(agent.name));
  for (const key of [
    provider.QueryKeys.agents,
    provider.QueryKeys.agentInventory,
    provider.QueryKeys.agentKnowledgeBases,
  ]) {
    expect(client.getQueryState([key]).isInvalidated).toBe(true);
  }
  agent = { ...agent, name: '断线期间的新配置' };
  await act(async () => {
    for (const response of streams) response.end();
  });
  await waitFor(() => expect(connections).toBe(2), { timeout: 4000 });
  await waitFor(() => expect(result.current.data?.name).toBe(agent.name));
  unmount();
  await waitFor(() => expect(streams.size).toBe(0));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1100)));
  expect(connections).toBe(2);
}, 10000);

test('disabled event subscriptions do not open a connection', async () => {
  const before = connections;
  const { unmount } = mount(false);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(connections).toBe(before);
  unmount();
});
