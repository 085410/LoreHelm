jest.mock('@langchain/mistralai', () => ({}));
import { StandardGraph, Providers } from '@librechat/agents';
import { AIMessage, HumanMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import { installInvocationGuard } from '../../src/agents/invocation';
import { mainOutputPlan, resultDelivery } from '../../src/agents/delivery';
import { recordMainCompletion } from '../../src/agents/completion';
import { finalizeOutput } from '../../src/agents/output';
import { deliveryError } from '../../src/agents/recovery';

const request = {
  query: '分析主对象，同期气象对照和两个同层级对象，只查询指定对象',
  analysisCount: 2,
  sourceCount: 2,
  toolResultCount: 6,
  tableCount: 5,
  contextLimit: 1048576,
  providerMax: 393216,
};

test.each([92, 120])(
  'the historical %i-record report no longer receives a task-tier cap',
  (count) => {
    expect(mainOutputPlan({ ...request, recordCount: count })).toMatchObject({
      tier: 'REPORT',
      desired: 99999,
      maxTokens: 393216,
      limitedBy: ['PROVIDER'],
    });
  },
);

test.each([12066, 11835])(
  'real SDK request allows %i reasoning tokens plus the complete answer without modifying tool evidence',
  async (reasoningTokens) => {
    const scope = {};
    const answer =
      '### 分析结果\n\n| 时刻 | 观测值 |\n| --- | --- |\n| 01:00 | 10 |\n\n### 总结\n\n测试回答已完成。';
    const toolResult = JSON.stringify({ values: '原始数据'.repeat(250) });
    const transport = jest.fn(async (_url: string, options: { body?: string }) => {
      const wire = JSON.parse(options.body ?? '{}') as {
        max_tokens: number;
        messages: { role: string; content: string }[];
      };
      expect(wire.max_tokens).toBe(393216);
      expect(wire.messages.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(
        Array.from({ length: 6 }, () => toolResult),
      );
      const complete = wire.max_tokens >= reasoningTokens + 6000;
      return new Response(
        JSON.stringify({
          id: 'fixture-report',
          object: 'chat.completion',
          created: 1,
          model: 'fixture-thinking-model',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: complete ? answer : answer.slice(0, 50),
              },
              finish_reason: complete ? 'stop' : 'length',
            },
          ],
          usage: {
            prompt_tokens: 3000,
            completion_tokens: reasoningTokens + 6000,
            total_tokens: 3000 + reasoningTokens + 6000,
            completion_tokens_details: { reasoning_tokens: reasoningTokens },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'report',
          provider: Providers.DEEPSEEK,
          tools: [],
          instructions: 'fixture',
          clientOptions: {
            model: 'fixture-thinking-model',
            apiKey: 'fixture-only',
            streaming: false,
            maxTokens: 16384,
            configuration: { fetch: transport },
          },
        },
      ],
    });
    const context = graph.agentContexts.get('report')!;
    installInvocationGuard(context, request.contextLimit, scope, request);
    const messages = [
      new HumanMessage(request.query),
      new AIMessage({
        content: '',
        tool_calls: Array.from({ length: 6 }, (_, i) => ({
          id: `call-${i}`,
          name: 'fixture-tool',
          args: { object: `fixture-${i}` },
        })),
      }),
      ...Array.from(
        { length: 6 },
        (_, i) => new ToolMessage({ content: toolResult, tool_call_id: `call-${i}` }),
      ),
    ];
    const result = await graph.createCallModel('report')(
      { messages } as Parameters<ReturnType<typeof graph.createCallModel>>[0],
      {
        configurable: { run_id: 'fixture-run', thread_id: 'fixture-thread' },
        metadata: { langgraph_node: 'agent=report', langgraph_step: 0 },
      },
    );
    const message = result.messages?.at(-1);
    expect(message?.content).toBe(answer);
    const completion = recordMainCompletion({ message });
    expect(completion).toMatchObject({
      finishReason: 'stop',
      truncated: false,
      reasoningTokens,
      completionTokens: reasoningTokens + 6000,
    });
    expect(
      finalizeOutput([{ type: 'text', text: answer }], scope, completion.finishReason),
    ).toEqual([{ type: 'text', text: answer }]);
    expect(resultDelivery(scope, completion.finishReason).status).toBe('COMPLETE');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(messages.slice(2).every((m) => m.content === toolResult)).toBe(true);
    expect(context.clientOptions?.maxTokens).toBe(393216);
  },
);

test.each([
  [{ configured: 7000 }, 7000, 'EXPLICIT_CONFIG'],
  [{ providerMax: 8192 }, 8192, 'PROVIDER'],
] as const)('mandatory capacity %j remains binding', (limit, expected, source) => {
  expect(mainOutputPlan({ ...request, ...limit })).toMatchObject({
    desired: 99999,
    maxTokens: expected,
    limitedBy: [source],
  });
});

test('a context estimate does not impose a quarter-window output cap', () => {
  expect(mainOutputPlan({ ...request, contextLimit: 32768 }).maxTokens).toBe(393216);
});

test('a real length termination is never relabeled as complete', () => {
  const scope = {};
  const completion = recordMainCompletion({
    message: new AIMessage({
      content: '部分回答',
      response_metadata: { finish_reason: 'length' },
    }),
  });
  expect(resultDelivery(scope, completion.finishReason).status).toBe('TRUNCATED');
  expect(
    JSON.stringify(
      finalizeOutput([{ type: 'text', text: '部分回答' }], scope, completion.finishReason),
    ),
  ).not.toContain('不代表完整交付');
  expect(deliveryError(scope)?.reason).toBe('OUTPUT_LIMIT');
});
