import { admitRemote, remoteMetadata } from '../../src/cloud/admission';
import { cloudCatalogEntrySchema } from '@lorehelm/data-provider';
const listing = cloudCatalogEntrySchema.parse({
  id: 'a'.repeat(32),
  upstreamId: 'publisher/service',
  provider: 'modelscope',
  name: 'Remote',
  description: '',
  publisher: 'publisher',
  sourceUrl: 'https://modelscope.cn/mcp/servers/publisher/service',
  transport: 'unknown',
  auth: 'external',
  fields: [],
  provenance: 'UPSTREAM_CATALOG',
  hosting: 'hosted',
  availability: 'UNVERIFIED',
  fetchedAt: new Date().toISOString(),
});
const metadata = (config: object, env_schema: object = {}) =>
  remoteMetadata.parse({
    server_config: [{ mcpServers: { remote: config } }],
    env_schema,
  });
test('direct HTTP configurations are admitted without executing local alternatives; exact duplicates coalesce', () => {
  const parsed = remoteMetadata.parse({
    server_config: [
      { mcpServers: { one: { type: 'http', url: 'https://mcp.supabase.com/mcp' } } },
      { mcpServers: { two: { type: 'streamable-http', url: 'https://mcp.supabase.com/mcp' } } },
      { mcpServers: { local: { command: 'npx', args: ['never-run'] } } },
    ],
  });
  expect(admitRemote(listing, parsed)).toMatchObject({
    availability: 'CONNECTABLE',
    transport: 'streamable-http',
    fields: [],
    endpoint: 'https://mcp.supabase.com/mcp',
    provenance: 'UPSTREAM_REMOTE',
  });
});
test('only schema-declared placeholders become fields; sample and test values are discarded', () => {
  const result = admitRemote(
    listing,
    metadata(
      {
        type: 'http',
        url: 'https://public.example.com/mcp?key=${KEY}',
        headers: { Authorization: 'Bearer ${TOKEN}' },
      },
      {
        properties: {
          KEY: { type: 'string', default: 'never-cache-default' },
          TOKEN: { type: 'string', test_value: 'never-cache-sample' },
        },
        required: ['KEY', 'TOKEN'],
      },
    ),
  );
  expect(result.availability).toBe('CONNECTABLE');
  expect(result.endpoint).toBe('https://public.example.com/mcp');
  expect(result.fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: 'KEY', location: 'query', name: 'key', required: true }),
      expect.objectContaining({
        key: 'TOKEN',
        location: 'header',
        name: 'Authorization',
        prefix: 'Bearer ',
      }),
    ]),
  );
  expect(JSON.stringify(result)).not.toContain('never-cache');
});
test.each([
  [{ type: 'sse', url: 'https://public.example.com/sse' }, 'LEGACY_SSE'],
  [{ type: 'http', url: 'http://127.0.0.1/mcp' }, 'UNVERIFIED'],
  [{ type: 'http', url: 'https://127.0.0.1/mcp' }, 'UNVERIFIED'],
  [{ url: 'https://public.example.com/mcp?token=private-value' }, 'UNVERIFIED'],
  [{ url: 'https://public.example.com/private-user-session/mcp' }, 'UNVERIFIED'],
  [
    { url: 'https://public.example.com/mcp', headers: { Authorization: 'Bearer private-value' } },
    'UNVERIFIED',
  ],
  [{ url: 'https://public.example.com/mcp', headers: { Cookie: '${TOKEN}' } }, 'UNVERIFIED'],
  [{ command: 'npx', args: ['mcp-remote', 'https://public.example.com/mcp'] }, 'EXTERNAL_SETUP'],
])(
  'unsafe, legacy, private and package configurations are never directly admitted (%p)',
  (config, expected) => {
    const result = admitRemote(
      listing,
      metadata(config, { properties: { TOKEN: { type: 'string' } } }),
    );
    expect(result.availability).toBe(expected);
    expect(result.endpoint).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('private-value');
  },
);
test('conflicting remote targets do not silently select a server', () => {
  expect(
    admitRemote(
      listing,
      remoteMetadata.parse({
        server_config: [
          {
            mcpServers: {
              one: { type: 'http', url: 'https://one.example.com/mcp' },
              two: { type: 'http', url: 'https://two.example.com/mcp' },
            },
          },
        ],
      }),
    ).admissionReason,
  ).toBe('MULTIPLE_REMOTE_CONFIGURATIONS');
});
test('hosting, local packages and the linked provider documentation have distinct admission states', () => {
  expect(admitRemote(listing, metadata({ command: 'npx' })).availability).toBe('EXTERNAL_SETUP');
  expect(
    admitRemote({ ...listing, hosting: 'local' }, metadata({ command: 'npx' })).availability,
  ).toBe('LOCAL_ONLY');
  const microsoft = { ...listing, upstreamId: '@com.microsoft/microsoft-learn-mcp' };
  expect(
    admitRemote(microsoft, { source_url: 'https://github.com/MicrosoftDocs/mcp' }),
  ).toMatchObject({
    availability: 'CONNECTABLE',
    endpoint: 'https://learn.microsoft.com/api/mcp',
    provenance: 'PROVIDER_DOCUMENTATION',
  });
  expect(
    admitRemote(microsoft, { source_url: 'https://unrelated.example.com' }).availability,
  ).not.toBe('CONNECTABLE');
});

test('the exact Tavily catalog identity and linked official repository admit the documented remote Key template', () => {
  const tavily = { ...listing, upstreamId: '@tavily-ai/tavily-mcp' };
  const result = admitRemote(tavily, {
    source_url: 'https://github.com/tavily-ai/tavily-mcp',
    server_config: [{ mcpServers: { tavily: { command: 'npx' } } }],
  });
  expect(result).toMatchObject({
    availability: 'CONNECTABLE',
    endpoint: 'https://mcp.tavily.com/mcp/',
    documentationUrl: 'https://docs.tavily.com/documentation/mcp',
    provenance: 'PROVIDER_DOCUMENTATION',
    auth: 'fields',
    fields: [
      { key: 'apiKey', name: 'tavilyApiKey', location: 'query', required: true, secret: true },
    ],
  });
  expect(
    admitRemote(tavily, { source_url: 'https://unrelated.example.com' }).availability,
  ).not.toBe('CONNECTABLE');
  expect(
    admitRemote(listing, { source_url: 'https://github.com/tavily-ai/tavily-mcp' }).availability,
  ).not.toBe('CONNECTABLE');
});
