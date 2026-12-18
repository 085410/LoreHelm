import express from 'express';
import request from 'supertest';
import { createServer } from 'node:http';
import type { Request } from 'express';
import type { AddressInfo } from 'node:net';
import type { ServerRequest } from '~/types';
import type { RemoteKnowledgeConfig } from '../config';
import { RemoteKnowledgeError, remoteKnowledgeConfig } from '../config';
import { RemoteKnowledgeService, remoteWikiPath, remoteWikiSlug } from '../service';
import { createRemoteKnowledgeRouter } from '../router';

const kb = '11111111-1111-4111-8111-111111111111';
const config: RemoteKnowledgeConfig = {
  baseUrl: 'http://127.0.0.1:4280',
  publicUrl: 'https://wiki.example.test',
  knowledgeBaseId: kb,
  serviceIdentifier: 'lorepier-knowledge',
  mcpEndpointId: '22222222-2222-4222-8222-222222222222',
  serverId: '6ae9e448ee1294e5c775120b',
  tenantId: 'tenant-a',
  apiKey: 'server-only-test-key',
  name: 'LorePier 知识库',
  timeoutMs: 500,
};

describe('remote knowledge target and input boundaries', () => {
  const env: NodeJS.ProcessEnv = {
    LOREPIER_WIKI_TENANT_ID: config.tenantId,
    LOREPIER_WIKI_KB_ID: config.knowledgeBaseId,
    LOREPIER_WIKI_MCP_ENDPOINT_ID: config.mcpEndpointId,
    LOREPIER_WIKI_MCP_SERVER_ID: config.serverId,
  };

  test.each([
    'file:///etc/passwd',
    'http://user:password@127.0.0.1:4280',
    'http://127.0.0.1:4280/another-path',
    'http://127.0.0.1:4280?target=other',
  ])('rejects non-origin configuration %s', (baseUrl) => {
    expect(() => remoteKnowledgeConfig({ ...env, LOREPIER_WIKI_BASE_URL: baseUrl })).toThrow(
      RemoteKnowledgeError,
    );
  });

  test('requires a tenant and a concrete MCP server binding', () => {
    expect(() => remoteKnowledgeConfig({})).toThrow('REMOTE_KNOWLEDGE_NOT_CONFIGURED');
    expect(remoteKnowledgeConfig(env).serviceIdentifier).toBe('lorepier-knowledge');
  });

  test.each(['../other', 'entity/../other', 'entity/%2e%2e/other', '//other', 'entity\\other'])(
    'rejects traversal slug %s',
    (slug) => expect(() => remoteWikiSlug(slug)).toThrow('REMOTE_KNOWLEDGE_INVALID_QUERY'),
  );

  test('encodes hierarchical Chinese slugs without changing the path shape', () => {
    expect(remoteWikiSlug('entity/空气质量')).toBe('entity/%E7%A9%BA%E6%B0%94%E8%B4%A8%E9%87%8F');
  });

  test('only forwards bounded known query fields', () => {
    const path = remoteWikiPath('pages', {
      page: '2',
      page_size: '50',
      folder_id: '',
      page_type: 'entity,concept',
      knowledge_base_id: 'other-kb',
      url: 'http://metadata/',
    });
    expect(path).toBe(
      'pages?page=2&page_size=50&page_type=entity%2Cconcept&folder_id=&sort_by=wiki_path&sort_order=asc',
    );
    expect(() => remoteWikiPath('graph', { limit: '1000000' })).toThrow();
    expect(() => remoteWikiPath('graph', { mode: 'ego' })).toThrow();
    expect(() => remoteWikiPath('search', { q: ['one', 'two'] })).toThrow();
  });

  test('metadata never serializes service credentials or internal binding', () => {
    const metadata = new RemoteKnowledgeService(config).source();
    expect(metadata.status).toBe('ready');
    expect(JSON.stringify(metadata)).not.toMatch(/server-only-test-key|tenant-a|6ae9e448/);
    expect(metadata.wikiUrl).toContain(`${kb}?tab=wiki`);
  });
});

describe('authenticated, tenant-bound remote knowledge routes', () => {
  function app({
    userTenant = 'tenant-a',
    currentTenant = 'tenant-a',
    allowed = true,
    authenticated = true,
  } = {}) {
    const server = express();
    const authorize = jest.fn(async (_req: Request, _binding: RemoteKnowledgeConfig) => allowed);
    server.use((req, _res, next) => {
      if (authenticated) {
        (req as ServerRequest).user = {
          id: 'user-a',
          tenantId: userTenant,
        } as ServerRequest['user'];
      }
      next();
    });
    server.use(
      createRemoteKnowledgeRouter({
        config: () => config,
        currentTenantId: () => currentTenant,
        authorize,
      }),
    );
    return { server, authorize };
  }

  test('denies unauthenticated requests before authorization', async () => {
    const { server, authorize } = app({ authenticated: false });
    await request(server).get('/').expect(401);
    expect(authorize).not.toHaveBeenCalled();
  });

  test.each([{ userTenant: 'tenant-b' }, { currentTenant: 'tenant-b' }, { allowed: false }])(
    'denies wrong tenant or denied MCP ACL %j',
    async (options) => {
      const { server } = app(options);
      const result = await request(server).get('/graph').expect(403);
      expect(result.body).toEqual({ error: 'REMOTE_KNOWLEDGE_ACCESS_DENIED' });
    },
  );

  test('passes the concrete server binding to the native MCP adapter', async () => {
    const { server, authorize } = app();
    const result = await request(server).get('/').expect(200);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(authorize.mock.calls[0][1]).toMatchObject({
      serverId: config.serverId,
      tenantId: config.tenantId,
    });
  });

  test('exposes no write routes', async () => {
    const { server } = app();
    await request(server).post('/pages').send({ title: 'change' }).expect(404);
    await request(server).delete('/page?slug=entity/x').expect(404);
  });

  test('unknown upstream-looking paths return JSON 404 without falling through to the SPA', async () => {
    const { server, authorize } = app();
    const result = await request(server).get('/knowledgebase/another-kb/wiki/pages').expect(404);
    expect(result.body).toEqual({ error: 'REMOTE_KNOWLEDGE_ROUTE_NOT_FOUND' });
    expect(authorize).not.toHaveBeenCalled();
  });
});

