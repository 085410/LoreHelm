jest.mock('@langchain/mistralai', () => ({}));
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { writeFileSync } from 'node:fs';
import { sanitizeMessageForTransmit } from '../../src/utils/message';
import { createModelAudit } from '../../src/agents/audit';
import { installInvocationGuard } from '../../src/agents/invocation';
import { HumanMessage, AIMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import { Keyv } from 'keyv';
import { MCPManager } from '../../src/mcp/MCPManager';
import { FlowStateManager } from '../../src/flow/manager';
import type { ParsedServerConfig } from '../../src/mcp/types';
import type { RequestBody } from '../../src/types';
import type { MCPOAuthTokens } from '../../src/mcp/oauth';
import {
  createMCPToolKey,
  executionTraceSchema,
  mergeExecutionTrace,
} from '@lorehelm/data-provider';
import type { ExecutionTraceUpdate, ExecutionEvent } from '@lorehelm/data-provider';
import {
  startExecutionTrace,
  executionTrace,
  auditEvent,
  auditTool,
  finishExecutionTrace,
  flushExecutionTrace,
  linkExecutionTrace,
  setAuditIdentity,
} from '../../src/agents/audit';
import { CAPABILITY_REJECTION_CODES } from '../../src/businessSkills/runtime/capabilities';
import type { CapabilityRejectionCode } from '../../src/businessSkills/runtime/capabilities';
import {
  auditRouting,
  auditRuntime,
  auditVerification,
  auditPreparationStart,
} from '../../src/agents/auditStages';
import {
  initializeTaskCoverage,
  recordTaskEvidence,
  taskCoverage,
} from '../../src/agents/coverage';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';

test('routing progress is emitted before completion and resolves in the same trace node', async () => {
  const scope = {};
  const updates: ExecutionTraceUpdate[] = [];
  startExecutionTrace(scope, {
    emit: (update) => {
      updates.push(update);
    },
  });
  auditPreparationStart(scope, 'ROUTING');
  await flushExecutionTrace(scope);
  expect(updates[0].data.events[0]).toMatchObject({
    id: 'routing',
    status: 'RUNNING',
    shortSummary: '已收到请求，正在选择适用的编排方案',
  });
  auditRouting(scope, { status: 'NONE', candidateCount: 0, warnings: [] }, 120);
  await flushExecutionTrace(scope);
  const events = executionTrace(scope)!.events;
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    id: 'routing',
    sequence: 1,
    status: 'SKIPPED',
    durationMs: 120,
  });
  expect(events[0].timestamp).toBe(updates[0].data.events[0].timestamp);
});
import { finalizeDelivery, persistDeliveryFailure } from '../../src/agents/finalization';
import {
  prepareBusinessToolLoading,
  createBusinessToolSearch,
} from '../../src/businessSkills/runtime/loading';

const key = createMCPToolKey('observations', 'rate-fixture');
let server: McpServer;
let client: Client;
beforeAll(async () => {
  server = new McpServer({ name: 'audit-fixture', version: '1' });
  server.registerTool(
    'observations',
    { inputSchema: { count: z.number() }, outputSchema: { result: z.string() } },
    async ({ count }) => {
      const text = JSON.stringify({
        apiCount: 2425,
        recordCount: count,
        stationFilter: '57687',
        records: Array.from({ length: count }, (_, i) => ({
          Time: new Date(Date.UTC(2026, 8, 28, i)).toISOString(),
          SStation: '57687',
          Temperature: i,
        })),
      });
      return {
        content: [{ type: 'text', text }],
        structuredContent: { result: text },
        isError: false,
      };
    },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'audit-client', version: '1' });
  await server.connect(a);
  await client.connect(b);
});
afterAll(async () => {
  await client.close();
  await server.close();
});

