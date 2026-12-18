import { z } from 'zod';
import type { OntologyGrant } from '@lorehelm/data-provider';
import type { RequestHandler } from 'express';

export function isOntologyUnderMaintenance(): boolean {
  return process.env.LOREHELM_ONTOLOGY_MAINTENANCE !== 'false';
}

export const requireOntologyAvailable: RequestHandler = (_req, res, next) => {
  if (isOntologyUnderMaintenance()) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(503).json({ error: 'REMOTE_KNOWLEDGE_MAINTENANCE' });
    return;
  }
  next();
};

export class RemoteKnowledgeError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
  ) {
    super(code);
    this.name = 'RemoteKnowledgeError';
  }
}

export interface RemoteKnowledgeConfig {
  id?: string;
  baseUrl: string;
  publicUrl: string;
  knowledgeBaseId: string;
  serviceIdentifier: string;
  mcpEndpointId: string;
  serverId: string;
  tenantId: string;
  apiKey: string;
  name: string;
  timeoutMs: number;
  access?: { mode: 'mcp' } | { mode: 'roles'; roles: string[]; userIds: string[] };
  assetBridge?: { endpointId: string; token: string };
  ontologyGrants?: OntologyGrant[];
  workspaceDiscovered?: boolean;
}

const sourceId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const uuid = z.string().uuid();
const secretName = z.string().regex(/^LOREPIER_[A-Z\d_]+$/);
const sourceDefinition = z
  .object({
    id: sourceId,
    name: z.string().trim().min(1).max(120),
    baseUrl: z.string(),
    publicUrl: z.string().optional(),
    knowledgeBaseId: uuid,
    tenantId: z.string().trim().min(1).max(128),
    apiKeyEnv: secretName,
    access: z.discriminatedUnion('mode', [
      z
        .object({
          mode: z.literal('mcp'),
          serviceIdentifier: z.string().regex(/^[a-zA-Z\d_-]{1,100}$/),
          serverId: z.string().regex(/^[a-f\d]{24}$/i),
          endpointId: uuid,
        })
        .strict(),
      z
        .object({
          mode: z.literal('roles'),
          roles: z.array(z.string().min(1).max(100)).max(32).default([]),
          userIds: z.array(z.string().min(1).max(128)).max(200).default([]),
        })
        .strict(),
    ]),
    assetBridge: z.object({ endpointId: uuid, tokenEnv: secretName }).strict().optional(),
  })
  .strict();

export function remoteKnowledgeSourceId(value: string): string {
  if (!sourceId.safeParse(value).success) {
    throw new RemoteKnowledgeError(400, 'REMOTE_KNOWLEDGE_INVALID_SOURCE');
  }
  return value;
}

export function remoteKnowledgeConfigs(
  env: NodeJS.ProcessEnv = process.env,
): RemoteKnowledgeConfig[] {
  if (!env.LOREPIER_WIKI_SOURCES) return [remoteKnowledgeConfig(env)];
  let value: object;
  try {
    value = JSON.parse(env.LOREPIER_WIKI_SOURCES) as object;
  } catch {
    throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_CONFIG_INVALID');
  }
  const parsed = z.array(sourceDefinition).max(32).safeParse(value);
  if (
    !parsed.success ||
    new Set(parsed.data.map((entry) => entry.id)).size !== parsed.data.length
  ) {
    throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_CONFIG_INVALID');
  }
  return parsed.data.map((entry) => {
    if (
      entry.access.mode === 'roles' &&
      !entry.access.roles.length &&
      !entry.access.userIds.length
    ) {
      throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_CONFIG_INVALID');
    }
    const baseUrl = origin(entry.baseUrl);
    const mcp = entry.access.mode === 'mcp' ? entry.access : undefined;
    return {
      id: entry.id,
      name: entry.name,
      baseUrl,
      publicUrl: origin(entry.publicUrl || baseUrl),
      knowledgeBaseId: entry.knowledgeBaseId,
      tenantId: entry.tenantId,
      apiKey: env[entry.apiKeyEnv]?.trim() || '',
      timeoutMs: 20_000,
      access: entry.access.mode === 'mcp' ? { mode: 'mcp' } : entry.access,
      serverId: mcp?.serverId || '',
      serviceIdentifier: mcp?.serviceIdentifier || '',
      mcpEndpointId: mcp?.endpointId || '',
      ...(entry.assetBridge
        ? {
            assetBridge: {
              endpointId: entry.assetBridge.endpointId,
              token: env[entry.assetBridge.tokenEnv]?.trim() || '',
            },
          }
        : {}),
    };
  });
}

function origin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_CONFIG_INVALID');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== '/'
  ) {
    throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_CONFIG_INVALID');
  }
  return parsed.origin;
}

export function remoteKnowledgeConfig(env: NodeJS.ProcessEnv = process.env): RemoteKnowledgeConfig {
  const baseUrl = origin(env.LOREPIER_WIKI_BASE_URL || 'http://127.0.0.1:4280');
  const knowledgeBaseId = env.LOREPIER_WIKI_KB_ID?.trim() || '';
  const serverId = env.LOREPIER_WIKI_MCP_SERVER_ID || '';
  const tenantId = env.LOREPIER_WIKI_TENANT_ID || '';
  const serviceIdentifier = env.LOREPIER_WIKI_MCP_SERVICE || 'lorepier-knowledge';
  const mcpEndpointId = env.LOREPIER_WIKI_MCP_ENDPOINT_ID?.trim() || '';
  if (
    !/^[a-f\d-]{36}$/i.test(knowledgeBaseId) ||
    !/^[a-f\d-]{36}$/i.test(mcpEndpointId) ||
    !/^[a-f\d]{24}$/i.test(serverId) ||
    !tenantId ||
    tenantId.length > 128 ||
    !/^[a-zA-Z\d_-]{1,100}$/.test(serviceIdentifier)
  ) {
    throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_NOT_CONFIGURED');
  }
  return {
    id: 'lorepier-default',
    baseUrl,
    publicUrl: origin(env.LOREPIER_WIKI_PUBLIC_URL || baseUrl),
    knowledgeBaseId,
    serviceIdentifier,
    mcpEndpointId,
    serverId,
    tenantId,
    apiKey: env.LOREPIER_WIKI_API_KEY?.trim() || '',
    name: env.LOREPIER_WIKI_NAME?.trim() || 'LorePier 知识库',
    timeoutMs: 20_000,
  };
}
