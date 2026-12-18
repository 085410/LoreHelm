import express from 'express';
import request from 'supertest';
import { Response as FetchResponse } from 'node-fetch';
import type { Request, Express } from 'express';
import type { RequestInit } from 'node-fetch';
import type { ServerRequest } from '~/types';
import type { RemoteKnowledgeConfig } from '../config';
import { remoteKnowledgeConfigs } from '../config';
import { createRemoteKnowledgeRouter, createRemoteKnowledgeAccess } from '../router';
import { RemoteKnowledgeService } from '../service';

const primary: RemoteKnowledgeConfig = {
  id: 'lorepier-default',
  name: 'LorePier 知识库',
  baseUrl: 'http://127.0.0.1:4280',
  publicUrl: 'https://wiki.example.test',
  knowledgeBaseId: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-a',
  serviceIdentifier: 'lorepier-knowledge',
  serverId: '6ae9e448ee1294e5c775120b',
  mcpEndpointId: '22222222-2222-4222-8222-222222222222',
  apiKey: 'primary-private-key',
  timeoutMs: 500,
};
const secondary: RemoteKnowledgeConfig = {
  ...primary,
  id: 'environmental-documents',
  name: '环保文档知识库',
  knowledgeBaseId: 'd5afc024-3d29-47c7-b848-12e60e4dd129',
  apiKey: 'secondary-private-key',
  serviceIdentifier: '',
  serverId: '',
  mcpEndpointId: '',
  access: { mode: 'roles', roles: ['ADMIN'], userIds: [] },
};

function routerApp({
  role = 'ADMIN',
  tenant = 'tenant-a',
  allowMCP = true,
  offlinePrimary = false,
} = {}) {
  const app: Express = express();
  const authorize = jest.fn(async (_req: Request, _config: RemoteKnowledgeConfig) => allowMCP);
  const fetch = jest.fn(async (url: string, init: RequestInit) => {
    const isPrimary = url.includes(primary.knowledgeBaseId);
    const selected = isPrimary ? primary : secondary;
    if (offlinePrimary && isPrimary) throw new Error('remote offline');
    expect(init.headers).toMatchObject({ 'X-API-Key': selected.apiKey });
    const data = (() => {
      if (url.includes('/wiki/stats'))
        return { total_pages: isPrimary ? 263 : 39, recent_updates: [] };
      if (url.includes('/wiki/pages/'))
        return {
          knowledge_base_id: selected.knowledgeBaseId,
          slug: 'entity/test',
          content: 'Selected source content',
        };
      return {
        data: {
          id: selected.knowledgeBaseId,
          name: selected.name,
          knowledge_count: isPrimary ? 10 : 2,
          capabilities: { wiki: true, graph: false, vector: true, keyword: false },
        },
      };
    })();
    return new FetchResponse(JSON.stringify(data), {
      headers: { 'Content-Type': 'application/json' },
    });
  });
  app.use((req, _res, next) => {
    (req as ServerRequest).user = { id: 'user-a', tenantId: tenant, role } as ServerRequest['user'];
    next();
  });
  app.use(
    createRemoteKnowledgeRouter({
      configs: () => [primary, secondary],
      currentTenantId: () => tenant,
      authorize,
      fetch,
    }),
  );
  return { app, authorize, fetch };
}

