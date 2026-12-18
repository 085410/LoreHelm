jest.mock('@langchain/mistralai', () => ({}));
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AIMessage } from '@librechat/agents/langchain/messages';
import { ContentTypes, isEphemeralAgentId } from '@lorehelm/data-provider';
import type { PlannedKnowledge } from '../../src/knowledgeBases/execution';
import type { MainCompletionDiagnostics } from '../../src/agents/completion';
import { recordOrchestrationKnowledgeState } from '../../src/agents/orchestration';
import { composeKnowledgeContext } from '../../src/knowledgeBases/composition';
import { recordMainCompletion, localToolCompletion } from '../../src/agents/completion';
import { filterMalformedContentParts } from '../../src/utils/content';
import { finalizeDelivery } from '../../src/agents/finalization';
import * as audit from '../../src/agents/audit';
import { seriesRequest } from '../../src/agents/timeseries';
import { resultTables } from '../../src/agents/dataset';
import { deliveryError, setDeliveryIdentity } from '../../src/agents/recovery';

const retrieve = { mode: 'RETRIEVE' as const, query: '业务规则原文' };
const knowledge = (reasonCode: PlannedKnowledge['reasonCode']): PlannedKnowledge => ({
  reasonCode,
  sources: [],
  metadata: [],
  performed: reasonCode === 'RETRIEVAL_FAILED' || reasonCode === 'NO_EVIDENCE',
  latencyMs: 15,
});
const record = (scope: object, reasonCode: PlannedKnowledge['reasonCode']) =>
  recordOrchestrationKnowledgeState({
    scope,
    knowledgePlan: retrieve,
    knowledge: knowledge(reasonCode),
    admittedSourceCount: 0,
  });

