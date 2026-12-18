import express from 'express';
import request from 'supertest';
import { Response as FetchResponse } from 'node-fetch';
import type { RequestInit } from 'node-fetch';
import type { Request, Response } from 'express';
import type { ServerRequest } from '~/types';
import type { RemoteKnowledgeConfig } from '../config';
import { requireOntologyAvailable } from '../config';
import { createRemoteKnowledgeRouter } from '../router';

const binding: RemoteKnowledgeConfig = {
  baseUrl: 'http://127.0.0.1:4280',
  publicUrl: 'https://wiki.example.test',
  knowledgeBaseId: '11111111-1111-4111-8111-111111111111',
  serviceIdentifier: 'lorepier-knowledge',
  serverId: '6ae9e448ee1294e5c775120b',
  mcpEndpointId: '22222222-2222-4222-8222-222222222222',
  tenantId: 'tenant-a',
  apiKey: 'private-guard-test-key',
  name: 'Test remote Wiki',
  timeoutMs: 500,
};

interface GuardOptions {
  authenticated?: boolean;
  userTenant?: string;
  contextTenant?: string | null;
  denyAsk?: boolean;
  denyWiki?: boolean;
}

function guardedApp(options: GuardOptions = {}) {
  const app = express();
  const authorize = jest.fn(
    async (_req: Request, _binding: RemoteKnowledgeConfig, tool?: 'ask' | 'wiki_read_page') =>
      tool === 'wiki_read_page' ? !options.denyWiki : !options.denyAsk,
  );
  const fetch = jest.fn(async (_url: string, _init: RequestInit) => new FetchResponse('{}'));
  const readResourcePage = jest.fn(
    async (_req: Request, _binding: RemoteKnowledgeConfig, _slug: string) => 'resource-result',
  );
  app.use((req, _res, next) => {
    if (options.authenticated !== false) {
      (req as ServerRequest).user = {
        id: 'user-a',
        tenantId: options.userTenant ?? binding.tenantId,
      } as ServerRequest['user'];
    }
    next();
  });
  app.use(
    createRemoteKnowledgeRouter({
      config: () => binding,
      currentTenantId: () => {
        if (options.contextTenant === null) return undefined;
        return options.contextTenant ?? binding.tenantId;
      },
      authorize,
      fetch,
      readResourcePage,
    }),
  );
  return { app, authorize, fetch, readResourcePage };
}

const protectedRoutes = [
  '/',
  '/page?slug=entity/air-quality',
  '/graph',
  '/documents/source-document',
  '/documents/source-document/file',
  '/asset?slug=entity/air-quality&path=resource%3A%2F%2Fprivate-image',
];

test('maintenance blocks browse and management before dispatch', async () => {
  const env = jest.replaceProperty(process, 'env', { ...process.env });
  try {
    delete process.env.LOREHELM_ONTOLOGY_MAINTENANCE;
    const { app: knowledge, authorize, fetch } = guardedApp();
    const app = express();
    const discover = jest.fn((_req: Request, res: Response): void => {
      res.sendStatus(204);
    });
    app.use(requireOntologyAvailable);
    app.post('/connection/discover', discover);
    app.use(knowledge);

    const graph = await request(app).get('/graph').expect(503);
    expect(graph.body).toEqual({ error: 'REMOTE_KNOWLEDGE_MAINTENANCE' });
    expect(graph.headers['cache-control']).toBe('private, no-store');
    await request(app).post('/connection/discover').expect(503);
    expect(authorize).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(discover).not.toHaveBeenCalled();

    process.env.LOREHELM_ONTOLOGY_MAINTENANCE = 'false';
    await request(app).post('/connection/discover').expect(204);
    expect(discover).toHaveBeenCalledTimes(1);
  } finally {
    env.restore();
  }
});

describe.each(protectedRoutes)('remote knowledge guard for GET %s', (route) => {
  test.each([
    { name: 'missing login', options: { authenticated: false }, status: 401 },
    { name: 'missing tenant', options: { userTenant: '' }, status: 403 },
    {
      name: 'another tenant using the same service name',
      options: { userTenant: 'tenant-b' },
      status: 403,
    },
    { name: 'missing async tenant context', options: { contextTenant: null }, status: 403 },
    { name: 'different async tenant context', options: { contextTenant: 'tenant-b' }, status: 403 },
  ])('rejects $name before ACL, REST, or MCP dispatch', async ({ options, status }) => {
    const { app, authorize, fetch, readResourcePage } = guardedApp(options);
    const result = await request(app).get(route).expect(status);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.body).toEqual({
      error: status === 401 ? 'UNAUTHORIZED' : 'REMOTE_KNOWLEDGE_ACCESS_DENIED',
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(readResourcePage).not.toHaveBeenCalled();
    expect(JSON.stringify(result.body)).not.toContain(binding.apiKey);
  });

  test('denied ask permission prevents REST and MCP dispatch', async () => {
    const { app, authorize, fetch, readResourcePage } = guardedApp({ denyAsk: true });
    const result = await request(app).get(route).expect(403);
    expect(result.body.error).toBe('REMOTE_KNOWLEDGE_ACCESS_DENIED');
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(authorize.mock.calls[0][1]).toBe(binding);
    expect(authorize.mock.calls[0][2]).toBe('ask');
    expect(fetch).not.toHaveBeenCalled();
    expect(readResourcePage).not.toHaveBeenCalled();
  });
});

test('resource images additionally require wiki_read_page permission before either transport', async () => {
  const { app, authorize, fetch, readResourcePage } = guardedApp({ denyWiki: true });
  await request(app)
    .get('/asset?slug=entity/air-quality&path=resource%3A%2F%2Fprivate-image')
    .expect(403);
  expect(authorize.mock.calls.map((call) => call[2])).toEqual(['ask', 'wiki_read_page']);
  expect(fetch).not.toHaveBeenCalled();
  expect(readResourcePage).not.toHaveBeenCalled();
});

test.each(['/ASSET', '/asset/', '/AsSeT/'])(
  'resource aliases %s retain the Wiki tool permission requirement',
  async (path) => {
    const { app, authorize, fetch, readResourcePage } = guardedApp({ denyWiki: true });
    await request(app)
      .get(path)
      .query({ slug: 'entity/air-quality', path: 'resource://private-image' })
      .expect(403);
    expect(authorize.mock.calls.map((call) => call[2])).toEqual(['ask', 'wiki_read_page']);
    expect(fetch).not.toHaveBeenCalled();
    expect(readResourcePage).not.toHaveBeenCalled();
  },
);

test('client-supplied tenant and server identifiers never replace the server binding', async () => {
  const { app, authorize, fetch, readResourcePage } = guardedApp({ denyWiki: true });
  const result = await request(app)
    .get('/?tenantId=tenant-b&serverId=other-server&serviceIdentifier=lorepier-knowledge')
    .expect(200);
  expect(authorize.mock.calls.map((call) => call[2])).toEqual(['ask']);
  expect(authorize.mock.calls[0][1]).toBe(binding);
  expect(result.body.knowledgeBaseId).toBe(binding.knowledgeBaseId);
  expect(result.body.serviceIdentifier).toBe('lorepier-knowledge');
  expect(fetch).not.toHaveBeenCalled();
  expect(readResourcePage).not.toHaveBeenCalled();
});
