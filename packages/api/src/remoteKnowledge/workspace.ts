import fetch from 'node-fetch';
import { z } from 'zod';
import { createSSRFSafeAgents } from '~/auth/agent';
import { validateEndpointURL } from '~/auth/domain';
import { RemoteKnowledgeError } from './config';

interface WorkspaceWiki {
  id: string;
  tenant_id: number;
  name: string;
  is_temporary?: boolean;
  capabilities?: { wiki: boolean };
}

const catalogSchema = z.object({
  success: z.literal(true),
  data: z.array(
    z.object({
      id: z.string().uuid(),
      tenant_id: z.number(),
      name: z.string(),
      is_temporary: z.boolean().optional(),
      capabilities: z.object({ wiki: z.boolean() }).optional(),
    }),
  ),
});

export async function discoverWorkspaceWiki(
  origin: string,
  workspaceId: number,
  apiKey: string,
): Promise<WorkspaceWiki[]> {
  const url = new URL('/api/v1/knowledge-bases', origin);
  const allow = [url.host];
  await validateEndpointURL(url.href, 'LorePier Wiki catalog', allow);
  const agents = createSSRFSafeAgents(allow);
  try {
    const response = await fetch(url.href, {
      headers: { Accept: 'application/json', 'X-API-Key': apiKey },
      agent: url.protocol === 'https:' ? agents.httpsAgent : agents.httpAgent,
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
      size: 8 * 1024 * 1024,
    });
    if (!response.ok) throw new RemoteKnowledgeError(502, 'ONTOLOGY_UPSTREAM_FAILED');
    const parsed = catalogSchema.safeParse(await response.json());
    if (!parsed.success) throw new RemoteKnowledgeError(502, 'ONTOLOGY_UPSTREAM_FAILED');
    return parsed.data.data.filter(
      (kb) => kb.tenant_id === workspaceId && !kb.is_temporary && kb.capabilities?.wiki === true,
    );
  } finally {
    agents.httpAgent.destroy();
    agents.httpsAgent.destroy();
  }
}