const source = fs.readFileSync(
  path.resolve(__dirname, '../../../../api/server/controllers/agents/client.js'),
  'utf8',
);
const parsed = ts.createSourceFile(
  'client.js',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
const methods: string[] = [];
const read = (node: ts.Node) => {
  if (
    ts.isMethodDeclaration(node) &&
    ['sendCompletion', 'completeLocalReply'].includes(node.name.getText(parsed))
  )
    methods.push(node.getText(parsed));
  ts.forEachChild(node, read);
};
read(parsed);

function agentClient(scope: object, answer: () => Promise<string>) {
  const runtime = vm.runInNewContext(`({${methods.join(',\n')}})`, {
    ...audit,
    ContentTypes,
    isEphemeralAgentId,
    localToolCompletion,
    filterMalformedContentParts,
    finalizeDelivery,
    seriesRequest,
    resultTables,
    deliveryError,
    setDeliveryIdentity,
    closeSkillExecutionScope: jest.fn(async () => {}),
    logger: { info: jest.fn() },
    ASSISTANT_REVIEW_REASON: 'ASSISTANT_REVIEW_REQUIRED',
    EMPTY_FINAL_NOTICE: 'No final response',
  });
  const client = {
    ...runtime,
    options: { agent: { id: 'fixture' }, req: { body: scope } },
    _resultBudgetScope: scope,
    _lastMainCompletion: undefined as MainCompletionDiagnostics | undefined,
    contentParts: [] as Array<{ type: 'text'; text: string }>,
    conversationId: 'local-chat',
    responseMessageId: 'local-answer',
    parentMessageId: 'local-user',
    buildResponseMetadata: () => ({}),
    chatCompletion: jest.fn(async (input: { onProgress?: (text: string) => void }) => {
      const text = await answer();
      client.contentParts.push({ type: 'text', text });
      client._lastMainCompletion = recordMainCompletion({
        message: new AIMessage({ content: text, response_metadata: { finish_reason: 'stop' } }),
      });
      input.onProgress?.(text);
    }),
  };
  return client;
}

test.each([
  ['RETRIEVAL_FAILED', 'FAILED'],
  ['NO_EVIDENCE', 'SUCCESS_NO_DATA'],
  ['TOKEN_BUDGET', 'PARTIAL'],
] as const)(
  'knowledge channel %s does not terminate main generation or invent tool events',
  async (reasonCode, status) => {
    const scope = {};
    audit.startExecutionTrace(scope);
    record(scope, reasonCode);
    record(scope, reasonCode);
    const trace = audit.executionTrace(scope)!;
    expect(trace.status).toBe('RUNNING');
    expect(trace.events).toHaveLength(1);
    expect(trace.events[0]).toMatchObject({ type: 'CANDIDATES', title: '知识库检索', status });
    expect(trace.events[0].facts).toEqual(
      expect.arrayContaining([
        { key: 'reason', value: reasonCode },
        { key: 'admittedSourceCount', value: 0 },
        { key: 'mainGenerationAllowed', value: true },
      ]),
    );
    const text = '我可以先解释高值热点的一般含义；当前平台采用的具体阈值还需要规则原文核实。';
    const client = agentClient(scope, async () => text);
    const streamed: string[] = [];
    const output = await client.sendCompletion([], {
      onProgress: (chunk: string) => streamed.push(chunk),
    });
    expect(client.chatCompletion).toHaveBeenCalledTimes(1);
    expect(streamed).toEqual([text]);
    const saved = JSON.parse(JSON.stringify(output));
    expect(saved.completion).toEqual([{ type: 'text', text }]);
    expect(saved.metadata.resultDelivery.status).toBe('COMPLETE');
    expect(saved.metadata.businessSkillExecution).toBeUndefined();
    expect(saved.metadata.mainCompletion).toMatchObject({
      finishReason: 'stop',
      toolCallCount: 0,
      rawToolCallCount: 0,
    });
    expect(saved.metadata.executionTrace.status).toBe('COMPLETED');
    expect(
      saved.metadata.executionTrace.events.filter(
        (event: { type: string }) => event.type === 'TOOL',
      ),
    ).toHaveLength(0);
    expect(saved.metadata.executionTrace.events.at(-1)).toMatchObject({
      type: 'FINAL',
      status: 'SUCCESS_WITH_DATA',
    });
  },
);

test('missing documentary evidence remains a separate explicit constraint on generated conclusions', () => {
  const composed = composeKnowledgeContext({
    plan: retrieve,
    knowledge: knowledge('RETRIEVAL_FAILED'),
    availableTokens: 1000,
    countTokens: (text) => text.length,
  });
  expect(composed.sources).toEqual([]);
  expect(composed.budgetResult).toBe('NO_EVIDENCE');
  expect(composed.context).toMatch(/do not invent values\/citations/i);
  expect(composed.context).toContain('substitute model memory');
  expect(composed.context).toContain('other independently authorized tools, plugins');
  expect(composed.context).not.toContain('没有启用业务编排方案');
});

test('assistant capability fallback metadata does not claim that a source plan was selected or injected', async () => {
  const scope = {};
  audit.startExecutionTrace(scope);
  record(scope, 'RETRIEVAL_FAILED');
  const client = agentClient(scope, async () => '当前可以使用助手配置中的获权数据能力。');
  Object.assign(client.options.agent, {
    businessSkillCapabilityPlan: { executionMode: 'ASSISTANT_MCP_FALLBACK' },
    businessSkillRuntime: {
      mode: 'ASSISTANT_FALLBACK',
      skillId: 'source-only-not-selected',
      revisionId: 'published-source',
      fallbackSources: [
        { skillId: 'source-one', revisionId: 'published-one' },
        { skillId: 'source-two', revisionId: 'published-two' },
      ],
    },
  });
  const output = JSON.parse(JSON.stringify(await client.sendCompletion([])));
  expect(output.metadata.businessSkillExecution).toEqual({
    status: 'ASSISTANT_MCP_FALLBACK',
    sourcePlanCount: 2,
    toolScope: 'ASSISTANT_CAPABILITIES',
    methodInstructionsApplied: false,
  });
  expect(output.metadata.resultDelivery.status).toBe('COMPLETE');
  expect(JSON.stringify(output.metadata)).not.toContain('source-only-not-selected');
});

test('knowledge success, metadata and ordinary chat retain independent audit outcomes', () => {
  const scope = {};
  const other = {};
  audit.startExecutionTrace(scope);
  audit.startExecutionTrace(other);
  recordOrchestrationKnowledgeState({
    scope,
    knowledgePlan: retrieve,
    knowledge: knowledge('RETRIEVED'),
    admittedSourceCount: 2,
  });
  expect(audit.executionTrace(scope)!.events[0]).toMatchObject({ status: 'SUCCESS_WITH_DATA' });
  expect(audit.executionTrace(other)!.events).toEqual([]);
  recordOrchestrationKnowledgeState({
    scope: other,
    knowledgePlan: { mode: 'NONE' },
    knowledge: knowledge('NONE'),
    admittedSourceCount: 0,
  });
  expect(audit.executionTrace(other)!.events).toEqual([]);
  recordOrchestrationKnowledgeState({
    scope: other,
    knowledgePlan: { mode: 'METADATA_ONLY' },
    knowledge: knowledge('METADATA'),
    admittedSourceCount: 0,
  });
  expect(audit.executionTrace(other)!.events[0]).toMatchObject({ status: 'SUCCESS_WITH_DATA' });
  expect(audit.executionTrace(other)!.events[0].facts).toContainEqual({
    key: 'performed',
    value: false,
  });
});

test('partial knowledge sources and keyword fallback remain visible without blocking the answer', async () => {
  const scope = {};
  audit.startExecutionTrace(scope);
  recordOrchestrationKnowledgeState({
    scope,
    knowledgePlan: retrieve,
    knowledge: {
      ...knowledge('RETRIEVED'),
      failedKnowledgeBaseCount: 1,
      degradedKnowledgeBaseCount: 1,
    },
    admittedSourceCount: 2,
  });
  const client = agentClient(scope, async () => '以下说明依据本轮检索并核实的原文。');
  const output = JSON.parse(JSON.stringify(await client.sendCompletion([])));
  const event = output.metadata.executionTrace.events.find(
    (item: { id: string }) => item.id === 'orchestration:knowledge',
  );
  expect(event).toMatchObject({ status: 'PARTIAL' });
  expect(event.facts).toEqual(
    expect.arrayContaining([
      { key: 'failedKnowledgeBaseCount', value: 1 },
      { key: 'degradedKnowledgeBaseCount', value: 1 },
      { key: 'admittedSourceCount', value: 2 },
    ]),
  );
  expect(output.metadata.resultDelivery.status).toBe('COMPLETE');
  expect(client.chatCompletion).toHaveBeenCalledTimes(1);
});

test('main generation can use a native MCP result after RAG fails, with a distinct real dispatch record', async () => {
  const scope = {};
  audit.startExecutionTrace(scope);
  record(scope, 'RETRIEVAL_FAILED');
  let calls = 0;
  const server = new McpServer({ name: 'orchestration-fixture', version: '1' });
  server.tool('read_fixture', { id: z.string() }, async ({ id }) => {
    calls++;
    return { content: [{ type: 'text', text: JSON.stringify({ id, state: 'confirmed' }) }] };
  });
  const mcp = new Client({ name: 'fixture-client', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await mcp.connect(clientTransport);
    const client = agentClient(scope, async () => {
      const result = await mcp.callTool({ name: 'read_fixture', arguments: { id: 'allowed' } });
      expect(result.isError).not.toBe(true);
      audit.auditEvent(scope, {
        type: 'TOOL',
        title: 'read_fixture',
        status: 'SUCCESS_WITH_DATA',
        shortSummary: '本地模拟 MCP 已返回结果',
        executed: true,
        facts: [{ key: 'remoteDispatched', value: true }],
      });
      return '已读取本轮获权的业务数据；规则原文暂未取得，不将业务明细视为完整判定规则。';
    });
    const output = JSON.parse(JSON.stringify(await client.sendCompletion([])));
    expect(calls).toBe(1);
    expect(client.chatCompletion).toHaveBeenCalledTimes(1);
    expect(output.metadata.resultDelivery.status).toBe('COMPLETE');
    const events = output.metadata.executionTrace.events;
    expect(
      events.find((event: { id: string }) => event.id === 'orchestration:knowledge').status,
    ).toBe('FAILED');
    expect(events.filter((event: { type: string }) => event.type === 'TOOL')).toHaveLength(1);
    expect(events.find((event: { type: string }) => event.type === 'TOOL').executed).toBe(true);
  } finally {
    await mcp.close();
    await server.close();
  }
});
