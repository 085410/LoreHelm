import { createHash } from 'node:crypto';
import type { RequestInit, Response } from 'undici';
import type { MCPOptions } from './types';

type ApiKey = NonNullable<MCPOptions['apiKey']>;
type TokenPayload = { access_token?: string; expires_in?: number };
type TokenFetch = (url: string, init: RequestInit) => Promise<Response>;
type CachedToken = { value: string; expiresAt: number };

const REFRESH_SKEW_MS = 60_000;
const MISSING_EXPIRY_MS = 5 * 60_000;
const cache = new Map<string, CachedToken>();
const inFlight = new Map<string, Promise<string>>();
const identityRevisions = new Map<string, number>();

function cacheKey(identity: string, apiKey: ApiKey): string {
  const config = apiKey.client_credentials;
  const revision = createHash('sha256')
    .update(
      JSON.stringify([config?.token_url, config?.client_id, config?.client_secret, config?.scope]),
    )
    .digest('hex');
  return `${identity}:${identityRevisions.get(identity) ?? 0}:${revision}`;
}

/** Discards tokens after a persisted server credential or auth type changes. */
export function invalidateMcpCredentialIdentity(identity: string): void {
  identityRevisions.set(identity, (identityRevisions.get(identity) ?? 0) + 1);
  for (const key of cache.keys()) {
    if (key.startsWith(`${identity}:`)) cache.delete(key);
  }
}

export function credentialHeader(apiKey: ApiKey, credential: string): [string, string] {
  const name =
    apiKey.authorization_type === 'custom' ? apiKey.custom_header || 'X-Api-Key' : 'Authorization';
  let value = credential;
  if (apiKey.authorization_type === 'bearer') value = `Bearer ${credential}`;
  if (apiKey.authorization_type === 'basic') value = `Basic ${credential}`;
  return [name, value];
}

export async function resolveMcpCredential(
  apiKey: ApiKey,
  identity: string,
  fetchToken: TokenFetch,
): Promise<string> {
  if (apiKey.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS') {
    if (!apiKey.key) throw new Error('MCP static credential is not configured');
    return apiKey.key;
  }
  const config = apiKey.client_credentials;
  if (!config?.token_url || !config.client_id || !config.client_secret) {
    throw new Error('MCP client credentials are incomplete');
  }
  const key = cacheKey(identity, apiKey);
  const revision = identityRevisions.get(identity) ?? 0;
  const active = inFlight.get(key);
  if (active) return active;
  const cached = cache.get(key);
  if (cached && Date.now() < cached.expiresAt - REFRESH_SKEW_MS) {
    return cached.value;
  }
  const refresh = (async () => {
    const clientSecret = config.client_secret;
    if (!clientSecret) throw new Error('MCP client secret is not configured');
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.client_id,
      client_secret: clientSecret,
    });
    if (config.scope) body.set('scope', config.scope);
    const response = await fetchToken(config.token_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'manual',
    });
    if (!response.ok) throw new Error(`MCP token endpoint returned HTTP ${response.status}`);
    const payload = (await response.json()) as TokenPayload;
    if (typeof payload.access_token !== 'string' || !payload.access_token) {
      throw new Error('MCP token endpoint did not return access_token');
    }
    if (
      payload.expires_in !== undefined &&
      (typeof payload.expires_in !== 'number' ||
        !Number.isFinite(payload.expires_in) ||
        payload.expires_in < 0)
    ) {
      throw new Error('MCP token endpoint returned invalid expires_in');
    }
    const lifetimeMs =
      payload.expires_in === undefined ? MISSING_EXPIRY_MS : payload.expires_in * 1000;
    if ((identityRevisions.get(identity) ?? 0) === revision) {
      cache.set(key, { value: payload.access_token, expiresAt: Date.now() + lifetimeMs });
    }
    return payload.access_token;
  })();
  inFlight.set(key, refresh);
  try {
    return await refresh;
  } finally {
    inFlight.delete(key);
  }
}

export function invalidateMcpCredential(apiKey: ApiKey, identity: string, used: string): void {
  const key = cacheKey(identity, apiKey);
  if (cache.get(key)?.value === used) cache.delete(key);
}
