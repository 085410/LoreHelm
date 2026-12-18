import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { cloudToolSchema } from '@lorehelm/data-provider';
import type { CloudTool } from '@lorehelm/data-provider';
import type { PersonalMCPConnectionRecord } from '@lorehelm/data-schemas';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import { cloudFetch, publicCloudUrl } from './http';
import { CloudError } from './errors';

export type CloudSecrets = {
  endpoint: string;
  values: Record<string, string>;
  oauth?: {
    client?: OAuthClientInformationMixed;
    tokens?: OAuthTokens;
    expiresAt?: number;
    discovery?: OAuthDiscoveryState;
  };
};
export type CloudOwner = { tenantId: string; userId: string };
export type CloudRow = PersonalMCPConnectionRecord & { _id: { toString(): string } };
type Lease = {
  client: Client;
  changed: boolean;
  timer: ReturnType<typeof setTimeout>;
  close: () => Promise<void>;
  snapshot: CloudRow;
  installation: boolean;
};
const leases = new Map<string, Lease>();
const pending = new Map<string, Promise<Lease>>();
const generations = new Map<string, number>();
export const cloudIdentity = (row: CloudRow): string =>
  JSON.stringify([row.tenantId, row.userId, String(row._id)]);
export const cloudAlias = (connectionId: string, rawName: string): string =>
  'cloud_' +
  createHash('sha256')
    .update(JSON.stringify(['PERSONAL_PUBLIC_MCP', connectionId, rawName]))
    .digest('hex')
    .slice(0, 40);
function canonicalSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSchema);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalSchema(item)]),
    );
  return value;
}
export const cloudSchemaRevision = (tools: CloudTool[]): string =>
  createHash('sha256')
    .update(
      JSON.stringify(canonicalSchema([...tools].sort((a, b) => a.name.localeCompare(b.name)))),
    )
    .digest('hex');
