import { Constants } from '@lorehelm/data-provider';
import { Agent } from 'undici';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { IUser, TokenMethods, PluginAuthMethods } from '@lorehelm/data-schemas';
import type { MCPToolCallResponse, ParsedServerConfig } from '~/mcp/types';
import type { FlowStateManager } from '~/flow/manager';
import type { MCPManager } from '~/mcp/MCPManager';
import type { MCPOAuthTokens } from '~/mcp/oauth';
import type { Request } from 'express';
import type { ServerRequest } from '~/types';
import type { RemoteKnowledgeConfig } from './config';
import type { RemoteKnowledgeRouterDependencies } from './router';
import { getUserMCPAuthMap } from '~/mcp/auth';
import { RemoteKnowledgeError } from './config';
import { createSSRFSafeUndiciConnect } from '~/auth/agent';
import { validateEndpointURL } from '~/auth/domain';

export async function readRemoteKnowledgeAssetPage(
  binding: RemoteKnowledgeConfig,
  slug: string,
  signal?: AbortSignal,
): Promise<string> {
  const bridge = binding.assetBridge;
  if (!bridge?.token || !bridge.endpointId) {
    throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
  }
  signal?.throwIfAborted();
  const endpoint = new URL(`/mcp/${bridge.endpointId}`, binding.baseUrl);
  await validateEndpointURL(endpoint.href, 'Wiki resource bridge', [endpoint.host]);
  const dispatcher = new Agent({
    connect: createSSRFSafeUndiciConnect(
      [endpoint.host],
      endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80),
    ),
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), binding.timeoutMs);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const client = new Client(
    { name: 'lorehelm-wiki-resources', version: '1.0.0' },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (url, init) => {
      if (new URL(url).href !== endpoint.href)
        throw new RemoteKnowledgeError(403, 'REMOTE_KNOWLEDGE_ACCESS_DENIED');
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${bridge.token}`);
      const options = {
        ...init,
        headers,
        redirect: 'manual' as const,
        signal: AbortSignal.any([controller.signal, ...(init?.signal ? [init.signal] : [])]),
        dispatcher,
      };
      return globalThis.fetch(url, options);
    },
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 100,
      maxReconnectionDelay: 100,
      reconnectionDelayGrowFactor: 1,
    },
  });
  try {
    await client.connect(transport);
    const result = await client.callTool(
      { name: 'wiki_read_page', arguments: { slug, knowledge_base_id: binding.knowledgeBaseId } },
      undefined,
      { signal: controller.signal, timeout: binding.timeoutMs },
    );
    if (result.isError || !Array.isArray(result.content))
      throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
    const text = result.content
      .filter((entry) => entry.type === 'text')
      .map((entry) => entry.text)
      .join('\n');
    if (!text.includes('<content>\n'))
      throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
    return text;
  } catch (error) {
    if (error instanceof RemoteKnowledgeError) throw error;
    throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    controller.abort();
    await client.close().catch(() => undefined);
    await dispatcher.destroy();
  }
}

export interface RemoteKnowledgeMCPDependencies {
  resolveConfigs: (userId: string, user: IUser) => Promise<Record<string, ParsedServerConfig>>;
  permissionContext: (req: Request) => {
    canCallTool: (
      user: IUser,
      name: string,
      config: ParsedServerConfig,
      tool: string,
    ) => Promise<boolean>;
  };
  getManager: () => Pick<MCPManager, 'callTool'>;
  getFlowManager: () => FlowStateManager<MCPOAuthTokens | null>;
  tokenMethods: TokenMethods;
  findPluginAuthsByKeys: PluginAuthMethods['findPluginAuthsByKeys'];
}

export function remoteKnowledgeMCPMatches(
  config: ParsedServerConfig | undefined,
  binding: RemoteKnowledgeConfig,
): config is ParsedServerConfig {
  if (!config || config.dbId !== binding.serverId || typeof config.url !== 'string') return false;
  try {
    const url = new URL(config.url);
    return (
      [new URL(binding.baseUrl).origin, new URL(binding.publicUrl).origin].includes(url.origin) &&
      url.pathname === `/mcp/${binding.mcpEndpointId}` &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function createRemoteKnowledgeMCPAdapter(
  deps: RemoteKnowledgeMCPDependencies,
): Pick<RemoteKnowledgeRouterDependencies, 'authorize' | 'readResourcePage'> {
  const resolved = new WeakMap<Request, ParsedServerConfig>();
  const resolve = async (req: Request, binding: RemoteKnowledgeConfig) => {
    const user = (req as ServerRequest).user;
    if (!user?.id || user.tenantId !== binding.tenantId) return;
    const cached = resolved.get(req);
    if (cached && remoteKnowledgeMCPMatches(cached, binding)) return cached;
    const configs = await deps.resolveConfigs(user.id, user);
    const config = configs[binding.serviceIdentifier];
    if (!remoteKnowledgeMCPMatches(config, binding)) return;
    resolved.set(req, config);
    return config;
  };
  const authorize: RemoteKnowledgeRouterDependencies['authorize'] = async (
    req,
    binding,
    tool = 'ask',
  ) => {
    const user = (req as ServerRequest).user;
    const config = await resolve(req, binding);
    return Boolean(
      user &&
        config &&
        (await deps
          .permissionContext(req)
          .canCallTool(user, binding.serviceIdentifier, config, tool)),
    );
  };
  return {
    authorize,
    readResourcePage: async (req, binding, slug) => {
      if (!(await authorize(req, binding, 'wiki_read_page'))) {
        throw new RemoteKnowledgeError(403, 'REMOTE_KNOWLEDGE_ACCESS_DENIED');
      }
      const config = await resolve(req, binding);
      const user = (req as ServerRequest).user;
      if (!config || !user) throw new RemoteKnowledgeError(403, 'REMOTE_KNOWLEDGE_ACCESS_DENIED');
      const userAuth = await getUserMCPAuthMap({
        userId: user.id,
        servers: [binding.serviceIdentifier],
        findPluginAuthsByKeys: deps.findPluginAuthsByKeys,
      });
      let output = '';
      const capture = (result: MCPToolCallResponse) => {
        if (!result || result.isError) return;
        const text =
          result.content
            ?.filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('\n') || '';
        if (text.includes('<content>\n')) output = text;
      };
      const controller = new AbortController();
      const abort = () => controller.abort();
      const timeout = setTimeout(abort, binding.timeoutMs);
      req.once('aborted', abort);
      try {
        await deps.getManager().callTool({
          user,
          serverName: binding.serviceIdentifier,
          serverConfig: config,
          toolName: 'wiki_read_page',
          toolArguments: { slug, knowledge_base_id: binding.knowledgeBaseId },
          provider: 'openai',
          flowManager: deps.getFlowManager(),
          tokenMethods: deps.tokenMethods,
          customUserVars: userAuth[`${Constants.mcp_prefix}${binding.serviceIdentifier}`],
          options: { timeout: binding.timeoutMs, signal: controller.signal },
          onUpstreamResult: capture,
          onResult: (result) => {
            if (!output) capture(result);
          },
        });
        if (!output) throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
        return output;
      } catch (error) {
        if (error instanceof RemoteKnowledgeError) throw error;
        throw new RemoteKnowledgeError(502, 'REMOTE_KNOWLEDGE_ASSET_UNAVAILABLE');
      } finally {
        clearTimeout(timeout);
        req.removeListener('aborted', abort);
      }
    },
  };
}
