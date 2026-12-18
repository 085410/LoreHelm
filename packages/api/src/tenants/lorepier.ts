import fetch from 'node-fetch';
import { z } from 'zod';
import { createSSRFSafeAgents } from '~/auth/agent';
import { validateEndpointURL } from '~/auth/domain';

export class LorePierProvisionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function parseOrigin(value: string | undefined, server: boolean) {
  try {
    const url = new URL(value?.trim() ?? '');
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' && (url.protocol !== 'http:' || (server && !local)))
    ) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

interface OperatorConfig {
  origin: string;
  publicOrigin: string;
  apiKey: string;
}

export function LorePierOperatorConfig(env: NodeJS.ProcessEnv = process.env): OperatorConfig | null {
  const origin = parseOrigin(env.LOREPIER_PROVISION_URL, true);
  const publicOrigin = parseOrigin(env.LOREPIER_PUBLIC_URL, false) ?? origin;
  const apiKey = env.LOREPIER_PROVISION_API_KEY?.trim();
  if (
    !origin ||
    !publicOrigin ||
    !apiKey ||
    !/^[a-f\d]{64}$/i.test(env.LOREPIER_ONTOLOGY_CREDENTIAL_KEY ?? '')
  ) {
    return null;
  }
  return { origin, publicOrigin, apiKey };
}

interface ProvisionedWorkspace {
  workspace_id: number;
  workspace_name: string;
  owner_id: string;
  owner_account: string;
  key_id: number;
  api_key: string;
  asset_id: string;
  asset_token: string;
}

const provisionResponse = z.object({
  success: z.literal(true),
  data: z.object({
    workspace_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    workspace_name: z.string().min(1),
    owner_id: z.string().uuid(),
    owner_account: z
      .string()
      .regex(/^[a-z\d_]+_owner_\d{4}$/)
      .max(20),
    key_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    api_key: z.string().min(16),
    asset_id: z.string().uuid(),
    asset_token: z.string().min(16),
  }),
});

export async function provisionLorePierWorkspace(
  config: OperatorConfig,
  input: {
    chat_tenant_id: string;
    operation_id: string;
    slug: string;
    name: string;
    password: string;
  },
): Promise<ProvisionedWorkspace> {
  const target = new URL('/api/v1/system/admin/lorehelm-provision', config.origin);
  const allow = [target.host];
  await validateEndpointURL(target.href, 'LorePier provisioning', allow);
  const agents = createSSRFSafeAgents(allow);
  try {
    const response = await fetch(target.href, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-API-Key': config.apiKey,
      },
      body: JSON.stringify(input),
      agent: target.protocol === 'https:' ? agents.httpsAgent : agents.httpAgent,
      redirect: 'error',
      signal: AbortSignal.timeout(25_000),
      size: 64 * 1024,
    });
    if (!response.ok) {
      if (response.status === 409) throw new LorePierProvisionError(409, 'workspace_already_linked');
      if (response.status === 400) throw new LorePierProvisionError(400, 'account_rejected');
      if ([401, 403].includes(response.status)) {
        throw new LorePierProvisionError(503, 'operator_rejected');
      }
      throw new LorePierProvisionError(502, 'upstream_unavailable');
    }
    const parsed = provisionResponse.safeParse(await response.json());
    if (!parsed.success) throw new LorePierProvisionError(502, 'upstream_response');
    return parsed.data.data;
  } finally {
    agents.httpAgent.destroy();
    agents.httpsAgent.destroy();
  }
}
