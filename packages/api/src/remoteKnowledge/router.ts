import { Router } from 'express';
import { getTenantId } from '@lorehelm/data-schemas';
import type { OntologyGrant, RemoteKnowledgeSource } from '@lorehelm/data-provider';
import type { Request, Response } from 'express';
import type { ServerRequest } from '~/types';
import type { RemoteKnowledgeConfig } from './config';
import type { RemoteKnowledgeFetch, WikiResource } from './service';
import { remoteKnowledgeConfigs, remoteKnowledgeSourceId, RemoteKnowledgeError } from './config';
import { RemoteKnowledgeService } from './service';
import { createRemoteWikiResourceCache } from './resources';
import { readRemoteKnowledgeAssetPage } from './mcp';

const readCachedResourcePage = createRemoteWikiResourceCache();
type SourceTool = 'ask' | 'wiki_read_page';
type OntologyPurpose = 'browse' | 'enhance';

export interface RemoteKnowledgeRouterDependencies {
  authorize: (req: Request, binding: RemoteKnowledgeConfig, tool?: SourceTool) => Promise<boolean>;
  readResourcePage?: (
    req: Request,
    binding: RemoteKnowledgeConfig,
    slug: string,
  ) => Promise<string>;
  config?: () => RemoteKnowledgeConfig;
  configs?: () => RemoteKnowledgeConfig[];
  configsForTenant?: (tenantId: string) => Promise<RemoteKnowledgeConfig[]>;
  principals?: (
    userId: string,
    role: string,
  ) => Promise<
    {
      principalType: string;
      principalId?: { toString(): string } | string;
    }[]
  >;
  currentTenantId?: () => string | undefined;
  fetch?: RemoteKnowledgeFetch;
}

export interface RemoteKnowledgeAccess {
  sources: (
    req: Request,
    signal?: AbortSignal,
    purpose?: OntologyPurpose,
  ) => Promise<RemoteKnowledgeSource[]>;
  service: (
    req: Request,
    sourceId?: string,
    signal?: AbortSignal,
    tool?: SourceTool,
    purpose?: OntologyPurpose,
  ) => Promise<RemoteKnowledgeService>;
}

function requestSource(req: Request): string | undefined {
  const value = req.query.source;
  if (value === undefined) return;
  if (typeof value !== 'string')
    throw new RemoteKnowledgeError(400, 'REMOTE_KNOWLEDGE_INVALID_SOURCE');
  return remoteKnowledgeSourceId(value);
}

export function createRemoteKnowledgeAccess(
  deps: RemoteKnowledgeRouterDependencies,
): RemoteKnowledgeAccess {
  const configurations = async (tenantId: string) =>
    deps.configsForTenant?.(tenantId) ??
    (deps.configs?.() || (deps.config ? [deps.config()] : remoteKnowledgeConfigs()));
  const requestUser = (req: Request) => {
    const user = (req as ServerRequest).user;
    if (!user?.id) throw new RemoteKnowledgeError(401, 'UNAUTHORIZED');
    if (!user.tenantId || (deps.currentTenantId || getTenantId)() !== user.tenantId) {
      throw new RemoteKnowledgeError(403, 'REMOTE_KNOWLEDGE_ACCESS_DENIED');
    }
    return { user, tenantId: user.tenantId };
  };
  const legacyAllowed = async (req: Request, binding: RemoteKnowledgeConfig, tool: SourceTool) => {
    const { user } = requestUser(req);
    if (binding.access?.mode === 'roles') {
      return (
        binding.access.userIds.includes(user.id) || binding.access.roles.includes(user.role || '')
      );
    }
    return await deps.authorize(req, binding, tool);
  };
  const authorize = (req: Request, purpose: OntologyPurpose) => {
    const { user, tenantId } = requestUser(req);
    let principals: Promise<Set<string>> | undefined;
    const matches = async (grants: OntologyGrant[], sameAccess = false) => {
      if (!grants.length) return false;
      principals ??= (deps.principals?.(user.id, user.role ?? '') ?? Promise.resolve([])).then(
        (values) => new Set(values.map((value) => `${value.principalType}:${value.principalId}`)),
      );
      const keys = await principals;
      return grants.some(
        (grant) =>
          (sameAccess || purpose === 'browse' || grant.level === 'enhance') &&
          keys.has(`${grant.type}:${grant.id}`),
      );
    };
    return async (binding: RemoteKnowledgeConfig) => {
      if (binding.tenantId !== tenantId) return false;
      if (binding.workspaceDiscovered) {
        return user.role === 'ADMIN' || (await matches(binding.ontologyGrants ?? [], true));
      }
      if (binding.ontologyGrants) return await matches(binding.ontologyGrants);
      return await legacyAllowed(req, binding, 'ask');
    };
  };
  const instance = (req: Request, binding: RemoteKnowledgeConfig, signal?: AbortSignal) => {
    const { user } = requestUser(req);
    const legacyReader = deps.readResourcePage;
    let reader: ((slug: string) => Promise<string>) | undefined;
    if (binding.access?.mode === 'roles') {
      reader = (slug) => readRemoteKnowledgeAssetPage(binding, slug, signal);
    } else if (legacyReader) {
      reader = (slug) => legacyReader(req, binding, slug);
    }
    const resourceReader = reader;
    const readResources = resourceReader
      ? (slug: string, version: number) =>
          readCachedResourcePage(
            JSON.stringify([
              user.tenantId,
              user.id,
              binding.id,
              binding.baseUrl,
              binding.serverId,
              binding.assetBridge?.endpointId,
              binding.knowledgeBaseId,
              slug,
              version,
            ]),
            () => resourceReader(slug),
          )
      : undefined;
    return new RemoteKnowledgeService(binding, deps.fetch, readResources, signal);
  };
  const service: RemoteKnowledgeAccess['service'] = async (
    req,
    sourceId,
    signal,
    tool = 'ask',
    purpose = 'browse',
  ) => {
    const { tenantId } = requestUser(req);
    signal?.throwIfAborted();
    const registry = await configurations(tenantId);
    const id =
      sourceId === undefined
        ? registry[0]?.id || 'lorepier-default'
        : remoteKnowledgeSourceId(sourceId);
    const binding = registry.find((entry) => (entry.id || 'lorepier-default') === id);
    if (!binding) throw new RemoteKnowledgeError(404, 'REMOTE_KNOWLEDGE_SOURCE_NOT_FOUND');
    if (
      !(await authorize(req, purpose)(binding)) ||
      (tool === 'wiki_read_page' &&
        !(await legacyAllowed(req, binding, tool)) &&
        binding.access?.mode !== 'roles')
    ) {
      throw new RemoteKnowledgeError(403, 'REMOTE_KNOWLEDGE_ACCESS_DENIED');
    }
    signal?.throwIfAborted();
    return instance(req, binding, signal);
  };
  return {
    service,
    sources: async (req, signal, purpose = 'browse') => {
      const { tenantId } = requestUser(req);
      const allowed = authorize(req, purpose);
      const registry = await configurations(tenantId);
      const result = await Promise.allSettled(
        registry.map(async (binding) => {
          if (!(await allowed(binding))) return;
          return await instance(req, binding, signal).describe();
        }),
      );
      signal?.throwIfAborted();
      return result.flatMap((entry) =>
        entry.status === 'fulfilled' && entry.value ? [entry.value] : [],
      );
    },
  };
}