function setup(query = '查询长沙市2026-09-28至2026-09-29的逐小时数据') {
  const scope = {};
  startExecutionTrace(scope, {
    conversationId: 'conversation',
    messageId: 'response',
    parentMessageId: 'user',
  });
  seriesRequest(scope).query = query;
  initializeTaskCoverage(scope, query, 'FETCH_REQUIRED', 'WORKFLOW');
  return scope;
}
function tool(scope: object, count: number) {
  return invokeGuardedTool({
    scope,
    toolCallId: `call-${count}`,
    key: JSON.stringify(['rate-fixture', 'observations']),
    source: '测试观测 MCP',
    args: {
      count,
      stationCode: '57687',
      token: 'DO_NOT_EXPOSE_TOKEN',
      url: 'http://10.10.1.1/private',
    },
    invoke: (args) =>
      client.callTool({ name: 'observations', arguments: { count: args.count } }) as ReturnType<
        Parameters<typeof invokeGuardedTool>[0]['invoke']
      >,
  });
}
const event = (scope: object, type: ExecutionEvent['type']) =>
  executionTrace(scope)!.events.find((item) => item.type === type)!;

test('real SDK: wrapped JSON string, mirrored content and 25 rows produce green upstream plus independent admission/verification', async () => {
  const scope = setup();
  await tool(scope, 25);
  expect(event(scope, 'TOOL')).toMatchObject({
    status: 'SUCCESS_WITH_DATA',
    executed: true,
    serverName: '测试观测 MCP',
  });
  expect(event(scope, 'TOOL').facts).toContainEqual({ key: 'upstreamRecordCount', value: 25 });
  const normal = event(scope, 'NORMALIZATION');
  expect(normal.status).toBe('SUCCESS_WITH_DATA');
  expect(normal.facts).toContainEqual({ key: 'recordCount', value: 25 });
  expect(normal.facts).toContainEqual({ key: 'granularitySource', value: 'TIMESTAMP_OBSERVATION' });
  expect(normal.facts).toContainEqual({ key: 'observedMinimumIntervalMs', value: 3_600_000 });
  expect(normal.facts).not.toContainEqual({ key: 'granularity', value: 'hour' });
  const fact = (name: string) => normal.facts.find((item) => item.key === name)?.value as number;
  expect(fact('normalizedBytes')).toBeLessThan(
    fact('rawBytes') ||
      (event(scope, 'TOOL').facts.find((item) => item.key === 'rawBytes')!.value as number),
  );
  auditVerification(scope);
  expect(event(scope, 'VERIFICATION').status).toBe('UNVERIFIED');
  expect(event(scope, 'VERIFICATION').entities[0].name).toBe('长沙市');
  const trace = executionTrace(scope)!;
  expect(executionTraceSchema.safeParse(trace).success).toBe(true);
  expect(JSON.stringify(trace)).not.toMatch(/DO_NOT_EXPOSE_TOKEN|10\.10\.1\.1|"records":\[/);
  expect(trace.events.map((item) => item.sequence)).toEqual([1, 2, 3, 4, 5]);
  expect(trace.events.find((item) => item.phase === 'DISPATCHED')).toMatchObject({
    executed: true,
  });
});
test('real SDK empty records are yellow, not failure or skipped', async () => {
  const scope = setup();
  await tool(scope, 0);
  expect(event(scope, 'TOOL')).toMatchObject({ status: 'SUCCESS_NO_DATA', executed: true });
});

test('real MCP manager lifecycle refusal is blocked before upstream execution, with display name', async () => {
  const scope = setup();
  const manager = new MCPManager();
  await expect(
    manager.callTool({
      serverName: 'rate-disabled',
      toolName: 'observations',
      toolCallId: 'disabled-call',
      serverConfig: {
        type: 'sse',
        url: 'http://127.0.0.1:1/mcp',
        title: '停用测试 MCP',
        lifecycleStatus: 'DISABLED',
      } as ParsedServerConfig,
      requestBody: scope as RequestBody,
      provider: 'openai',
      flowManager: new FlowStateManager<MCPOAuthTokens | null>(new Keyv(), { ci: true }),
    }),
  ).rejects.toThrow(/disabled/);
  expect(event(scope, 'TOOL')).toMatchObject({
    status: 'BLOCKED',
    executed: false,
    serverName: '停用测试 MCP',
    responsibilityHint: 'LOREHELM_RUNTIME',
  });
  expect(event(scope, 'TOOL').facts).toContainEqual({
    key: 'reason',
    value: 'MCP_SERVER_DISABLED',
  });
});
test('real large payload preserves upstream count and reports complete evidence', async () => {
  const scope = setup();
  await tool(scope, 2425);
  expect(event(scope, 'TOOL').facts).toContainEqual({ key: 'upstreamRecordCount', value: 2425 });
  expect(event(scope, 'NORMALIZATION').status).toBe('SUCCESS_WITH_DATA');
  const retained = event(scope, 'NORMALIZATION').facts.find((fact) => fact.key === 'recordCount');
  expect(retained?.value).toBeGreaterThan(0);
  expect(retained?.value).toBe(2425);
});
test('upstream error and transport failure are distinct from local blocked state; raw stack and credentials never appear', async () => {
  const scope = setup();
  await invokeGuardedTool({
    scope,
    key: 'error',
    toolCallId: 'error',
    args: {},
    invoke: async () => ({
      isError: true,
      content: [{ type: 'text', text: 'password=HIDDEN http://private/internal at stack' }],
    }),
  });
  expect(event(scope, 'TOOL')).toMatchObject({ status: 'FAILED', responsibilityHint: 'UPSTREAM' });
  const next = setup();
  await expect(
    invokeGuardedTool({
      scope: next,
      key: 'transport',
      toolCallId: 'transport',
      args: {},
      invoke: async () => {
        throw new Error('token=HIDDEN http://internal/ stack');
      },
    }),
  ).resolves.toMatchObject({ isError: true });
  expect(event(next, 'TOOL')).toMatchObject({ status: 'FAILED', responsibilityHint: 'UNKNOWN' });
  expect(JSON.stringify([executionTrace(scope), executionTrace(next)])).not.toMatch(
    /HIDDEN|http:\/\/| at stack/,
  );
});
test('no concrete scene retains skill and explicit general scenario, with optional capability/server candidates', () => {
  const scope = setup();
  auditRouting(
    scope,
    {
      status: 'SELECTED',
      skillId: 'skill',
      revisionId: 'rev',
      routeToken: 'secret-route-token',
      pinnedSkill: {
        skillId: 'skill',
        revisionId: 'rev',
        routeToken: 'secret-route-token',
        name: '通用分析技能',
        routingDescriptor: '',
      },
      candidateCount: 1,
      warnings: [],
    },
    10,
  );
  auditRuntime(
    scope,
    {
      skillId: 'skill',
      revisionId: 'rev',
      fragment: 'DO_NOT_EXPOSE_INSTRUCTIONS',
      status: 'BASE',
      matchedCount: 0,
      ownershipScope: 'PLATFORM',
      requiredCapabilities: [],
      taskContext: [],
      revalidate: async () => true,
    },
    {
      status: 'RESOLVED',
      coverage: [],
      effectiveToolKeys: [],
      missingRequirements: [],
      resolvedScopes: [],
    },
    5,
  );
  expect(event(scope, 'SKILL').entities[0]).toMatchObject({
    name: '通用分析技能',
    role: 'PRIMARY',
  });
  expect(event(scope, 'SCENE').shortSummary).toContain('通用场景执行');
  expect(JSON.stringify(executionTrace(scope))).not.toMatch(
    /secret-route-token|DO_NOT_EXPOSE_INSTRUCTIONS/,
  );
});
test('unmatched orchestration records an Assistant tool pool without claiming a selected scene or call', () => {
  const scope = setup();
  auditRouting(scope, { status: 'NONE', candidateCount: 2, warnings: [] }, 2);
  auditRuntime(
    scope,
    {
      mode: 'ASSISTANT_FALLBACK',
      fallbackSources: [{ skillId: 'source-a', revisionId: 'published-a' }],
      fragment: '',
      status: 'BASE',
      matchedCount: 0,
      skillId: 'source-a',
      revisionId: 'published-a',
      ownershipScope: 'TENANT',
      tenantId: 'tenant',
      requiredCapabilities: [],
      taskContext: [],
      revalidate: async () => true,
    },
    {
      executionMode: 'ASSISTANT_MCP_FALLBACK',
      status: 'RESOLVED',
      effectiveToolKeys: [createMCPToolKey('read_rules', 'fixture')],
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
    },
    3,
  );
  const trace = executionTrace(scope)!;
  expect(event(scope, 'SKILL')).toMatchObject({ status: 'SKIPPED', entities: [] });
  expect(trace.events.filter(({ type }) => ['SCENE', 'TOOL'].includes(type))).toEqual([]);
  expect(trace.events.find(({ title }) => title === '候选工具集合')?.facts).toEqual(
    expect.arrayContaining([
      { key: 'toolScope', value: 'ASSISTANT_CAPABILITIES' },
      { key: 'methodInstructionsApplied', value: false },
      { key: 'sourcePlanCount', value: 1 },
    ]),
  );
});

test('discovery only produces blue candidates without manufacturing a tool execution', async () => {
  const scope = setup();
  const definitions = ['alpha', 'beta', 'gamma', 'delta'].map((name) => ({
    name: createMCPToolKey(name, 'rate-fixture'),
    description: 'Observation '.repeat(200),
    parameters: { type: 'object' as const, properties: {} },
  }));
  const loading = prepareBusinessToolLoading({
    auditScope: scope,
    plan: {
      status: 'RESOLVED',
      effectiveToolKeys: definitions.map((item) => item.name),
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
    },
    definitions,
    hasDeferredTools: true,
  });
  await createBusinessToolSearch(loading.state!).func({ query: 'alpha' });
  expect(event(scope, 'SEARCH')).toMatchObject({ status: 'DISCOVERED' });
  expect(event(scope, 'SEARCH').entities[0].name).toBe('alpha');
  expect(executionTrace(scope)!.events.some((item) => item.type === 'TOOL')).toBe(false);
});
test('unresolved target is explicitly named and verified evidence stays independently green', () => {
  const scope = setup('查询2026-09-28逐小时数据');
  expect(taskCoverage(scope).targets[0]).toMatchObject({
    target: '请求范围（具体对象未解析）',
    reason: 'ENTITY_UNRESOLVED',
  });
  auditVerification(scope);
  expect(JSON.stringify(event(scope, 'VERIFICATION'))).not.toContain('"target":""');
  const verified = setup('查询长沙市2026-09-28逐日AQI趋势');
  recordTaskEvidence({
    scope: verified,
    toolCallId: 'proof',
    sourceId: 'source',
    successful: true,
    contractVerified: true,
    texts: [
      JSON.stringify({
        metadata: {
          entity: { name: '长沙市', level: 'city' },
          granularity: 'day',
          timeRange: { start: '2026-09-28', end: '2026-09-28' },
          metrics: ['AQI'],
          recordCount: 1,
          validValueCount: 1,
          coverage: 'FULL',
        },
      }),
    ],
  });
  auditVerification(verified);
  expect(event(verified, 'VERIFICATION').status).toBe('SUCCESS_WITH_DATA');
});
test('stream deltas, scope linking and replay are idempotent, failures persist trace on the same response', async () => {
  const updates: ExecutionTraceUpdate[] = [];
  const scope = {};
  startExecutionTrace(scope, {
    messageId: 'response',
    emit: (update) => {
      updates.push(update);
    },
  });
  const linked = {};
  linkExecutionTrace(scope, linked);
  const id = auditEvent(scope, {
    type: 'TOOL',
    status: 'RUNNING',
    title: 'Call',
    shortSummary: '',
  });
  auditEvent(linked, {
    id,
    type: 'TOOL',
    status: 'SUCCESS_NO_DATA',
    title: 'Call',
    shortSummary: 'empty',
    durationMs: 10,
  });
  const final = finishExecutionTrace(linked, 'COMPLETED')!;
  await flushExecutionTrace(scope);
  let merged;
  for (const update of [...updates, ...updates])
    merged = mergeExecutionTrace(merged, update.data, update.replace);
  expect(merged).toEqual(final);
  expect(mergeExecutionTrace(final, updates[0].data, true)).toEqual(final);
  expect(final.events).toHaveLength(1);
  const failureScope = setup();
  const saved: object[] = [];
  const response = await persistDeliveryFailure({
    scope: failureScope,
    error: new Error('token=SECRET'),
    stage: 'FINALIZATION',
    responseMessageId: 'response',
    userMessage: {
      messageId: 'user',
      conversationId: 'conversation',
      sender: 'user',
      text: 'query',
      isCreatedByUser: true,
    },
    content: [],
    save: async (message) => {
      saved.push(message);
    },
  });
  expect(response.metadata?.executionTrace).toMatchObject({
    status: 'FAILED',
    messageId: 'response',
  });
  expect(saved).toHaveLength(2);
});
test('bounded trace does not affect ordinary output and keeps final event when truncated', () => {
  const scope = setup('你好');
  for (let i = 0; i < 530; i++)
    auditEvent(scope, {
      type: 'MODEL',
      status: 'DISCOVERED',
      title: 'model input',
      shortSummary: '',
    });
  auditEvent(scope, {
    type: 'FINAL',
    status: 'SUCCESS_WITH_DATA',
    title: 'final',
    shortSummary: '',
  });
  const final = finishExecutionTrace(scope, 'COMPLETED')!;
  expect(final.truncated).toBe(true);
  expect(final.events).toHaveLength(512);
  expect(final.events.at(-1)?.type).toBe('FINAL');
  const ordinary = finalizeDelivery({ scope: {}, parts: [{ type: 'text', text: '你好' }] });
  expect(ordinary.completion).toEqual([{ type: 'text', text: '你好' }]);
});

test('public message view strips hidden reasoning and MCP credentials while internal evidence is preserved', () => {
  const scope = setup();
  const model = createModelAudit(scope);
  model.start({ langgraph_node: 'agent' });
  model.end({ langgraph_node: 'agent' }, 1, false);
  auditEvent(scope, {
    type: 'TOOL',
    status: 'SUCCESS_WITH_DATA',
    title: 'observations',
    shortSummary: '成功',
    serverId: 'rate-fixture',
    toolCallId: 'call',
  });
  const message = {
    messageId: 'response',
    isCreatedByUser: false,
    text: ':::thinkingPRIVATE_COT:::公开回答',
    metadata: {
      executionTrace: finishExecutionTrace(scope, 'COMPLETED'),
      thoughtSignatures: 'PRIVATE_SIGNATURE',
    },
    content: [
      { type: 'think' as const, think: 'PRIVATE_COT' },
      { type: 'text' as const, text: '公开回答' },
      {
        type: 'tool_call' as const,
        tool_call: {
          id: 'call',
          type: 'tool_call' as const,
          name: 'observations',
          args: 'PRIVATE_TOKEN',
          output: 'PRIVATE_JSON',
        },
      },
    ],
  };
  const publicMessage = sanitizeMessageForTransmit(message);
  expect(JSON.stringify(publicMessage)).not.toMatch(/PRIVATE_/);
  expect(publicMessage.text).toBe('公开回答');
  expect(message.content[0]).toMatchObject({ think: 'PRIVATE_COT' });
  expect(event(scope, 'MODEL')).toMatchObject({
    status: 'SUCCESS_WITH_DATA',
    durationMs: expect.any(Number),
  });
  expect(sanitizeMessageForTransmit({ text: '普通回答', isCreatedByUser: false }).text).toBe(
    '普通回答',
  );
});

test('offline visual acceptance fixture is generated by the backend audit and real MCP SDK result path', async () => {
  const scope = setup();
  const primary = {
    skillId: 'fixture-high',
    revisionId: 'fixture-revision-2',
    routeToken: 'not-exported',
    name: '高值热点分析（验收）',
    routingDescriptor: '',
  };
  const support = { ...primary, skillId: 'fixture-data', name: '数据获取（验收）' };
  auditRouting(
    scope,
    {
      status: 'SELECTED',
      skillId: primary.skillId,
      revisionId: primary.revisionId,
      routeToken: primary.routeToken,
      pinnedSkill: primary,
      selectedSkills: [primary, support],
      candidateCount: 3,
      warnings: [],
    },
    42,
  );
  auditEvent(scope, {
    type: 'SCENE',
    title: '场景 / Resource 命中',
    status: 'DISCOVERED',
    shortSummary: '匹配业务地区条件',
    entities: [
      { kind: 'SCENE', id: 'fixture-hunan', name: '湖南（验收）', parentId: primary.skillId },
      {
        kind: 'CAPABILITY',
        id: 'fixture-hourly',
        name: '逐小时观测数据能力',
        parentId: 'fixture-hunan',
      },
    ],
  });
  auditEvent(scope, {
    type: 'CANDIDATES',
    title: '业务能力候选',
    status: 'DISCOVERED',
    shortSummary: '候选范围已确认；调用仍需通过实际执行检查',
    entities: [{ kind: 'CAPABILITY', id: 'fixture-hourly', name: '逐小时观测数据能力' }],
    facts: [{ key: 'effectiveToolCount', value: 2 }],
  });
  auditEvent(scope, {
    type: 'SERVER',
    title: 'MCP Server 候选',
    status: 'DISCOVERED',
    shortSummary: '测试观测源由业务能力引入',
    entities: [
      { kind: 'SERVER', id: 'rate-fixture', name: '测试观测 MCP', parentId: 'fixture-hourly' },
    ],
  });
  auditEvent(scope, {
    type: 'SEARCH',
    title: 'Tool Search / Discovery',
    status: 'DISCOVERED',
    shortSummary: '找到候选工具，调用由后续真实事件确认',
    entities: [
      { kind: 'TOOL', id: key, name: 'observations' },
      { kind: 'TOOL', id: createMCPToolKey('directory', 'rate-fixture'), name: 'directory' },
    ],
    facts: [{ key: 'query', value: '逐小时观测' }],
  });
  const data = await tool(scope, 25);
  await tool(scope, 0);
  await invokeGuardedTool({
    scope,
    toolCallId: 'failure-fixture',
    key: JSON.stringify(['rate-fixture', 'error-fixture']),
    source: '测试观测 MCP',
    args: {},
    invoke: async () => ({
      isError: true,
      content: [{ type: 'text', text: 'TEST_UPSTREAM_FAILURE' }],
    }),
  });
  const context: Parameters<typeof installInvocationGuard>[0] = {
    getToolsForBinding: () => [],
    instructions: '按真实查询证据回答',
    clientOptions: { maxTokens: 4096 },
  };
  installInvocationGuard(context, 131072, scope);
  context.getToolsForBinding();
  const input = context.pruneMessages!({
    messages: [
      new HumanMessage('查询长沙市逐小时观测'),
      new AIMessage({
        content: '',
        tool_calls: [{ id: 'call-25', name: 'observations', args: {} }],
      }),
      new ToolMessage({ tool_call_id: 'call-25', content: JSON.stringify(data) }),
    ],
  });
  expect(input.context.some((message) => message.getType() === 'tool')).toBe(true);
  const model = createModelAudit(scope);
  model.start(
    { langgraph_node: 'offline-model-input' },
    {
      messages: input.context.filter(
        (message): message is ToolMessage => message.getType() === 'tool',
      ),
    },
  );
  model.end({ langgraph_node: 'offline-model-input' }, 0, false);
  expect(
    executionTrace(scope)?.events.find((event) => event.title === 'LLM 证据输入')?.entities,
  ).toContainEqual({ kind: 'EVIDENCE', id: 'call-25', name: 'call-25' });
  finalizeDelivery({
    scope,
    parts: [
      {
        type: 'text',
        text: '### 离线验收结果\n测试查询返回25条记录；另一个查询返回空记录集。对象身份仍需核验。',
      },
    ],
  });
  auditEvent(scope, {
    type: 'FINAL',
    title: '最终交付（离线验收）',
    status: 'PARTIAL',
    shortSummary: '已保留获得的数据，并明确说明未核验目标',
    facts: [{ key: 'warningCount', value: 1 }],
  });
  const trace = finishExecutionTrace(scope, 'UNVERIFIED');
  expect(
    trace?.events.filter((event) => event.type === 'TOOL').map((event) => event.status),
  ).toEqual(['SUCCESS_WITH_DATA', 'SUCCESS_NO_DATA', 'FAILED']);
  if (process.env.LOREHELM_AUDIT_FIXTURE_PATH)
    writeFileSync(
      process.env.LOREHELM_AUDIT_FIXTURE_PATH,
      JSON.stringify({ kind: 'OFFLINE_ACCEPTANCE_FIXTURE', trace }, null, 2),
    );
});

test('audit preserves multi-capability server links and prefers formal data source names', () => {
  const scope = {};
  startExecutionTrace(scope);
  const access = {
    toolName: 'observations',
    serverName: 'rate-fixture',
    serverDisplayName: '正式观测数据源',
    mappingMatched: true,
    assistantAllowed: true,
    serverAuthorized: true,
    toolAuthorized: true,
    userEnabled: true,
    lifecycleAllowed: true,
    effective: true,
  };
  auditRuntime(
    scope,
    undefined,
    {
      status: 'RESOLVED',
      effectiveToolKeys: [key],
      missingRequirements: [],
      resolvedScopes: [],
      coverage: ['one', 'two'].map((key) => ({
        requirement: { key },
        toolKeys: [],
        missingQualifiers: [],
      })),
      diagnostics: {
        scopeCandidateCount: 0,
        resolvedScopeCount: 0,
        missingRequirementReasons: [],
        mappingRejectedCounts: Object.fromEntries(
          CAPABILITY_REJECTION_CODES.map((code) => [code, 0]),
        ) as Record<CapabilityRejectionCode, number>,
        toolAccessDecisions: [
          { ...access, capabilityKey: 'one' },
          { ...access, capabilityKey: 'two' },
        ],
      },
    },
    1,
  );
  const server = executionTrace(scope)?.events.find((event) => event.type === 'SERVER');
  expect(server?.entities.map((entity) => entity.parentId)).toEqual(['one', 'two']);
  auditTool(scope, {
    toolCallId: 'formal-source',
    name: key,
    serverName: 'rate-fixture',
    status: 'SUCCESS_WITH_DATA',
    executed: true,
    summary: '25条记录',
  });
  expect(executionTrace(scope)?.events.at(-1)?.serverName).toBe('正式观测数据源');
});

test('identity handover emits a full ordered trace before subsequent tool deltas and completion', async () => {
  const scope = {};
  const updates: ExecutionTraceUpdate[] = [];
  startExecutionTrace(scope, {
    messageId: 'provisional',
    emit: (event) => {
      updates.push(event);
    },
  });
  auditEvent(scope, {
    id: 'route',
    type: 'SCENE',
    title: '场景',
    status: 'DISCOVERED',
    shortSummary: '',
  });
  setAuditIdentity(scope, {
    messageId: 'saved',
    conversationId: 'conversation',
    parentMessageId: 'user',
  });
  auditEvent(scope, {
    id: 'tool',
    type: 'TOOL',
    title: '工具',
    status: 'SUCCESS_WITH_DATA',
    shortSummary: '',
    executed: true,
  });
  finishExecutionTrace(scope, 'COMPLETED');
  await flushExecutionTrace(scope);
  const handover = updates.find((update) => update.replace && update.data.status === 'RUNNING');
  expect(handover?.data.messageId).toBe('saved');
  expect(handover?.data.events.map((event) => event.id)).toEqual(['route']);
  let combined;
  for (const update of updates)
    combined = mergeExecutionTrace(
      combined,
      executionTraceSchema.parse(update.data),
      update.replace,
    );
  expect(combined?.events.map((event) => event.id)).toEqual(['route', 'tool']);
  expect(combined?.status).toBe('COMPLETED');
  expect(combined?.messageId).toBe('saved');
  expect(updates.map((update) => update.data.revision)).toEqual([1, 2, 3, 4]);
});

test('candidate contract rejection records only preflight facts, never a tool invocation or remote dispatch', () => {
  const scope = setup();
  const key = createMCPToolKey('report', 'fixture');
  auditRuntime(
    scope,
    undefined,
    {
      status: 'RESOLVED',
      effectiveToolKeys: [],
      missingRequirements: [],
      resolvedScopes: [],
      coverage: [],
      diagnostics: {
        scopeCandidateCount: 0,
        resolvedScopeCount: 0,
        missingRequirementReasons: [],
        mappingRejectedCounts: Object.fromEntries(
          CAPABILITY_REJECTION_CODES.map((code) => [code, 0]),
        ) as Record<CapabilityRejectionCode, number>,
        toolRejections: { [key]: { reason: 'FINGERPRINT_MISMATCH' } },
      },
    },
    1,
  );
  const events = executionTrace(scope)!.events;
  const rejected = events.find((event) => event.toolName === 'report')!;
  expect(rejected).toMatchObject({ type: 'CANDIDATES', status: 'BLOCKED', executed: false });
  expect(rejected.toolCallId).toBeUndefined();
  expect(rejected.facts).toEqual(
    expect.arrayContaining([
      { key: 'reason', value: 'FINGERPRINT_MISMATCH' },
      { key: 'stage', value: 'CANDIDATE_CHECK' },
      { key: 'remoteDispatched', value: false },
    ]),
  );
  expect(events.filter((event) => event.type === 'TOOL')).toEqual([]);
});