describe('trusted multi-source knowledge catalog', () => {
  test('returns two independently authorized real source descriptions without credentials', async () => {
    const { app } = routerApp();
    const result = await request(app).get('/sources').expect(200);
    expect(result.body.map((entry: { id: string }) => entry.id)).toEqual([
      'lorepier-default',
      'environmental-documents',
    ]);
    expect(result.body[1]).toMatchObject({
      name: '环保文档知识库',
      wikiPageCount: 39,
      documentCount: 2,
      wikiEnabled: true,
      graphEnabled: true,
      capabilities: { entityGraph: false },
    });
    expect(JSON.stringify(result.body)).not.toMatch(
      /primary-private-key|secondary-private-key|serverId|tenant-a/,
    );
  });

  test('an MCP deny does not grant or suppress the separate explicitly authorized role source', async () => {
    const { app, authorize } = routerApp({ allowMCP: false });
    const result = await request(app).get('/sources').expect(200);
    expect(result.body.map((entry: { id: string }) => entry.id)).toEqual([
      'environmental-documents',
    ]);
    expect(authorize.mock.calls.every(([, config]) => config.id === primary.id)).toBe(true);
    await request(app).get('/page').query({ source: primary.id, slug: 'entity/test' }).expect(403);
    await request(app)
      .get('/page')
      .query({ source: secondary.id, slug: 'entity/test' })
      .expect(200);
  });

  test('normal users cannot gain the ADMIN source by specifying a source ID or role query', async () => {
    const { app, fetch } = routerApp({ role: 'USER' });
    const result = await request(app).get('/sources').expect(200);
    expect(result.body.map((entry: { id: string }) => entry.id)).toEqual(['lorepier-default']);
    fetch.mockClear();
    await request(app)
      .get('/page')
      .query({ source: secondary.id, slug: 'entity/test', role: 'ADMIN', tenantId: 'tenant-a' })
      .expect(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  test('another tenant receives an empty catalog and cannot select either source', async () => {
    const { app, fetch, authorize } = routerApp({ tenant: 'tenant-b' });
    expect((await request(app).get('/sources').expect(200)).body).toEqual([]);
    await request(app)
      .get('/page')
      .query({ source: secondary.id, slug: 'entity/test' })
      .expect(403);
    expect(fetch).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });

  test('an offline source remains marked unavailable without discarding the healthy source', async () => {
    const { app } = routerApp({ offlinePrimary: true });
    const result = await request(app).get('/sources').expect(200);
    expect(result.body.map((entry: { status: string }) => entry.status)).toEqual([
      'unavailable',
      'ready',
    ]);
  });

  test('selects only trusted source IDs and the corresponding credential and KB', async () => {
    const { app, fetch } = routerApp();
    await request(app)
      .get('/page')
      .query({
        source: secondary.id,
        slug: 'entity/test',
        baseUrl: 'http://169.254.169.254',
        apiKey: 'forged',
      })
      .expect(200);
    expect(fetch.mock.calls[0][0]).toContain(
      `/knowledgebase/${secondary.knowledgeBaseId}/wiki/pages/entity/test`,
    );
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ 'X-API-Key': secondary.apiKey });
    await request(app).get('/page').query({ source: 'missing', slug: 'entity/test' }).expect(404);
    await request(app)
      .get('/page')
      .query({ source: 'http://169.254.169.254', slug: 'entity/test' })
      .expect(400);
  });
});

describe('catalog configuration and runtime abort boundary', () => {
  const entry = {
    id: secondary.id,
    name: secondary.name,
    baseUrl: secondary.baseUrl,
    knowledgeBaseId: secondary.knowledgeBaseId,
    tenantId: secondary.tenantId,
    apiKeyEnv: 'LOREPIER_ENVIRONMENTAL_WIKI_API_KEY',
    access: secondary.access,
  };
  test('reads credentials only from a server-side environment reference', () => {
    expect(
      remoteKnowledgeConfigs({
        LOREPIER_WIKI_SOURCES: JSON.stringify([entry]),
        LOREPIER_ENVIRONMENTAL_WIKI_API_KEY: 'private',
      })[0],
    ).toMatchObject({
      id: secondary.id,
      apiKey: 'private',
      serviceIdentifier: '',
      access: secondary.access,
    });
    expect(() =>
      remoteKnowledgeConfigs({
        LOREPIER_WIKI_SOURCES: JSON.stringify([{ ...entry, apiKey: 'inline-secret' }]),
      }),
    ).toThrow();
    expect(() =>
      remoteKnowledgeConfigs({ LOREPIER_WIKI_SOURCES: JSON.stringify([entry, entry]) }),
    ).toThrow();
    expect(() =>
      remoteKnowledgeConfigs({
        LOREPIER_WIKI_SOURCES: JSON.stringify([
          { ...entry, access: { mode: 'roles', roles: [], userIds: [] } },
        ]),
      }),
    ).toThrow();
  });

  test('runtime helpers recheck tenant/role and propagate cancellation into upstream fetch', async () => {
    const controller = new AbortController();
    const req: Request = Object.create(express.request);
    (req as ServerRequest).user = {
      id: 'user-a',
      tenantId: 'tenant-a',
      role: 'ADMIN',
    } as ServerRequest['user'];
    const access = createRemoteKnowledgeAccess({
      configs: () => [secondary],
      currentTenantId: () => 'tenant-a',
      authorize: async () => false,
    });
    expect((await access.service(req, secondary.id)).source().id).toBe(secondary.id);
    controller.abort();
    await expect(access.service(req, secondary.id, controller.signal)).rejects.toThrow();
    const cancelled = new RemoteKnowledgeService(
      secondary,
      async (_url, init) => {
        if (init.signal?.aborted) throw new Error('aborted');
        return new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      },
      undefined,
      controller.signal,
    );
    await expect(cancelled.wiki('stats', {})).rejects.toMatchObject({
      code: 'REMOTE_KNOWLEDGE_ABORTED',
      statusCode: 499,
    });
  });
});
