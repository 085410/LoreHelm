jest.mock('@langchain/mistralai', () => ({}));
import { StandardGraph, Providers, Run, FakeChatModel } from '@librechat/agents';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { z } from 'zod';
import {
  AIMessage,
  HumanMessage,
  ToolMessage,
  isAIMessage,
} from '@librechat/agents/langchain/messages';
import {
  OpeningOutputBuffer,
  responseContinuity,
  responseContinuityDiagnostics,
} from '../../src/agents/narration';
import { installInvocationGuard } from '../../src/agents/invocation';

describe('response continuity', () => {
  test('buffered statistics tool preambles do not count as visible, while ordinary preambles do', () => {
    const messages = [
      new HumanMessage('和去年同期同比如何？'),
      new AIMessage({ content: '我来查询 🔎', tool_calls: [{ id: 'q', name: 'query', args: {} }] }),
      new ToolMessage({ content: '已取得数据', tool_call_id: 'q' }),
    ];
    expect(responseContinuity(messages).assistantTextCount).toBe(1);
    const buffered = responseContinuity(messages, false);
    expect(buffered.assistantTextCount).toBe(0);
    expect(buffered.toolResultCount).toBe(1);
    expect(buffered.instruction).toContain('begin with a natural response');
  });
  test('dated task restatements are not repeated, while new progress facts and analysis survive', () => {
    let openingShown = false;
    const admit = jest.fn(() => {
      if (openingShown) return false;
      openingShown = true;
      return true;
    });
    const parts = [
      '好的，我来帮你查一下 7 月武汉所有站点的达标率情况 🔍 先让我找到站点目录工具，确定武汉及其站点的编码。\n\n',
      '好的，这就帮你查询 7 月武汉市所有站点的达标率情况 🚀 先获取武汉市的站点编码目录～\n\n',
      '收到！这就帮您查 7 月武汉市所有站点的达标率情况 🔍 已获取武汉市站点目录，马上调用达标率分析接口查询～\n\n',
      '当然可以，这就为你把武汉 7 月的站点达标率拉出来细细看一遍 🔍 数据已经拿到了，我们直接开始分析！\n\n### 数据范围\n\n2026 年 7 月，实际返回 30 个站点。',
    ];
    const outputs = parts.map((text) => {
      const buffer = new OpeningOutputBuffer(admit);
      let visible = '';
      for (let index = 0; index < text.length; index += 3)
        visible += buffer.push(text.slice(index, index + 3));
      return visible + buffer.push('', true);
    });
    expect(outputs[0]).toBe(parts[0]);
    expect(outputs[1]).toBe('');
    expect(outputs[2]).toMatch(/^已获取武汉市站点目录/);
    expect(outputs[3]).toMatch(/^数据已经拿到了/);
    expect(outputs[3]).toContain('2026 年 7 月，实际返回 30 个站点。');
    expect(admit).toHaveBeenCalledTimes(4);
  });
  test('opening gate streams ordinary results immediately and retains scope before an interrupted response', () => {
    expect(new OpeningOutputBuffer(() => false).push('PM2.5 = 54')).toBe('PM2.5 = 54');
    const buffer = new OpeningOutputBuffer(() => false);
    expect(buffer.push('我先')).toBe('');
    expect(buffer.push('说明结果：')).toBe('我先说明结果：');
  });
  test.each([
    '好的，先按默认口径查询最近24小时未处理报警。',
    '我来说明结果：已经查到4条记录。',
    '我先说明，当前城市编码缺失，不能继续查询。',
    '我来帮你确认时间范围，是否只看今天？',
    '### 高值事件\n\n|日期|值|\n|---|---|\n|今天|54|',
    '```json\n{"value":54}\n```',
    '很长的有效分析'.repeat(100),
  ])('opening gate preserves meaningful scope, facts and structures: %s', (text) => {
    const admit = jest.fn(() => false);
    const buffer = new OpeningOutputBuffer(admit);
    let visible = '';
    for (let offset = 0; offset < text.length; offset += 3)
      visible += buffer.push(text.slice(offset, offset + 3));
    visible += buffer.push('', true);
    expect(visible).toBe(text);
    expect(admit).not.toHaveBeenCalled();
  });

  test('real SDK processStream reset and tool loop retain the policy in both model requests', async () => {
    const search = new DynamicStructuredTool({
      name: 'tool_search',
      description: 'Find an authorized business tool.',
      schema: z.object({ query: z.string() }),
      func: async () => 'One authorized tool was found.',
    });
    const run = await Run.create({
      runId: 'continuity-lifecycle',
      graphConfig: {
        type: 'standard',
        agents: [
          {
            agentId: 'fixture',
            provider: Providers.OPENAI,
            tools: [search],
            instructions: 'Business rules.',
            clientOptions: { model: 'fixture', disableStreaming: false },
          },
        ],
      },
      returnContent: true,
      skipCleanup: true,
    });
    const graph = run.Graph!;
    const context = graph.agentContexts.get('fixture')!;
    installInvocationGuard(context, 1048576);
    const model = new FakeChatModel({
      responses: ['我先查对应接口。', '查询结果如下。'],
      toolCalls: [{ id: 'search1', name: 'tool_search', args: { query: '报警' } }],
    });
    const requests = jest.spyOn(model, '_streamResponseChunks');
    graph.overrideModel = model;
    await run.processStream(
      { messages: [new HumanMessage('湖南省最近的报警记录？')] },
      { configurable: { thread_id: 'continuity-lifecycle' }, version: 'v2', recursionLimit: 4 },
    );
    expect(requests).toHaveBeenCalledTimes(2);
    const first = requests.mock.calls[0][0];
    const second = requests.mock.calls[1][0];
    const bindingPolicy = first
      .filter((message) => message.getType() === 'system')
      .map((message) => String(message.content))
      .join('\n');
    expect(bindingPolicy).toContain('Callable names: ["tool_search"]');
    expect(bindingPolicy).toContain('cannot select LoreHelm orchestration plans');
    expect(responseContinuityDiagnostics([first])).toMatchObject({
      protocolPresent: true,
      continuationRequired: false,
    });
    expect(responseContinuityDiagnostics([second])).toMatchObject({
      protocolPresent: true,
      continuationRequired: true,
    });
    expect(second.filter((message) => message.getType() === 'tool')).toHaveLength(1);
    const callMessage = second.find(isAIMessage);
    expect(callMessage?.tool_calls).toEqual([
      expect.objectContaining({ id: 'search1', name: 'tool_search', args: { query: '报警' } }),
    ]);
    expect(second.some((message) => message.content === '我先查对应接口。')).toBe(true);
  });

  test('a new user turn may acknowledge once; earlier answers do not count', () => {
    const result = responseContinuity([
      new HumanMessage('旧问题'),
      new AIMessage('旧回答'),
      new HumanMessage('湖南省最近的报警记录？'),
    ]);
    expect(result.assistantTextCount).toBe(0);
    expect(result.instruction).toContain('at most one brief acknowledgement');
  });

  test('tool discovery and execution continue the same response without another opening', async () => {
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'fixture',
          provider: Providers.OPENAI,
          tools: [],
          instructions: 'Business query rules remain active.',
        },
      ],
    });
    const context = graph.agentContexts.get('fixture')!;
    installInvocationGuard(context, 1048576, {}, undefined, [
      {
        sourceId: 'source',
        displayName: '湖南',
        status: 'AVAILABLE',
        executableToolCount: 2,
      },
    ]);
    const guard = context.pruneMessages;
    graph.resetValues();
    expect(context.pruneMessages).toBeUndefined();
    const messages = [
      new HumanMessage('湖南省最近的报警记录？'),
      new AIMessage({
        content: '我来帮你查一下湖南的报警记录，先找对应接口。',
        tool_calls: [{ id: 'search', name: 'tool_search', args: { query: '报警' } }],
      }),
      new ToolMessage({ content: '{"found":2}', tool_call_id: 'search' }),
    ];
    const snapshot = messages.map((message) => message.toDict());
    context.getToolsForBinding();
    expect(context.pruneMessages).toBe(guard);
    const pruned = context.pruneMessages!({ messages });
    const wire = await context.systemRunnable!.invoke(pruned.context);
    expect(wire[0].content).toContain('LOREHELM_RESPONSE_CONTINUITY_V1');
    expect(wire[0].content).toContain('Visible assistant text already exists');
    expect(wire[0].content).toContain('do not restart');
    expect(wire[0].content).toContain('Preserve necessary clarification');
    expect(wire[0].content).toContain('Business query rules remain active.');
    expect(wire[0].content).toContain('LOREHELM_SOURCE_AVAILABILITY_V1');
    expect(wire[0].content).toContain('LOREHELM_ACQUISITION_BOUNDARY_V1');
    expect(wire[0].content).toContain('no fixed day/record quota');
    expect(wire[0].content).toContain('declared default');
    expect(wire[0].content).toContain('exact field required');
    expect(wire[0].content).toContain('formal-event status is UNCONFIRMED');
    expect(responseContinuityDiagnostics([wire])).toEqual({
      stage: 'MAIN_REQUEST',
      protocolPresent: true,
      continuationRequired: true,
      systemMessageCount: 1,
    });
    expect(wire.filter((message) => message.getType() === 'system')).toHaveLength(1);
    expect(wire.filter((message) => message.getType() === 'ai')).toHaveLength(1);
    expect(wire.filter((message) => message.getType() === 'tool')).toHaveLength(1);
    expect(messages.map((message) => message.toDict())).toEqual(snapshot);
    expect(responseContinuity(messages)).toMatchObject({
      assistantTextCount: 1,
      toolResultCount: 1,
    });

    const next = [
      ...messages,
      new AIMessage({
        content: '',
        tool_calls: [{ id: 'query', name: 'alarm_query', args: {} }],
      }),
      new ToolMessage({ content: '{"records":[]}', tool_call_id: 'query' }),
    ];
    context.setSummary('existing task metadata', 4);
    expect(context.pruneMessages).toBeUndefined();
    context.getToolsForBinding();
    expect(context.pruneMessages).toBe(guard);
    const nextWire = await context.systemRunnable!.invoke(
      context.pruneMessages!({ messages: next }).context,
    );
    expect(nextWire[0].content).toContain('lead directly with the result');
    expect(nextWire.filter((message) => message.getType() === 'tool')).toHaveLength(2);
    expect(responseContinuityDiagnostics([nextWire]).continuationRequired).toBe(true);
  });

  test('tool-only or reasoning-only output does not claim a visible opening', () => {
    const result = responseContinuity([
      new HumanMessage('查询'),
      new AIMessage({
        content: [{ type: 'reasoning', reasoning: 'internal' }],
        tool_calls: [{ id: 'search', name: 'tool_search', args: {} }],
      }),
      new ToolMessage({ content: '{}', tool_call_id: 'search' }),
    ]);
    expect(result).toMatchObject({ assistantTextCount: 0, toolResultCount: 1 });
  });

  test('text blocks count as visible; structured task context does not start a new turn', () => {
    const result = responseContinuity([
      new HumanMessage('查询'),
      new AIMessage({ content: [{ type: 'text', text: '先查询实际数据。' }] }),
      new HumanMessage({
        content: 'Structured task metadata',
        additional_kwargs: { contextRole: 'task' },
      }),
    ]);
    expect(result.assistantTextCount).toBe(1);
    expect(result.instruction).toContain('NEW information');
    expect(result.instruction).toContain('scope/granularity disclosures');
  });

  test('continuity policy is counted in the invocation budget', () => {
    const context: Parameters<typeof installInvocationGuard>[0] = {
      getToolsForBinding: () => [],
    };
    installInvocationGuard(context, 1048576);
    const messages = [new HumanMessage('查询')];
    const result = context.pruneMessages!({ messages });
    expect(result.prePruneContextTokens).toBeGreaterThan(
      Buffer.byteLength(responseContinuity(messages).instruction),
    );
    expect(result.context).toHaveLength(2);
  });
});
