import fetch from 'node-fetch';
import { z } from 'zod';
import type { LorePierBinding } from '@lorehelm/data-schemas';
import type { RemoteKnowledgeCandidate } from '@lorehelm/data-provider';
import { createSSRFSafeAgents } from '~/auth/agent';
import { validateEndpointURL } from '~/auth/domain';
import { RemoteKnowledgeError } from './config';

const kbSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.number(),
  name: z.string().min(1).max(250),
  capabilities: z.object({ wiki: z.boolean() }).optional(),
});
const loginSchema = z.object({
  success: z.literal(true),
  token: z.string().min(1),
  memberships: z.array(z.object({ tenant_id: z.number(), role: z.string() })),
});
const keySchema = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  token: z.string().min(16).max(512),
  scope_type: z.literal('tenant'),
  full_access: z.literal(false),
  knowledge_base_ids: z.tuple([z.string().uuid()]),
  capabilities: z.tuple([z.literal('retrieve')]),
});
const assetBridgeSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.number(),
  token: z.string().min(16).max(512),
  enabled: z.literal(true),
  knowledge_base_ids: z.tuple([z.string().uuid()]),
  tools: z.tuple([z.literal('wiki_read_page')]),
});
const envelope = <T extends z.ZodType>(schema: T) =>
  z.object({ success: z.literal(true), data: schema });

export interface LorePierOwner {
  list(): Promise<RemoteKnowledgeCandidate[]>;
  get(id: string): Promise<RemoteKnowledgeCandidate>;
  issue(id: string, name: string): Promise<{ id: number; token: string }>;
  revoke(id: number): Promise<void>;
  issueAssetBridge(id: string): Promise<{ id: string; token: string }>;
  revokeAssetBridge(id: string): Promise<void>;
}

export async function connectOntologyOwner(
  workspace: LorePierBinding,
  credentials: { email: string; password: string },
): Promise<LorePierOwner> {
  const origin = new URL(workspace.origin);
  const workspaceId = workspace.workspaceId;
  if (
    !workspaceId ||
    !workspace.openedAt ||
    origin.href !== `${origin.origin}/` ||
    (origin.protocol !== 'https:' &&
      (origin.protocol !== 'http:' ||
        !['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname)))
  ) {
    throw new RemoteKnowledgeError(409, 'ONTOLOGY_WORKSPACE_REQUIRED');
  }
  async function request<T extends z.ZodType>(
    schema: T,
    path: string,
    method: 'GET' | 'POST' | 'DELETE' = 'GET',
    body?: object,
    token?: string,
  ): Promise<z.infer<T>> {
    const url = `${origin.origin}/api/v1${path}`;
    const allow = [origin.host];
    await validateEndpointURL(url, 'LorePier connection', allow);
    const agents = createSSRFSafeAgents(allow);
    const controller = new AbortController();
    try {
      const response = await fetch(url, {
        method,
        body: body ? JSON.stringify(body) : undefined,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token
            ? { Authorization: `Bearer ${token}`, 'X-Tenant-ID': String(workspaceId) }
            : {}),
        },
        agent: origin.protocol === 'https:' ? agents.httpsAgent : agents.httpAgent,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        redirect: 'manual',
        size: 8 * 1024 * 1024,
      });
      if (!response.ok) {
        const denied = [401, 403].includes(response.status);
        if (method === 'DELETE' && response.status === 404) return schema.parse({ success: true });
        throw new RemoteKnowledgeError(
          denied ? 403 : 502,
          denied ? 'ONTOLOGY_UPSTREAM_OWNER_REQUIRED' : 'ONTOLOGY_UPSTREAM_FAILED',
        );
      }
      const parsed = schema.safeParse(await response.json());
      if (!parsed.success) throw new RemoteKnowledgeError(502, 'ONTOLOGY_UPSTREAM_FAILED');
      return parsed.data;
    } catch (error) {
      if (error instanceof RemoteKnowledgeError) throw error;
      throw new RemoteKnowledgeError(502, 'ONTOLOGY_UPSTREAM_FAILED');
    } finally {
      controller.abort();
      agents.httpAgent.destroy();
      agents.httpsAgent.destroy();
    }
  }
  const login = await request(loginSchema, '/auth/login', 'POST', credentials);
  if (
    !login.memberships.some((entry) => entry.tenant_id === workspaceId && entry.role === 'owner')
  ) {
    throw new RemoteKnowledgeError(403, 'ONTOLOGY_UPSTREAM_OWNER_REQUIRED');
  }
  const authenticated = <T extends z.ZodType>(
    schema: T,
    path: string,
    method?: 'GET' | 'POST' | 'DELETE',
    body?: object,
  ) => request(schema, path, method, body, login.token);
  const keysPath = `/tenants/${workspaceId}/api-keys`;
  const describe = (kb: z.infer<typeof kbSchema>) => ({
    id: kb.id,
    name: kb.name,
    wikiEnabled: Boolean(kb.capabilities?.wiki),
  });
  const revoke = async (id: number) => {
    await authenticated(z.object({ success: z.literal(true) }), `${keysPath}/${id}`, 'DELETE');
  };
  const revokeAssetBridge = async (id: string) => {
    await authenticated(z.object({ success: z.literal(true) }), `/mcp-endpoints/${id}`, 'DELETE');
  };
  return {
    async list() {
      const { data } = await authenticated(envelope(z.array(kbSchema)), '/knowledge-bases');
      return data.filter((kb) => kb.tenant_id === workspaceId).map(describe);
    },
    async get(id) {
      const { data } = await authenticated(envelope(kbSchema), `/knowledge-bases/${id}`);
      if (data.id !== id || data.tenant_id !== workspaceId) {
        throw new RemoteKnowledgeError(403, 'ONTOLOGY_UPSTREAM_WRONG_WORKSPACE');
      }
      return describe(data);
    },
    async issue(id, name) {
      const { data } = await authenticated(envelope(keySchema), keysPath, 'POST', {
        name,
        full_access: false,
        knowledge_base_ids: [id],
        capabilities: ['retrieve'],
      });
      if (data.knowledge_base_ids[0] !== id) {
        await revoke(data.id).catch(() => undefined);
        throw new RemoteKnowledgeError(502, 'ONTOLOGY_UPSTREAM_FAILED');
      }
      return { id: data.id, token: data.token };
    },
    async issueAssetBridge(id) {
      const { data } = await authenticated(envelope(assetBridgeSchema), '/mcp-endpoints', 'POST', {
        name: `LoreHelm Wiki assets · ${id}`,
        enabled: true,
        knowledge_base_ids: [id],
        tools: ['wiki_read_page'],
        rate_limit_per_minute: 120,
      });
      if (data.tenant_id !== workspaceId || data.knowledge_base_ids[0] !== id) {
        if (data.tenant_id === workspaceId) await revokeAssetBridge(data.id).catch(() => undefined);
        throw new RemoteKnowledgeError(502, 'ONTOLOGY_UPSTREAM_FAILED');
      }
      return { id: data.id, token: data.token };
    },
    revokeAssetBridge,
    revoke,
  };
}
