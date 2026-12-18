import { z } from 'zod';
import type { CloudCatalogEntry, CloudField } from '@lorehelm/data-provider';
import { publicCloudUrl } from './http';

const server = z.object({
  type: z.string().optional(),
  transport: z.string().optional(),
  transportType: z.string().optional(),
  url: z.string().optional(),
  serverUrl: z.string().optional(),
  command: z.string().optional(),
  headers: z.record(z.string()).optional(),
});
const environment = z.object({
  properties: z.record(z.object({ type: z.string().optional() })).nullish(),
  required: z.array(z.string()).nullish(),
});
export const remoteMetadata = z.object({
  server_config: z.array(z.object({ mcpServers: z.record(server).optional() })).nullish(),
  env_schema: environment.nullish(),
  source_url: z.string().optional(),
});
type Metadata = z.infer<typeof remoteMetadata>;
export type Admission = Pick<
  CloudCatalogEntry,
  'availability' | 'transport' | 'auth' | 'fields' | 'provenance' | 'admissionReason'
> & { endpoint?: string; documentationUrl?: string; termsUrl?: string };
const placeholder = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const reservedHeader =
  /^(?:host|cookie|set-cookie|proxy-.*|connection|content-.*|accept|origin|referer|mcp-.*|last-event-id|transfer-encoding)$/i;
const requiredPersonalQuery =
  /(?:key|token|secret|password|auth|signature|credential|session|account|project)/i;
const publicPath = /^(?:\/(?:api\/)?mcp\/?|\/v\d+(?:\/mcp)?\/?)$/;
const base: Admission = {
  availability: 'UNVERIFIED',
  transport: 'unknown',
  auth: 'external',
  fields: [],
  provenance: 'UPSTREAM_CATALOG',
  admissionReason: 'NO_REMOTE_ENDPOINT',
};

function remoteConfiguration(config: z.infer<typeof server>, metadata: Metadata): Admission {
  const endpoint = config.url ?? config.serverUrl;
  if (!endpoint) return base;
  const type = (config.type ?? config.transport ?? config.transportType ?? '').toLowerCase();
  if (['sse', 'http+sse', 'http-sse'].includes(type) || /\/sse\/?(?:\?|$)/i.test(endpoint))
    return { ...base, availability: 'LEGACY_SSE', transport: 'legacy-sse' };
  if (config.command || (type && !['http', 'streamable-http', 'streamablehttp'].includes(type)))
    return { ...base, admissionReason: 'UNSUPPORTED_CONFIGURATION' };
  try {
    const target = publicCloudUrl(endpoint);
    if (!publicPath.test(target.pathname))
      return { ...base, admissionReason: 'PERSONAL_ENDPOINT_REQUIRED' };
    const fields: CloudField[] = [];
    const required = new Set(metadata.env_schema?.required ?? []);
    const properties = metadata.env_schema?.properties ?? {};
    const add = (name: string, value: string, location: 'query' | 'header'): boolean => {
      const match = value.match(/^(.*?)\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/);
      if (!match || !properties[match[2]] || properties[match[2]].type !== 'string') return false;
      if (location === 'query' && match[1]) return false;
      if (match[1].length > 30 || /[\r\n]/.test(match[1])) return false;
      if (
        location === 'header' &&
        (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || reservedHeader.test(name))
      )
        return false;
      if (fields.some((field) => field.key === match[2])) return false;
      fields.push({
        key: match[2],
        label: match[2],
        required: required.has(match[2]),
        secret: true,
        location,
        name,
        prefix: match[1],
      });
      return fields.length <= 16;
    };
    for (const [name, value] of [...target.searchParams]) {
      if (placeholder.test(value)) {
        if (!add(name, value, 'query')) return { ...base, admissionReason: 'UNSUPPORTED_AUTH' };
        target.searchParams.delete(name);
      } else if (
        requiredPersonalQuery.test(name) ||
        /\$\{|[<>]/.test(value) ||
        !(
          (name === 'read_only' && /^(true|false)$/.test(value)) ||
          (name === 'features' && /^[a-z_,]+$/.test(value))
        )
      ) {
        return { ...base, admissionReason: 'PERSONAL_ENDPOINT_REQUIRED' };
      }
    }
    for (const [name, value] of Object.entries(config.headers ?? {})) {
      if (!add(name, value, 'header')) return { ...base, admissionReason: 'UNSUPPORTED_AUTH' };
    }
    if ([...required].some((key) => !fields.some((field) => field.key === key)))
      return { ...base, admissionReason: 'UNSUPPORTED_AUTH' };
    return {
      availability: 'CONNECTABLE',
      transport: 'streamable-http',
      auth: fields.length ? 'fields' : 'none-or-oauth',
      fields,
      provenance: 'UPSTREAM_REMOTE',
      endpoint: target.href,
    };
  } catch {
    return { ...base, admissionReason: 'UNSAFE_REMOTE_CONFIGURATION' };
  }
}

export function admitRemote(listing: CloudCatalogEntry, metadata: Metadata): Admission {
  const configs = (metadata.server_config ?? []).flatMap((entry) =>
    Object.values(entry.mcpServers ?? {}),
  );
  const candidates = new Map<string, Admission>();
  let rejected: Admission | undefined;
  for (const config of configs) {
    if (!config.url && !config.serverUrl) continue;
    const admission = remoteConfiguration(config, metadata);
    if (admission.availability === 'CONNECTABLE')
      candidates.set(JSON.stringify([admission.endpoint, admission.fields]), admission);
    else rejected = admission;
  }
  if (candidates.size === 1) return [...candidates.values()][0];
  if (candidates.size > 1) return { ...base, admissionReason: 'MULTIPLE_REMOTE_CONFIGURATIONS' };
  if (rejected) return rejected;
  // This fallback is evidence from the linked provider repository, not a second market.
  if (
    listing.upstreamId === '@com.microsoft/microsoft-learn-mcp' &&
    metadata.source_url === 'https://github.com/MicrosoftDocs/mcp'
  )
    return {
      availability: 'CONNECTABLE',
      transport: 'streamable-http',
      auth: 'none-or-oauth',
      fields: [],
      provenance: 'PROVIDER_DOCUMENTATION',
      endpoint: 'https://learn.microsoft.com/api/mcp',
      documentationUrl: 'https://github.com/MicrosoftDocs/mcp',
    };
  if (
    listing.upstreamId === '@tavily-ai/tavily-mcp' &&
    metadata.source_url === 'https://github.com/tavily-ai/tavily-mcp'
  )
    return {
      availability: 'CONNECTABLE',
      transport: 'streamable-http',
      auth: 'fields',
      fields: [
        {
          key: 'apiKey',
          label: 'TAVILY_API_KEY',
          required: true,
          secret: true,
          location: 'query',
          name: 'tavilyApiKey',
          prefix: '',
        },
      ],
      provenance: 'PROVIDER_DOCUMENTATION',
      endpoint: 'https://mcp.tavily.com/mcp/',
      documentationUrl: 'https://docs.tavily.com/documentation/mcp',
    };
  if (listing.hosting === 'hosted')
    return {
      ...base,
      availability: 'EXTERNAL_SETUP',
      admissionReason: 'PERSONAL_ENDPOINT_REQUIRED',
    };
  if (configs.some((config) => config.command) || listing.hosting === 'local')
    return { ...base, availability: 'LOCAL_ONLY', transport: 'local' };
  return base;
}
