import fetch from 'node-fetch';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Response as FetchResponse, RequestInit } from 'node-fetch';
import type { Request, Response } from 'express';
import type {
  RemoteWikiPage,
  RemoteWikiPageList,
  RemoteWikiFolderList,
  RemoteWikiGraph,
  RemoteWikiIndex,
  RemoteWikiSearch,
  RemoteWikiStats,
  RemoteKnowledgeSource,
  RemoteKnowledgeDocument,
} from '@lorehelm/data-provider';
import type { RemoteKnowledgeConfig } from './config';
import { createSSRFSafeAgents } from '~/auth/agent';
import { validateEndpointURL } from '~/auth/domain';
import { RemoteKnowledgeError } from './config';
import { remoteWikiAssetPath, remoteWikiHasReference } from './resources';

export type RemoteKnowledgeFetch = (url: string, init: RequestInit) => Promise<FetchResponse>;

export type WikiResource = 'index' | 'folders' | 'pages' | 'page' | 'graph' | 'search' | 'stats';
export type WikiPayload =
  | RemoteWikiIndex
  | RemoteWikiPage
  | RemoteWikiPageList
  | RemoteWikiFolderList
  | RemoteWikiGraph
  | RemoteWikiSearch
  | RemoteWikiStats;

const pageTypes = new Set(['summary', 'entity', 'concept', 'index', 'synthesis', 'comparison']);
const JSON_LIMIT = 12 * 1024 * 1024;
const FILE_LIMIT = 64 * 1024 * 1024;

function badQuery(): never {
  throw new RemoteKnowledgeError(400, 'REMOTE_KNOWLEDGE_INVALID_QUERY');
}

function hasControlCharacters(value: string): boolean {
  return [...value].some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
}

function scalar(query: Request['query'], name: string, maxLength = 512): string | undefined {
  const value = query[name];
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length > maxLength || hasControlCharacters(value)) {
    return badQuery();
  }
  return value;
}

function integer(value: string | undefined, fallback: number, min: number, max: number): string {
  if (value === undefined) return String(fallback);
  if (!/^\d+$/.test(value)) return badQuery();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return badQuery();
  return String(parsed);
}

function types(value: string | undefined): string | undefined {
  if (value === undefined) return;
  const values = value.split(',');
  if (!values.length || values.some((entry) => !pageTypes.has(entry))) return badQuery();
  return [...new Set(values)].join(',');
}

