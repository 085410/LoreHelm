jest.mock('@langchain/mistralai', () => ({}));
import { buildAssistantOverview } from '../../src/agents/overview';
import type { OverviewDependencies, OverviewRevision } from '../../src/agents/overview';
import type { IAgent, ContextDimensionCatalog } from '@lorehelm/data-schemas';
import { StandardGraph, Providers } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { installInvocationGuard } from '../../src/agents/invocation';
import {
  applyRuntimeAuthorizationDeniedReason,
  createCapabilityRejectionCounts,
} from '../../src/businessSkills/runtime/capabilities';
const id = (n: number) => String(n).padStart(24, '0');
function fixture() {
  const agent = {
    id: 'agent',
    tenantId: 'tenant',
    sourceType: 'TENANT_MANAGED',
    provider: 'deepseek',
    model: 'fixture',
    toolExecutionMode: 'SKILL_DERIVED',
    skillBindings: [{ skillId: id(1) }, { skillId: id(2) }],
    knowledgeBaseIds: [id(8)],
  } as unknown as IAgent;
  const revision = {
    skillId: id(1),
    role: 'DATA_ACCESS',
    state: 'PUBLISHED',
    requiredCapabilities: [],
    toolMembers: [],
    resources: ['湖南', '湖北', '新疆'].map((name, i) => ({
      resourceKey: `r${i}`,
      name,
      status: 'ACTIVE',
      conditions: [{ dimensionKey: 'region', values: [name] }],
      requiredCapabilities: [{ key: name }],
      content: 'SECRET_RESOURCE_PROMPT',
    })),
  } as unknown as OverviewRevision;
  const deps: OverviewDependencies = {
    review: async () => ({ blocked: false, skillNames: [] }),
    knowledge: {
      getAgent: jest.fn(async () => agent),
      listGrantedKnowledgeBaseIds: jest.fn(async () => [id(8)]),
      listTenantPlatformKnowledgeEntitlements: jest.fn(async () => []),
      getKnowledgeBase: jest.fn(
        async () =>
          ({
            id: id(8),
            name: '大气知识库',
            description: '标准与规范',
            scope: 'TENANT_SHARED',
            status: 'READY',
          }) as never,
      ),
    },
    repository: {
      findOwnedSkillsByIds: jest.fn(async () => [
        {
          _id: id(1),
          name: '数据获取',
          ownershipScope: 'TENANT',
          tenantId: 'tenant',
          status: 'ACTIVE',
          publishedRevisionId: id(3),
        },
        {
          _id: id(2),
          name: '趋势分析',
          description: '基于取得的数据分析趋势',
          ownershipScope: 'TENANT',
          tenantId: 'tenant',
          status: 'ACTIVE',
          publishedRevisionId: id(4),
        },
      ]),
      findPublishedRevisionsByIds: jest.fn(async () => [
        {
          _id: id(3),
          skillId: id(1),
          state: 'PUBLISHED',
          role: 'DATA_ACCESS',
          routingDescriptor: 'SECRET_ROUTING',
        },
        {
          _id: id(4),
          skillId: id(2),
          state: 'PUBLISHED',
          role: 'ANALYSIS',
          routingDescriptor: 'SECRET_ROUTING',
        },
      ]),
    },
    revisions: jest.fn(async (skillId) =>
      skillId === id(1)
        ? revision
        : { ...revision, skillId: id(2), resources: [], requiredCapabilities: [], toolMembers: [] },
    ),
    dimensions: jest.fn(
      async () =>
        [
          {
            key: 'region',
            name: '业务地区',
            status: 'ACTIVE',
            values: ['湖南', '湖北', '新疆'].map((name) => ({ key: name, name, status: 'ACTIVE' })),
          },
        ] as ContextDimensionCatalog[],
    ),
    resolve: jest.fn(async () => ({
      status: 'RESOLVED',
      effectiveToolKeys: ['湖南', '湖北', '新疆'],
      coverage: ['湖南', '湖北', '新疆'].map((key) => ({
        requirement: { key },
        toolKeys: [key],
        missingQualifiers: [],
      })),
      missingRequirements: [],
      resolvedScopes: [],
    })),
  };
  return { input: { agent, tenantId: 'tenant', userId: 'viewer' }, deps, revision };
}
describe('automatic assistant overview', () => {
  test('bound published skills and authorized conditional coverage produce public metadata only', async () => {
    const f = fixture();
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result).toMatchObject({
      status: 'READY',
      scopes: [{ name: '业务地区', values: ['湖南', '湖北', '新疆'] }],
      skills: [
        { name: '数据获取', availability: 'AVAILABLE' },
        { name: '趋势分析', availability: 'AVAILABLE' },
      ],
      knowledge: [{ name: '大气知识库' }],
    });
    expect(JSON.stringify(result)).not.toMatch(/SECRET|toolMembers|skillId|revisionId|toolKeys/);
    expect(f.deps.resolve).toHaveBeenCalledTimes(1);
    expect(f.deps.knowledge.listGrantedKnowledgeBaseIds).toHaveBeenCalledWith('tenant', 'viewer');
  });
  test('execution-user denial hides a region while preserving other valid sources and methods', async () => {
    const f = fixture();
    f.deps.resolve = async () => ({
      status: 'PARTIAL',
      effectiveToolKeys: ['湖南'],
      coverage: [
        { requirement: { key: '湖南' }, toolKeys: ['湖南'], missingQualifiers: [] },
        { requirement: { key: '新疆' }, toolKeys: ['新疆'], missingQualifiers: [] },
      ],
      missingRequirements: [],
      resolvedScopes: [],
    });
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result.scopes[0].values).toEqual(['湖南']);
    expect(result.skills.find((skill) => skill.name === '趋势分析')?.availability).toBe(
      'AVAILABLE',
    );
  });
  test('confirmed runtime authorization denial reaches the home card without exposing tool identities', async () => {
    const f = fixture();
    f.deps.resolve = async () =>
      applyRuntimeAuthorizationDeniedReason({
        status: 'UNAVAILABLE',
        effectiveToolKeys: [],
        coverage: [],
        missingRequirements: [{ key: '湖南' }, { key: '湖北' }, { key: '新疆' }],
        resolvedScopes: [],
        diagnostics: {
          scopeCandidateCount: 0,
          resolvedScopeCount: 0,
          missingRequirementReasons: [],
          mappingRejectedCounts: { ...createCapabilityRejectionCounts(), TOOL_NOT_AUTHORIZED: 3 },
          mappingIdentityMatched: 3,
          mappingContractMatched: 3,
          userAuthorizedMatched: 0,
          userAuthorizedRejected: 3,
          lifecycleRejected: 0,
          driftedCandidateCount: 0,
          toolRejections: {
            PRIVATE_TOOL: { reason: 'RUNTIME_AUTHORIZATION_DENIED', capabilityKey: '湖南' },
          },
        },
      });
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result).toMatchObject({
      status: 'PARTIAL',
      scopes: [],
      skills: [
        { name: '数据获取', availability: 'UNAVAILABLE', reason: 'AUTHORIZATION_DENIED' },
        { name: '趋势分析', availability: 'AVAILABLE' },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|toolRejections|toolKeys|SECRET/);
  });
  test('cross-tenant and removed binding cannot expose stale metadata', async () => {
    const f = fixture();
    expect((await buildAssistantOverview({ ...f.input, tenantId: 'other' }, f.deps)).status).toBe(
      'UNAVAILABLE',
    );
    expect(f.deps.resolve).not.toHaveBeenCalled();
    f.input.agent.skillBindings = [];
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result.scopes).toEqual([]);
    expect(result.skills).toEqual([]);
  });
  test('disabled resource, failed contract and ungranted knowledge never appear available', async () => {
    const f = fixture();
    f.revision.resources[2].status = 'DISABLED';
    f.deps.knowledge.listGrantedKnowledgeBaseIds = async () => [];
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result.scopes[0].values).toEqual(['湖南', '湖北']);
    expect(result.knowledge).toEqual([]);
    f.deps.resolve = async () => ({
      status: 'FAILED',
      effectiveToolKeys: [],
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
    });
    expect((await buildAssistantOverview(f.input, f.deps)).skills[0]).toMatchObject({
      name: '数据获取',
      availability: 'UNAVAILABLE',
      reason: 'DEPENDENCY_UNAVAILABLE',
    });
  });
  test('six failed tool contracts preserve the bound skill and expose a safe reason', async () => {
    const f = fixture();
    f.deps.resolve = async () => ({
      status: 'UNAVAILABLE',
      effectiveToolKeys: [],
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
      diagnostics: {
        scopeCandidateCount: 0,
        resolvedScopeCount: 0,
        mappingRejectedCounts: {
          INACTIVE: 0,
          STALE: 0,
          FINGERPRINT_MISMATCH: 6,
          TOOL_NOT_CONFIGURED: 0,
          TOOL_NOT_AUTHORIZED: 0,
          SERVER_DISABLED: 0,
          QUALIFIER_MISMATCH: 0,
          LEGACY_SCOPE_PENDING: 0,
          SCOPE_MISMATCH: 0,
          TOOL_NOT_FOUND: 0,
          METADATA_MISSING: 0,
        },
        missingRequirementReasons: [],
      },
    });
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result.skills[0]).toMatchObject({
      name: '数据获取',
      availability: 'UNAVAILABLE',
      reason: 'CONTRACT_MISMATCH',
      unavailableToolCount: 6,
    });
    expect(result.skills[1].availability).toBe('AVAILABLE');
    expect(result.scopes).toEqual([]);
  });
  test('contract details identify the authorized tool and changed declaration without internal identities', async () => {
    const f = fixture();
    f.deps.resolve = async () => ({
      status: 'UNAVAILABLE',
      effectiveToolKeys: [],
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
      diagnostics: {
        scopeCandidateCount: 0,
        resolvedScopeCount: 0,
        mappingRejectedCounts: {
          ...createCapabilityRejectionCounts(),
          FINGERPRINT_MISMATCH: 1,
        },
        missingRequirementReasons: [],
        toolContractIssues: [
          {
            providerName: 'Rate 湖北大气 MCP',
            toolName: 'query_air_quality',
            reason: 'FINGERPRINT_MISMATCH',
            compatible: false,
            diffs: [
              {
                kind: 'UNKNOWN',
                path: 'input.time_expression.default',
                breaking: true,
                before: '未声明',
                after: '"当前"',
              },
            ],
            ...{ mappingId: 'PRIVATE_MAPPING', inputSchema: 'PRIVATE_SCHEMA' },
          },
        ],
      },
    });
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result.skills[0].toolContractIssues).toEqual([
      {
        providerName: 'Rate 湖北大气 MCP',
        toolName: 'query_air_quality',
        reason: 'FINGERPRINT_MISMATCH',
        compatible: false,
        diffs: [
          {
            kind: 'UNKNOWN',
            path: 'input.time_expression.default',
            breaking: true,
            before: '未声明',
            after: '"当前"',
          },
        ],
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|mappingId|inputSchema|SECRET/);
  });
  test('stale bindings expose their details even when the current declaration matches the stored snapshot', async () => {
    const f = fixture();
    f.deps.resolve = async () => ({
      status: 'UNAVAILABLE',
      effectiveToolKeys: [],
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
      diagnostics: {
        scopeCandidateCount: 0,
        resolvedScopeCount: 0,
        mappingRejectedCounts: { ...createCapabilityRejectionCounts(), STALE: 1 },
        missingRequirementReasons: [],
        toolContractIssues: [
          {
            providerName: 'Rate 湖北大气 MCP',
            toolName: 'query_air_quality',
            reason: 'STALE',
            compatible: true,
            diffs: [],
          },
        ],
      },
    });
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result.skills[0]).toMatchObject({
      reason: 'CONTRACT_MISMATCH',
      unavailableToolCount: 1,
      toolContractIssues: [{ reason: 'STALE', diffs: [] }],
    });
  });
  test('metadata failure remains explicit and does not invent absence of all capabilities', async () => {
    const f = fixture();
    f.deps.resolve = async () => {
      throw new Error('metadata unavailable');
    };
    const result = await buildAssistantOverview(f.input, f.deps);
    expect(result.status).toBe('PARTIAL');
    expect(result.skills.find((skill) => skill.name === '趋势分析')?.availability).toBe(
      'AVAILABLE',
    );
    expect(result.scopes).toEqual([]);
  });
  test('capability questions receive the same overview in real SDK system input without activating tools', async () => {
    const f = fixture();
    const overview = await buildAssistantOverview(f.input, f.deps);
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'fixture',
          provider: Providers.OPENAI,
          tools: [],
          instructions: 'Scenario requirements were not established.',
        },
      ],
    });
    const context = graph.agentContexts.get('fixture')!;
    installInvocationGuard(context, 1048576, {}, undefined, [], overview);
    const messages = context.pruneMessages!({
      messages: [new HumanMessage('有哪些省份可以查询？')],
    }).context;
    const wire = await context.systemRunnable!.invoke(messages);
    expect(wire[0].content).toContain('LOREHELM_ASSISTANT_OVERVIEW_V1');
    expect(wire[0].content).toContain('新疆');
    expect(wire[0].content).toContain('Do not require a province/date first');
    expect(context.getToolsForBinding()).toHaveLength(0);
  });
});
