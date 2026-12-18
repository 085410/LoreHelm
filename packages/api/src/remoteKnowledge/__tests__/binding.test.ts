import type { ParsedServerConfig } from '~/mcp/types';
import { remoteKnowledgeConfig } from '../config';
import { remoteKnowledgeMCPMatches } from '../mcp';

const binding = remoteKnowledgeConfig({
  LOREPIER_WIKI_TENANT_ID: 'tenant-a',
  LOREPIER_WIKI_KB_ID: '11111111-1111-4111-8111-111111111111',
  LOREPIER_WIKI_MCP_ENDPOINT_ID: '22222222-2222-4222-8222-222222222222',
  LOREPIER_WIKI_MCP_SERVER_ID: '6ae9e448ee1294e5c775120b',
  LOREPIER_WIKI_PUBLIC_URL: 'https://lorepier.example.test',
});
const config: ParsedServerConfig = {
  type: 'streamable-http',
  url: `https://lorepier.example.test/mcp/${binding.mcpEndpointId}`,
  dbId: binding.serverId,
};

describe('remote Wiki to MCP source binding', () => {
  test('requires the concrete service record and exact original endpoint', () => {
    expect(remoteKnowledgeMCPMatches(config, binding)).toBe(true);
    expect(remoteKnowledgeMCPMatches(undefined, binding)).toBe(false);
    expect(remoteKnowledgeMCPMatches({ ...config, dbId: 'another-service' }, binding)).toBe(false);
  });

  test.each([
    'https://another-lorepier.example.test/mcp/22222222-2222-4222-8222-222222222222',
    'https://lorepier.example.test/mcp/another-endpoint',
    'https://lorepier.example.test/mcp/22222222-2222-4222-8222-222222222222?knowledge_base_id=another',
    'https://lorepier.example.test/mcp/22222222-2222-4222-8222-222222222222#another',
    'https://user:password@lorepier.example.test/mcp/22222222-2222-4222-8222-222222222222',
  ])('rejects service retargeting: %s', (url) => {
    expect(remoteKnowledgeMCPMatches({ ...config, url }, binding)).toBe(false);
  });

  test('accepts the same endpoint through the explicitly configured internal origin', () => {
    expect(
      remoteKnowledgeMCPMatches(
        {
          ...config,
          url: `${binding.baseUrl}/mcp/${binding.mcpEndpointId}`,
        },
        binding,
      ),
    ).toBe(true);
  });
});