export function remoteWikiSlug(value: string | undefined): string {
  if (
    !value ||
    value.length > 1024 ||
    /[\\?#%]/.test(value) ||
    hasControlCharacters(value) ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    return badQuery();
  }
  return value.split('/').map(encodeURIComponent).join('/');
}

function folder(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return value;
  if (!/^[a-zA-Z\d_-]{1,128}$/.test(value)) return badQuery();
  return value;
}

export function remoteWikiPath(resource: WikiResource, query: Request['query']): string {
  const params = new URLSearchParams();
  const put = (name: string, value: string | undefined) => {
    if (value !== undefined) params.set(name, value);
  };
  if (resource === 'page') return `pages/${remoteWikiSlug(scalar(query, 'slug', 1024))}`;
  if (resource === 'index') {
    put('types', types(scalar(query, 'types')));
    put('limit', integer(scalar(query, 'limit'), 100, 1, 200));
    put('cursor', scalar(query, 'cursor', 2048));
  }
  if (resource === 'folders') {
    put('parent_id', folder(scalar(query, 'parent_id')));
    put('page_types', types(scalar(query, 'page_types')));
  }
  if (resource === 'pages') {
    put('page', integer(scalar(query, 'page'), 1, 1, 100_000));
    put('page_size', integer(scalar(query, 'page_size'), 100, 1, 200));
    put('page_type', types(scalar(query, 'page_type')));
    put('folder_id', folder(scalar(query, 'folder_id')));
    put('query', scalar(query, 'query'));
    const sortBy = scalar(query, 'sort_by');
    if (
      sortBy &&
      !['title', 'updated_at', 'created_at', 'wiki_path', 'sort_order'].includes(sortBy)
    ) {
      return badQuery();
    }
    const sortOrder = scalar(query, 'sort_order');
    if (sortOrder && !['asc', 'desc'].includes(sortOrder)) return badQuery();
    put('sort_by', sortBy || 'wiki_path');
    put('sort_order', sortOrder || 'asc');
  }
  if (resource === 'graph') {
    const mode = scalar(query, 'mode') || 'overview';
    if (mode !== 'overview' && mode !== 'ego') return badQuery();
    put('mode', mode);
    const center = scalar(query, 'center', 1024);
    if (mode === 'ego' && !center) return badQuery();
    if (center) remoteWikiSlug(center);
    put('center', center);
    put('types', types(scalar(query, 'types')));
    put('limit', integer(scalar(query, 'limit'), 1000, 1, 2000));
    put('depth', integer(scalar(query, 'depth'), 1, 1, 3));
  }
  if (resource === 'search') {
    const q = scalar(query, 'q');
    if (!q?.trim()) return badQuery();
    put('q', q.trim());
    put('limit', integer(scalar(query, 'limit'), 30, 1, 100));
  }
  return `${resource}${params.size ? `?${params}` : ''}`;
}

function normalizePage(page: RemoteWikiPage): RemoteWikiPage {
  return {
    ...page,
    aliases: page.aliases || [],
    source_refs: page.source_refs || [],
    in_links: page.in_links || [],
    out_links: page.out_links || [],
  };
}

function checkedPage(page: RemoteWikiPage, kbId: string): RemoteWikiPage {
  if (!page || page.knowledge_base_id !== kbId) {
    throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_INVALID_RESPONSE');
  }
  return normalizePage(page);
}

function upstreamError(status: number): RemoteKnowledgeError {
  if (status === 404) return new RemoteKnowledgeError(404, 'REMOTE_KNOWLEDGE_NOT_FOUND');
  if (status === 401 || status === 403) {
    return new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_CREDENTIAL_REJECTED');
  }
  if (status === 429) return new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_BUSY');
  return new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_UNAVAILABLE');
}

export class RemoteKnowledgeService {
  constructor(
    private readonly config: RemoteKnowledgeConfig,
    private readonly request: RemoteKnowledgeFetch = fetch,
    private readonly readResourcePage?:
      | ((slug: string, version: number) => Promise<string>)
      | undefined,
    private readonly signal?: AbortSignal | undefined,
  ) {}

  source(): RemoteKnowledgeSource {
    const base = `${this.config.publicUrl}/platform/knowledge-bases/${this.config.knowledgeBaseId}`;
    return {
      id: this.config.id || 'lorepier-default',
      name: this.config.name,
      knowledgeBaseId: this.config.knowledgeBaseId,
      serviceIdentifier: this.config.serviceIdentifier,
      originUrl: this.config.publicUrl,
      wikiUrl: `${base}?tab=wiki`,
      graphUrl: `${base}?tab=graph`,
      status: this.config.apiKey ? 'ready' : 'not-configured',
    };
  }

  async describe(): Promise<RemoteKnowledgeSource> {
    const source = this.source();
    if (!this.config.apiKey) return source;
    const [metadata, stats] = await Promise.allSettled([
      this.json<{
        data: {
          id: string;
          name: string;
          description?: string;
          knowledge_count?: number;
          updated_at?: string;
          capabilities?: { wiki: boolean; graph: boolean; vector: boolean; keyword: boolean };
        };
      }>(`knowledge-bases/${this.config.knowledgeBaseId}`),
      this.wiki('stats', {}) as Promise<RemoteWikiStats>,
    ]);
    const data =
      metadata.status === 'fulfilled' && metadata.value.data?.id === this.config.knowledgeBaseId
        ? metadata.value.data
        : undefined;
    const wiki = stats.status === 'fulfilled' ? stats.value : undefined;
    return {
      ...source,
      status: data || wiki ? 'ready' : 'unavailable',
      ...(data
        ? {
            name: data.name || source.name,
            description: data.description,
            documentCount: data.knowledge_count,
            updatedAt: data.updated_at,
          }
        : {}),
      ...(wiki ? { wikiPageCount: wiki.total_pages } : {}),
      ...(data?.capabilities
        ? {
            wikiEnabled: data.capabilities.wiki,
            graphEnabled: data.capabilities.wiki,
            capabilities: {
              wiki: data.capabilities.wiki,
              wikiGraph: data.capabilities.wiki,
              entityGraph: data.capabilities.graph,
              vector: data.capabilities.vector,
              keyword: data.capabilities.keyword,
            },
          }
        : {}),
    };
  }

  private async withResponse<T>(
    path: string,
    consume: (response: FetchResponse) => Promise<T>,
    range?: string,
    signal?: AbortSignal,
    capability = false,
  ): Promise<T> {
    if (!this.config.apiKey) {
      throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_NOT_CONFIGURED');
    }
    const origin = new URL(this.config.baseUrl);
    const target = capability ? `${origin.origin}${path}` : `${origin.origin}/api/v1/${path}`;
    const allowedAddresses = [origin.host];
    await validateEndpointURL(target, 'LorePier Wiki', allowedAddresses);
    const agents = createSSRFSafeAgents(allowedAddresses);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    const abort = () => controller.abort();
    const signals = [signal, this.signal].filter(
      (entry): entry is AbortSignal => entry !== undefined,
    );
    signals.forEach((entry) => entry.addEventListener('abort', abort, { once: true }));
    if (signals.some((entry) => entry.aborted)) controller.abort();
    try {
      const response = await this.request(target, {
        method: 'GET',
        headers: {
          ...(!capability ? { 'X-API-Key': this.config.apiKey } : {}),
          Accept: 'application/json, application/pdf, image/*',
          ...(range ? { Range: range } : {}),
        },
        redirect: 'manual',
        agent: (url) => (url.protocol === 'https:' ? agents.httpsAgent : agents.httpAgent),
        signal: controller.signal,
        size: JSON_LIMIT,
      });
      if (!response.ok) {
        controller.abort();
        throw upstreamError(response.status);
      }
      return await consume(response);
    } catch (error) {
      if (error instanceof RemoteKnowledgeError) throw error;
      const cancelled = signals.some((entry) => entry.aborted);
      if (cancelled) throw new RemoteKnowledgeError(499, 'REMOTE_KNOWLEDGE_ABORTED');
      if (controller.signal.aborted)
        throw new RemoteKnowledgeError(504, 'REMOTE_KNOWLEDGE_TIMEOUT');
      throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
      controller.abort();
      signals.forEach((entry) => entry.removeEventListener('abort', abort));
      agents.httpAgent.destroy();
      agents.httpsAgent.destroy();
    }
  }

  private json<T>(path: string): Promise<T> {
    return this.withResponse(path, async (response) => {
      if (!response.headers.get('content-type')?.includes('application/json')) {
        throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_INVALID_RESPONSE');
      }
      return response.json() as Promise<T>;
    });
  }

  async wiki(resource: WikiResource, query: Request['query']): Promise<WikiPayload> {
    const path = `knowledgebase/${this.config.knowledgeBaseId}/wiki/${remoteWikiPath(resource, query)}`;
    if (resource === 'page') {
      return checkedPage(await this.json<RemoteWikiPage>(path), this.config.knowledgeBaseId);
    }
    if (resource === 'pages') {
      const data = await this.json<RemoteWikiPageList>(path);
      return {
        ...data,
        pages: (data.pages || []).map((page) => checkedPage(page, this.config.knowledgeBaseId)),
      };
    }
    if (resource === 'search') {
      const data = await this.json<RemoteWikiSearch>(path);
      return {
        pages: (data.pages || []).map((page) => checkedPage(page, this.config.knowledgeBaseId)),
      };
    }
    if (resource === 'graph') {
      const data = await this.json<RemoteWikiGraph>(path);
      return { ...data, nodes: data.nodes || [], edges: data.edges || [] };
    }
    if (resource === 'folders') {
      const data = await this.json<RemoteWikiFolderList>(path);
      if (
        (data.folders || []).some(
          (entry) => entry.knowledge_base_id !== this.config.knowledgeBaseId,
        )
      ) {
        throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_INVALID_RESPONSE');
      }
      return { ...data, folders: data.folders || [] };
    }
    if (resource === 'stats') {
      const data = await this.json<RemoteWikiStats>(path);
      return {
        ...data,
        recent_updates: (data.recent_updates || []).map((page) =>
          checkedPage(page, this.config.knowledgeBaseId),
        ),
      };
    }
    const data = await this.json<RemoteWikiIndex>(path);
    return {
      ...data,
      groups: (data.groups || []).map((group) => ({ ...group, items: group.items || [] })),
    };
  }

  async document(id: string): Promise<RemoteKnowledgeDocument> {
    if (!/^[a-zA-Z\d_-]{1,128}$/.test(id)) return badQuery();
    const { data } = await this.json<{ data: RemoteKnowledgeDocument }>(`knowledge/${id}`);
    if (!data || data.id !== id || data.knowledge_base_id !== this.config.knowledgeBaseId) {
      throw new RemoteKnowledgeError(404, 'REMOTE_KNOWLEDGE_NOT_FOUND');
    }
    return {
      id: data.id,
      knowledge_base_id: data.knowledge_base_id,
      title: data.title,
      file_name: data.file_name,
      file_type: data.file_type,
      file_size: data.file_size,
      created_at: data.created_at,
      updated_at: data.updated_at,
    };
  }

  async file(req: Request, res: Response, documentId?: string): Promise<void> {
    let path: string;
    let capability = false;
    if (documentId) {
      const document = await this.document(documentId);
      path = `knowledge/${encodeURIComponent(document.id)}/preview`;
    } else {
      const reference = scalar(req.query, 'path', 4096);
      if (
        !reference ||
        !/^(resource|local|s3|cos|minio|tos|oss|obs|ks3|storage):\/\//.test(reference) ||
        reference.includes('\\') ||
        hasControlCharacters(reference) ||
        reference.split('/').some((part) => part === '.' || part === '..')
      ) {
        return badQuery();
      }
      const slug = scalar(req.query, 'slug', 1024);
      if (!slug || !this.readResourcePage) {
        throw new RemoteKnowledgeError(400, 'REMOTE_KNOWLEDGE_ASSET_PAGE_REQUIRED');
      }
      const page = (await this.wiki('page', { slug })) as RemoteWikiPage;
      if (!remoteWikiHasReference(page.content, reference)) {
        throw new RemoteKnowledgeError(404, 'REMOTE_KNOWLEDGE_ASSET_NOT_FOUND');
      }
      path = remoteWikiAssetPath(
        page.content,
        await this.readResourcePage(slug, page.version),
        reference,
        this.config,
      );
      capability = true;
    }
    const range = req.get('range');
    if (range && !/^bytes=\d*-\d*$/.test(range)) return badQuery();
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableFinished) controller.abort();
    };
    req.once('aborted', abort);
    res.once('close', abort);
    try {
      await this.withResponse(
        path,
        async (upstream) => {
          const mime = upstream.headers.get('content-type')?.split(';')[0].trim() || '';
          const isImage = [
            'image/png',
            'image/jpeg',
            'image/gif',
            'image/webp',
            'image/avif',
          ].includes(mime);
          if (
            (!documentId && !isImage) ||
            (documentId && mime !== 'application/pdf' && !isImage && mime !== 'text/plain')
          ) {
            throw new RemoteKnowledgeError(415, 'REMOTE_KNOWLEDGE_PREVIEW_UNSUPPORTED');
          }
          const length = Number(upstream.headers.get('content-length'));
          if (length > FILE_LIMIT || !upstream.body) {
            throw new RemoteKnowledgeError(413, 'REMOTE_KNOWLEDGE_FILE_TOO_LARGE');
          }
          res.status(upstream.status);
          res.setHeader('Content-Type', mime);
          res.setHeader('Content-Disposition', 'inline');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
          for (const header of ['content-range', 'accept-ranges', 'content-length']) {
            const value = upstream.headers.get(header);
            if (value) res.setHeader(header, value);
          }
          let received = 0;
          const limit = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              received += chunk.length;
              callback(received > FILE_LIMIT ? new Error('Preview size exceeded') : null, chunk);
            },
          });
          await pipeline(upstream.body, limit, res, { signal: controller.signal });
        },
        range,
        controller.signal,
        capability,
      );
    } finally {
      req.removeListener('aborted', abort);
      res.removeListener('close', abort);
    }
  }
}