export function cloudReady(row: PersonalMCPConnectionRecord): boolean {
  return (
    ['modelscope', 'manual'].includes(row.listing.provider) &&
    row.listing.transport === 'streamable-http' &&
    row.enabled &&
    !row.disconnected &&
    row.health === 'READY' &&
    ['ANONYMOUS', 'AUTHENTICATED'].includes(row.authentication) &&
    ['COMPLETE', 'PARTIAL'].includes(row.discovery) &&
    row.tools.length > 0
  );
}
export async function closeCloudConnections(
  owner: CloudOwner,
  connectionId: string,
): Promise<void> {
  const base = JSON.stringify([owner.tenantId, owner.userId, connectionId]);
  const generation = (generations.get(base) ?? 0) + 1;
  generations.set(base, generation);
  const cleanup = setTimeout(() => {
    if (
      generations.get(base) === generation &&
      ![...leases.keys(), ...pending.keys()].some((key) => key.startsWith(base + ':'))
    )
      generations.delete(base);
  }, 120_000);
  cleanup.unref();
  await Promise.allSettled(
    [...leases]
      .filter(([key]) => key.startsWith(base + ':'))
      .map(async ([key, lease]) => {
        leases.delete(key);
        clearTimeout(lease.timer);
        await lease.close();
      }),
  );
}
export function cloudEndpoint(
  row: PersonalMCPConnectionRecord,
  secret: CloudSecrets,
): { url: URL; headers: Record<string, string> } {
  if (!['modelscope', 'manual'].includes(row.listing.provider))
    throw new CloudError('CLOUD_SOURCE_UNSUPPORTED');
  if (row.listing.transport !== 'streamable-http')
    throw new CloudError('CLOUD_TRANSPORT_UNSUPPORTED');
  const url = publicCloudUrl(secret.endpoint);
  const headers: Record<string, string> = {};
  for (const field of row.listing.fields) {
    const value = secret.values[field.key];
    if (field.required && !value) throw new CloudError('CLOUD_CONFIGURATION_REQUIRED');
    if (!value || field.location === 'endpoint') continue;
    if (/[\r\n]/.test(value)) throw new CloudError('CLOUD_CONFIGURATION_INVALID');
    if (field.location === 'query') url.searchParams.set(field.name, value);
    else headers[field.name] = field.prefix + value;
  }
  if (secret.oauth?.tokens) headers.Authorization = `Bearer ${secret.oauth.tokens.access_token}`;
  return { url, headers };
}
export async function cloudConnection(
  row: CloudRow,
  secret: CloudSecrets,
  session: string,
): Promise<Lease> {
  const base = cloudIdentity(row);
  const tokenEpoch = createHash('sha256')
    .update(secret.oauth?.tokens?.access_token ?? '')
    .digest('hex');
  const key = `${base}:${row.configRevision}:${row.credentialRevision}:${tokenEpoch}:${createHash('sha256').update(session).digest('hex')}`;
  const existing = leases.get(key);
  if (existing && !existing.changed) {
    existing.timer.refresh();
    return existing;
  }
  if (existing) {
    leases.delete(key);
    clearTimeout(existing.timer);
    await existing.close().catch(() => undefined);
  }
  const active = pending.get(key);
  if (active) return active;
  const generation = generations.get(base) ?? 0;
  const task = (async () => {
    if (leases.size + pending.size >= 100) throw new CloudError('CLOUD_CONNECTION_CAPACITY', 503);
    const { url, headers } = cloudEndpoint(row, secret);
    const initialization = new AbortController();
    let initializing = true;
    const initializationTimer = setTimeout(() => initialization.abort(), 20_000);
    initializationTimer.unref();
    let failure: CloudError | undefined;
    const fetchFn: typeof cloudFetch = async (input, init) => {
      const target = publicCloudUrl(input instanceof Request ? input.url : String(input));
      if (target.origin !== url.origin) throw new CloudError('CLOUD_CROSS_ORIGIN_BLOCKED');
      try {
        const mergedHeaders = new Headers(init?.headers);
        for (const [name, value] of Object.entries(headers)) mergedHeaders.set(name, value);
        const response = await cloudFetch(input, {
          ...init,
          signal: AbortSignal.any([
            ...(init?.signal ? [init.signal] : []),
            ...(initializing ? [initialization.signal] : []),
          ]),
          headers: mergedHeaders,
        });
        if (response.status === 429) {
          await response.body?.cancel();
          throw new CloudError('CLOUD_REMOTE_RATE_LIMITED', 429);
        }
        if (response.status === 404) {
          await response.body?.cancel();
          throw new CloudError('CLOUD_ENDPOINT_NOT_FOUND', 404);
        }
        if (response.status === 410) {
          await response.body?.cancel();
          throw new CloudError('CLOUD_REMOTE_GONE', 410);
        }
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel();
          throw new CloudError('CLOUD_AUTHORIZATION_REQUIRED', 401);
        }
        return response;
      } catch (error) {
        if (error instanceof CloudError) failure = error;
        throw error;
      }
    };
    const client = new Client(
      { name: 'LoreHelm-Cloud-MCP', version: '1.0.0' },
      { capabilities: {} },
    );
    const transport = new StreamableHTTPClientTransport(url, {
      fetch: fetchFn,
      requestInit: { headers },
    });
    const timer = setTimeout(() => {
      leases.delete(key);
      void client.close().catch(() => undefined);
    }, 15 * 60_000);
    timer.unref();
    const lease: Lease = {
      client,
      snapshot: row,
      installation: session === 'installation',
      changed: false,
      timer,
      close: async () => {
        if (leases.get(key) === lease) leases.delete(key);
        clearTimeout(timer);
        await client.close();
      },
    };
    client.onclose = () => {
      if (leases.get(key) === lease) leases.delete(key);
      clearTimeout(timer);
      lease.changed = true;
    };
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      lease.changed = true;
    });
    try {
      await client.connect(transport, { timeout: 20_000 });
      if ((generations.get(base) ?? 0) !== generation)
        throw new CloudError('CLOUD_CONNECTION_CHANGED');
      leases.set(key, lease);
      return lease;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith("Server's protocol version is not supported:")
      )
        failure = new CloudError('CLOUD_PROTOCOL_UNSUPPORTED', 400);
      clearTimeout(timer);
      await client.close().catch(() => undefined);
      throw failure ?? new CloudError('CLOUD_CONNECTION_FAILED', 503);
    } finally {
      initializing = false;
      clearTimeout(initializationTimer);
    }
  })().finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}
