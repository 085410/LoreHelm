jest.mock('@langchain/mistralai', () => ({}));
import { loadEphemeralAgent } from '../../src/agents/load';
import { applyContextToAgent } from '../../src/agents/context';
import type { LoadAgentParams } from '../../src/agents/load';
import type { MCPManager } from '../../src/mcp/MCPManager';

test.each([undefined, [], ['selected']])(
  'ordinary chat uses only explicit selections, falling back to spec only when absent: %j',
  async (mcp) => {
    const getMCPServerTools = jest.fn(async (_userId: string, _serverName: string) => null);
    const req: LoadAgentParams['req'] = {
      user: { id: 'synthetic-owner', tenantId: 'synthetic-tenant' },
      body: { ephemeralAgent: mcp === undefined ? {} : { mcp } },
      config: {
        modelSpecs: { list: [{ name: 'fixture-spec', mcpServers: ['spec-default'] }] },
      } as LoadAgentParams['req']['config'],
    };
    const agent = await loadEphemeralAgent(
      { req, spec: 'fixture-spec', endpoint: 'deepseek', model_parameters: { model: 'fixture' } },
      { getAgent: async () => null, getMCPServerTools },
    );
    expect(getMCPServerTools.mock.calls.map((call) => call[1])).toEqual(mcp ?? ['spec-default']);
    expect(agent?.tools?.length).toBe((mcp ?? ['spec-default']).length);
  },
);

test('explicit no-MCP state does not reintroduce historical tool instructions', async () => {
  const formatInstructionsForContext = jest.fn(async () => 'should not be loaded');
  const agent = { id: 'fixture', instructions: 'Base prompt', tools: [] };
  await applyContextToAgent({
    agent,
    sharedRunContext: '',
    ephemeralAgent: { mcp: [] },
    mcpManager: { formatInstructionsForContext } as Pick<
      MCPManager,
      'formatInstructionsForContext'
    > as MCPManager,
  });
  expect(formatInstructionsForContext).not.toHaveBeenCalled();
  expect(agent.instructions).toBe('Base prompt');
});

test('an empty tool cache for a selected source uses current authorized expansion instead of silently dropping it', async () => {
  const agent = await loadEphemeralAgent(
    {
      req: { user: { id: 'synthetic-owner' }, body: { ephemeralAgent: { mcp: ['selected'] } } },
      endpoint: 'deepseek',
      model_parameters: { model: 'fixture' },
    },
    { getAgent: async () => null, getMCPServerTools: async () => ({}) },
  );
  expect(agent?.tools).toHaveLength(1);
  expect(agent?.tools?.[0]).toContain('selected');
});