describe('real remote HTTP connector', () => {
  const reference = 'resource://AbCdEfGhIjKlMnOpQrStUv';
  const imageContent = Buffer.from('89504e470d0a1a0a', 'hex');
  const upstream = createServer((req, res) => {
    if (req.url === '/r/AbCdEfGhIjKlMnOpQrStUv') {
      if (req.headers['x-api-key']) {
        res.writeHead(403).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' }).end(imageContent);
      return;
    }
    if (req.headers['x-api-key'] !== config.apiKey) {
      res.writeHead(401).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (req.url?.includes('/wiki/pages/entity/image')) {
      res.end(
        JSON.stringify({
          knowledge_base_id: kb,
          slug: 'entity/image',
          version: 1,
          content: `![表格](${reference})`,
        }),
      );
      return;
    }
    if (req.url === '/api/v1/knowledge/doc-a') {
      res.end(JSON.stringify({ data: { id: 'doc-a', knowledge_base_id: kb, file_type: 'pdf' } }));
      return;
    }
    if (req.url === '/api/v1/knowledge/doc-a/preview') {
      res.writeHead(200, { 'Content-Type': 'application/pdf' }).end('%PDF-1.4\nfixture');
      return;
    }
    if (req.url?.includes('/wiki/pages/entity/table')) {
      res.end(
        JSON.stringify({
          knowledge_base_id: kb,
          slug: 'entity/table',
          content: '| 名称 | 数值 |\n|---|---|\n| 氯仿 | 102 |',
          source_refs: null,
          in_links: null,
          out_links: null,
        }),
      );
      return;
    }
    if (req.url?.includes('/wiki/pages/entity/foreign')) {
      res.end(JSON.stringify({ knowledge_base_id: 'other-kb', slug: 'entity/foreign' }));
      return;
    }
    if (req.url === '/api/v1/knowledge/foreign-document') {
      res.end(
        JSON.stringify({
          data: { id: 'foreign-document', knowledge_base_id: 'other-kb', file_path: 'secret' },
        }),
      );
      return;
    }
    if (req.url?.includes('/wiki/search')) {
      res.writeHead(403).end(JSON.stringify({ error: 'upstream secret debug information' }));
      return;
    }
    if (req.url?.includes('/wiki/graph')) {
      res.writeHead(302, { Location: 'http://169.254.169.254/' }).end();
      return;
    }
    res.writeHead(404).end('{}');
  });
  let service: RemoteKnowledgeService;
  let boundConfig: RemoteKnowledgeConfig;
  beforeAll(async () => {
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const port = (upstream.address() as AddressInfo).port;
    boundConfig = { ...config, baseUrl: `http://127.0.0.1:${port}` };
    service = new RemoteKnowledgeService(boundConfig);
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      upstream.close((error) => (error ? reject(error) : resolve())),
    );
    expect(upstream.listening).toBe(false);
  });

  test('preserves table content and normalizes null link arrays', async () => {
    const page = await service.wiki('page', { slug: 'entity/table' });
    expect(page).toMatchObject({
      content: '| 名称 | 数值 |\n|---|---|\n| 氯仿 | 102 |',
      source_refs: [],
      in_links: [],
      out_links: [],
    });
  });

  test('rejects pages and documents from a different knowledge base', async () => {
    await expect(service.wiki('page', { slug: 'entity/foreign' })).rejects.toMatchObject({
      statusCode: 502,
    });
    await expect(service.document('foreign-document')).rejects.toMatchObject({ statusCode: 404 });
  });

  test('never follows redirects and never exposes upstream error content', async () => {
    await expect(service.wiki('graph', {})).rejects.toMatchObject({
      code: 'REMOTE_KNOWLEDGE_UNAVAILABLE',
    });
    await expect(service.wiki('search', { q: 'test' })).rejects.toMatchObject({
      code: 'REMOTE_KNOWLEDGE_CREDENTIAL_REJECTED',
    });
  });

  test('streams source PDF and signed page images without forwarding a credential to a capability', async () => {
    const app = express();
    app.use((req, _res, next) => {
      (req as ServerRequest).user = {
        id: 'stream-test-user',
        tenantId: config.tenantId,
      } as ServerRequest['user'];
      next();
    });
    app.use(
      createRemoteKnowledgeRouter({
        config: () => boundConfig,
        currentTenantId: () => config.tenantId,
        authorize: async () => true,
        readResourcePage: async () =>
          `<wiki_page><content>\n![表格](${config.publicUrl}/r/AbCdEfGhIjKlMnOpQrStUv)\n</content></wiki_page>`,
      }),
    );
    const pdf = await request(app).get('/documents/doc-a/file').expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.headers['content-security-policy']).toContain('sandbox');
    const image = await request(app)
      .get('/asset')
      .query({ slug: 'entity/image', path: reference })
      .expect(200);
    expect(image.headers['content-type']).toContain('image/png');
    expect(image.body).toEqual(imageContent);
    await request(app)
      .get('/asset')
      .query({ slug: 'entity/image', path: `${reference}Suffix` })
      .expect(404);
  });
});