export async function listCloudTools(
  client: Client,
  signal?: AbortSignal,
): Promise<{ tools: CloudTool[]; complete: boolean }> {
  const tools: CloudTool[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  const deadline = Date.now() + 30_000;
  for (let page = 0; page < 20; page++) {
    signal?.throwIfAborted();
    try {
      const result = await client.listTools(cursor ? { cursor } : undefined, {
        signal,
        timeout: Math.max(1, Math.min(10_000, deadline - Date.now())),
      });
      for (const raw of result.tools) {
        const parsed = cloudToolSchema.safeParse({
          ...raw,
          description: raw.description?.slice(0, 4096) ?? '',
        });
        if (
          !parsed.success ||
          !safeCloudSchema(parsed.data.inputSchema) ||
          tools.some((tool) => tool.name === raw.name)
        )
          return { tools, complete: false };
        bytes += Buffer.byteLength(JSON.stringify(parsed.data));
        if (tools.length >= 200 || bytes > 512 * 1024 || Date.now() > deadline)
          return { tools, complete: false };
        tools.push(parsed.data);
      }
      if (!result.nextCursor) return { tools, complete: true };
      if (seen.has(result.nextCursor)) return { tools, complete: false };
      seen.add(result.nextCursor);
      cursor = result.nextCursor;
    } catch {
      signal?.throwIfAborted();
      if (tools.length) return { tools, complete: false };
      throw new CloudError('CLOUD_DISCOVERY_FAILED', 503);
    }
  }
  return { tools, complete: false };
}

/** Bound untrusted schema traversal before the shared schema converter or model ever sees it. */
export function safeCloudSchema(schema: unknown): boolean {
  const pending = [{ value: schema, depth: 0 }];
  const seen = new Set<object>();
  let nodes = 0;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (++nodes > 4096 || depth > 32) return false;
    if (!value || typeof value !== 'object') continue;
    if (seen.has(value)) return false;
    seen.add(value);
    const entries = Object.entries(value);
    if (entries.length > 256) return false;
    for (const [key, item] of entries) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) return false;
      if (key === '$ref' && (typeof item !== 'string' || !item.startsWith('#/'))) return false;
      pending.push({ value: item, depth: depth + 1 });
    }
  }
  return Buffer.byteLength(JSON.stringify(schema)) <= 64 * 1024;
}

/** Cross-worker invalidation: every process reconciles only the personal clients it owns. */
export async function reconcileCloudConnections(
  valid: (row: CloudRow, installation: boolean) => Promise<boolean>,
): Promise<void> {
  const checks = new Map<string, Promise<boolean>>();
  await Promise.allSettled(
    [...leases].map(async ([key, lease]) => {
      const row = lease.snapshot;
      const identity = JSON.stringify([
        cloudIdentity(row),
        row.configRevision,
        row.credentialRevision,
        row.schemaRevision,
        lease.installation,
      ]);
      let check = checks.get(identity);
      if (!check) {
        check = valid(row, lease.installation).catch(() => false);
        checks.set(identity, check);
      }
      if (!(await check) && leases.get(key) === lease) {
        leases.delete(key);
        clearTimeout(lease.timer);
        await lease.close();
      }
    }),
  );
}
