import { modelContextDeclarations } from '../../src/modelServices/declarations';
import {
  boundToolDefinitions,
  toolSchemaTokens,
  resolveModelContextLimits,
  modelInvocationBudget,
} from '../../src/agents/budget';
import { installInvocationGuard } from '../../src/agents/invocation';
import { HumanMessage, AIMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { z } from 'zod';
import type { LCTool } from '@librechat/agents';

const bytes = (text: string) => Buffer.byteLength(text);
describe('context budget', () => {
  test('uses exact service declarations, clamps configuration and falls back conservatively', () => {
    const declared = modelContextDeclarations({
      data: [
        { id: 'custom-model', context_window: 1048576, max_output_tokens: 393216 },
        { id: 'smaller', context_length: 32768 },
      ],
    });
    expect(declared['custom-model']).toMatchObject({ context: 1048576, maxOutputTokens: 393216 });
    expect(
      resolveModelContextLimits({
        providerContextLimit: declared['custom-model'].context,
        fallback: 128000,
      }).modelContextLimit,
    ).toBe(1048576);
    expect(
      resolveModelContextLimits({
        providerContextLimit: 32768,
        configuredContextLimit: 256000,
        fallback: 128000,
      }).modelContextLimit,
    ).toBe(32768);
    expect(
      resolveModelContextLimits({
        providerContextLimit: 1048576,
        configuredContextLimit: 64000,
        fallback: 128000,
      }).modelContextLimit,
    ).toBe(64000);
    expect(
      resolveModelContextLimits({ configuredContextLimit: 256000, fallback: 128000 })
        .modelContextLimit,
    ).toBe(256000);
    expect(resolveModelContextLimits({ fallback: 128000 }).modelContextLimit).toBe(128000);
  });
  test('19 candidates cost only the actual bound schemas, then grow with four loaded schemas', () => {
    const definitions: LCTool[] = Array.from({ length: 19 }, (_, i) => ({
      name: `tool_${i}`,
      description: 'schema'.repeat(1000),
      parameters: { type: 'object', properties: {} },
      defer_loading: true,
    }));
    definitions.push({
      name: 'tool_search',
      description: 'search',
      parameters: { type: 'object', properties: {} },
    });
    const initial = boundToolDefinitions(definitions);
    expect(initial).toHaveLength(1);
    const loaded = boundToolDefinitions(
      definitions,
      new Set(['tool_0', 'tool_1', 'tool_2', 'tool_3']),
    );
    expect(loaded).toHaveLength(5);
    expect(toolSchemaTokens(initial, bytes)).toBeLessThan(1000);
    expect(toolSchemaTokens(loaded, bytes)).toBeLessThan(toolSchemaTokens(definitions, bytes));
  });
  test('each invocation recounts bound schemas without changing paired tool messages', () => {
    let tools = [
      new DynamicStructuredTool({
        name: 'search',
        description: 'search',
        schema: z.object({ q: z.string() }),
        func: async () => '',
      }),
    ];
    const context: Parameters<typeof installInvocationGuard>[0] = {
      instructions: 'system',
      getToolsForBinding: () => tools,
    };
    installInvocationGuard(context, 32768, {});
    context.getToolsForBinding();
    const messages = [
      new HumanMessage('current query'),
      new AIMessage({
        content: '',
        tool_calls: [{ id: 'call', name: 'search', args: { q: 'x' } }],
      }),
      new ToolMessage({ tool_call_id: 'call', content: 'found' }),
    ];
    const first = context.pruneMessages!({ messages });
    expect(first.context.map((m) => m.getType())).toEqual(['human', 'ai', 'tool', 'system']);
    expect(first.context.slice(0, 3).map((m) => m.content)).toEqual(messages.map((m) => m.content));
    expect((first.context[1] as AIMessage).tool_calls).toEqual(
      (messages[1] as AIMessage).tool_calls,
    );
    expect((first.context[2] as ToolMessage).tool_call_id).toBe('call');
    expect(first.context[3].content).toContain('LOREHELM_RESPONSE_CONTINUITY_V1');
    tools = [
      ...tools,
      new DynamicStructuredTool({
        name: 'loaded',
        description: 'x'.repeat(2000),
        schema: z.object({ q: z.string() }),
        func: async () => '',
      }),
    ];
    context.getToolsForBinding();
    expect(context.pruneMessages!({ messages }).remainingContextTokens).toBeLessThan(
      first.remainingContextTokens,
    );
    const estimatedOverflow = context.pruneMessages!({
      messages: [new HumanMessage('x'.repeat(40000))],
    });
    expect(estimatedOverflow.context[0].content).toBe('x'.repeat(40000));
    expect(estimatedOverflow.remainingContextTokens).toBe(0);
  });
  test('reserves are counted once', () => {
    expect(
      modelInvocationBudget(
        { modelContextLimit: 10000 },
        {
          system: 100,
          history: 200,
          query: 0,
          attachments: 0,
          tools: 300,
          skills: 0,
          knowledge: 0,
          runtimeTask: 0,
          outputReserve: 400,
          toolReserve: 500,
          safetyMargin: 600,
        },
      ).budgetUnits,
    ).toBe(2100);
  });
});