let configuredAccess: RemoteKnowledgeAccess | undefined;

export async function getAuthorizedRemoteKnowledgeSources(
  req: Request | ServerRequest,
  signal?: AbortSignal,
): Promise<RemoteKnowledgeSource[]> {
  if (!configuredAccess) throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_NOT_CONFIGURED');
  return configuredAccess.sources(req as Request, signal, 'enhance');
}

export async function getAuthorizedRemoteKnowledgeService(
  req: Request | ServerRequest,
  sourceId: string,
  signal?: AbortSignal,
): Promise<RemoteKnowledgeService> {
  if (!configuredAccess) throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_NOT_CONFIGURED');
  return configuredAccess.service(req as Request, sourceId, signal, 'ask', 'enhance');
}

function fail(res: Response, error: Error): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const known = error instanceof RemoteKnowledgeError;
  res
    .status(known ? error.statusCode : 500)
    .json({ error: known ? error.code : 'REMOTE_KNOWLEDGE_UNAVAILABLE' });
}

export function createRemoteKnowledgeRouter(deps: RemoteKnowledgeRouterDependencies): Router {
  const router = Router();
  const access = createRemoteKnowledgeAccess(deps);
  configuredAccess = access;
  const handle =
    (
      action: (service: RemoteKnowledgeService, req: Request, res: Response) => Promise<void>,
      tool: SourceTool = 'ask',
    ) =>
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'private, no-store');
      const controller = new AbortController();
      const abort = () => {
        if (!res.writableFinished) controller.abort();
      };
      req.once('aborted', abort);
      res.once('close', abort);
      try {
        await action(
          await access.service(req, requestSource(req), controller.signal, tool),
          req,
          res,
        );
      } catch (error) {
        fail(res, error as Error);
      } finally {
        req.removeListener('aborted', abort);
        res.removeListener('close', abort);
      }
    };
  router.get('/sources', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableFinished) controller.abort();
    };
    req.once('aborted', abort);
    res.once('close', abort);
    try {
      res.json(
        await access.sources(
          req,
          controller.signal,
          req.query.purpose === 'enhance' ? 'enhance' : 'browse',
        ),
      );
    } catch (error) {
      fail(res, error as Error);
    } finally {
      req.removeListener('aborted', abort);
      res.removeListener('close', abort);
    }
  });
  router.get(
    '/',
    handle(async (service, _req, res) => {
      res.json(service.source());
    }),
  );
  router.get(
    '/source',
    handle(async (service, _req, res) => {
      res.json(await service.describe());
    }),
  );
  const resources: WikiResource[] = [
    'index',
    'folders',
    'pages',
    'page',
    'graph',
    'search',
    'stats',
  ];
  for (const resource of resources) {
    router.get(
      `/${resource}`,
      handle(async (service, req, res) => {
        res.json(await service.wiki(resource, req.query));
      }),
    );
  }
  router.get(
    '/documents/:id',
    handle(async (service, req, res) => {
      res.json(await service.document(String(req.params.id)));
    }),
  );
  router.get(
    '/documents/:id/file',
    handle(async (service, req, res) => {
      await service.file(req, res, String(req.params.id));
    }),
  );
  router.get(
    '/asset',
    handle(async (service, req, res) => {
      await service.file(req, res);
    }, 'wiki_read_page'),
  );
  router.use((_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(404).json({ error: 'REMOTE_KNOWLEDGE_ROUTE_NOT_FOUND' });
  });
  return router;
}
