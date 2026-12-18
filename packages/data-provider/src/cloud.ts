import { z } from 'zod';

export const cloudFieldSchema = z.object({
  key: z.string().max(100),
  label: z.string().max(160),
  required: z.boolean(),
  secret: z.boolean(),
  location: z.enum(['header', 'query', 'endpoint']),
  name: z.string().max(100),
  prefix: z.string().max(30).default(''),
});
export const cloudListingSchema = z.object({
  id: z.string().max(200),
  provider: z.enum(['modelscope', 'manual']),
  upstreamId: z.string().max(200),
  name: z.string().max(160),
  description: z.string().max(2000),
  publisher: z.string().max(200),
  version: z.string().max(100).optional(),
  categories: z.array(z.string().max(100)).max(20).default([]),
  iconUrl: z.string().optional(),
  sourceUrl: z.string().url(),
  documentationUrl: z.string().url().optional(),
  termsUrl: z.string().url().optional(),
  transport: z.literal('streamable-http'),
  auth: z.enum(['none-or-oauth', 'fields', 'external']),
  fields: z.array(cloudFieldSchema).max(16),
  provenance: z.enum(['UPSTREAM_REMOTE', 'PROVIDER_DOCUMENTATION', 'USER_HOSTED']),
  fetchedAt: z.string(),
});
export type CloudListing = z.infer<typeof cloudListingSchema>;
export const cloudCatalogEntrySchema = cloudListingSchema.extend({
  transport: z.enum(['streamable-http', 'legacy-sse', 'local', 'unknown']),
  provenance: z.enum(['UPSTREAM_CATALOG', 'UPSTREAM_REMOTE', 'PROVIDER_DOCUMENTATION']),
  hosting: z.enum(['hosted', 'local', 'unknown']),
  availability: z.enum(['CONNECTABLE', 'UNVERIFIED', 'LOCAL_ONLY', 'LEGACY_SSE', 'EXTERNAL_SETUP']),
  admissionReason: z
    .enum([
      'DETAIL_REQUIRED',
      'NO_REMOTE_ENDPOINT',
      'PERSONAL_ENDPOINT_REQUIRED',
      'UNSUPPORTED_AUTH',
      'UNSUPPORTED_CONFIGURATION',
      'UNSAFE_REMOTE_CONFIGURATION',
      'MULTIPLE_REMOTE_CONFIGURATIONS',
      'DETAIL_UNAVAILABLE',
    ])
    .optional(),
  tags: z.array(z.string().max(100)).max(20).default([]),
  views: z.number().nonnegative().optional(),
});
export type CloudCatalogEntry = z.infer<typeof cloudCatalogEntrySchema>;
export type CloudHostingFilter = 'all' | 'hosted' | 'local';
export type CloudField = z.infer<typeof cloudFieldSchema>;
export const cloudToolSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(4096).default(''),
  inputSchema: z.object({ type: z.literal('object') }).passthrough(),
});
export type CloudTool = z.infer<typeof cloudToolSchema>;
export const cloudConnectionSchema = z.object({
  id: z.string(),
  listingId: z.string(),
  name: z.string(),
  auth: z.enum(['none-or-oauth', 'fields', 'external']),
  provider: z.enum(['modelscope', 'manual']),
  enabled: z.boolean(),
  disconnected: z.boolean(),
  configRevision: z.number(),
  credentialRevision: z.number(),
  schemaRevision: z.string(),
  authentication: z.enum(['PENDING', 'AUTHENTICATED', 'ANONYMOUS', 'REVOKED']),
  discovery: z.enum(['PENDING', 'COMPLETE', 'PARTIAL', 'FAILED']),
  health: z.enum(['UNKNOWN', 'READY', 'OFFLINE', 'INCOMPATIBLE']),
  reason: z.string().optional(),
  toolCount: z.number(),
  fields: z.array(cloudFieldSchema),
  sourceUrl: z.string(),
  principal: z.enum(['UNKNOWN', 'USER', 'APPLICATION']),
});
export type CloudConnection = z.infer<typeof cloudConnectionSchema>;
export type CloudConnectionTools = Pick<
  CloudConnection,
  'id' | 'configRevision' | 'credentialRevision' | 'schemaRevision' | 'discovery'
> & { tools: CloudTool[] };
export type CloudApproval = {
  id: string;
  name: string;
  summary: string;
  target: string;
  status: 'PENDING' | 'APPROVED' | 'DENIED' | 'CONSUMED' | 'EXPIRED' | 'INVALIDATED';
  expiresAt: string;
  autoApproveAt?: string;
};
export type CloudMarketPage = {
  listings: CloudCatalogEntry[];
  provider: 'modelscope';
  page: number;
  hasMore: boolean;
  cache: 'FRESH' | 'STALE' | 'UNAVAILABLE';
  error?: string;
  fetchedAt?: string;
  limited: boolean;
  total?: number;
  pageSize?: number;
  pageCount?: number;
  hosting?: CloudHostingFilter;
};
export type CloudInstall = { listingId: string; values: Record<string, string>; name?: string };
export type CloudChange = {
  configRevision: number;
  action: 'enable' | 'disable' | 'disconnect' | 'reconnect' | 'revoke' | 'configure';
  values?: Record<string, string>;
  endpoint?: string;
};

export type CloudHostedInstall = {
  listingId?: string;
  name: string;
  endpoint: string;
  transport: 'streamable-http';
  authentication: 'anonymous' | 'bearer' | 'api-key';
  secret?: string;
};

export type CloudDocument = {
  status: 'AVAILABLE' | 'MISSING' | 'RIGHTS_UNCONFIRMED' | 'UNAVAILABLE';
  markdown?: string;
  sourceUrl: string;
  fetchedAt?: string;
  method: 'MODELSCOPE_DETAIL_GET';
  license?: string;
  licenseUrl?: string;
  images: Record<string, string>;
};
export type CloudListingDetail = {
  listing: CloudListing | CloudCatalogEntry;
  document: CloudDocument;
};
