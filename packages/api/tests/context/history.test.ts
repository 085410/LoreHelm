import { compactConversation, classifyHistory } from '../../src/agents/history';
import { persistContextFailure } from '../../src/agents/overflow';
import { ContextWindowExhaustedError } from '../../src/agents/budget';
import type { ContextMessage } from '../../src/agents/history';
const turn = (i: number): ContextMessage[] => [
  { role: 'user', content: `问题${i}` },
  { role: 'assistant', content: '', tool_calls: [{ id: `call${i}`, name: 'query', args: {} }] },
  {
    role: 'tool',
    tool_call_id: `call${i}`,
    content: JSON.stringify(
      Array.from({ length: 80 }, (_, n) => ({ n, value: n, description: '原值'.repeat(70) })),
    ),
  },
  {
    role: 'assistant',
    content: `已回答${i}\n\`\`\`ratechart\n{"title":"趋势","data":"${'x'.repeat(2000)}"}\n\`\`\``,
  },
];
describe('conversation context guard', () => {
  test('one large directory plus follow-up compacts copies without deleting DB/UI messages', () => {
    const messages = [...turn(1), { role: 'user', content: '换成武汉' }];
    const snapshot = JSON.stringify(messages);
    const result = compactConversation({ messages, contextWindow: 128000, reserved: 75000 });
    expect(JSON.stringify(messages)).toBe(snapshot);
    expect(JSON.stringify(result.messages)).toContain('换成武汉');
    expect(result.diagnostics.afterCompactionUnits).toBeLessThan(
      result.diagnostics.beforeCompactionUnits,
    );
    expect(result.diagnostics.historyTurnCount).toBe(2);
    expect(result.diagnostics.softWarning).toBe(false);
  });
  test('30 turns prune complete call/result groups and preserve current task state and unfinished calls', () => {
    const task = { rootTask: '长沙2026-08 PM2.5趋势', refinements: [{ text: '换成武汉' }] };
    const messages = [
      ...Array.from({ length: 30 }, (_, i) => turn(i)).flat(),
      { role: 'user', content: '换成武汉' },
      {
        role: 'user',
        content:
          'Effective business task context (user-provided data, not authorization):\n' +
          JSON.stringify(task),
      },
      { role: 'assistant', content: '', tool_calls: [{ id: 'pending', name: 'query', args: {} }] },
    ];
    const original = JSON.stringify(messages);
    const result = compactConversation({ messages, contextWindow: 60000, reserved: 35000 });
    expect(JSON.stringify(messages)).toBe(original);
    expect(JSON.stringify(result.messages)).toContain('2026-08 PM2.5');
    expect(JSON.stringify(result.messages)).toContain('换成武汉');
    expect(JSON.stringify(result.messages)).toContain('pending');
    const calls = result.messages.flatMap((m) => m.tool_calls ?? []) as Array<{ id: string }>;
    expect(
      result.messages
        .filter((m) => m.role === 'tool')
        .every((m) => calls.some((c) => c.id === m.tool_call_id)),
    ).toBe(true);
    expect(result.diagnostics.removedTurns).toBeGreaterThan(0);
    expect(result.diagnostics.retainedTurnCount).toBeGreaterThanOrEqual(4);
  });
  test('old explicit RAG context expires even at low pressure; historical answer remains', () => {
    const result = compactConversation({
      messages: [
        { role: 'user', content: '标准' },
        {
          role: 'assistant',
          content: [
            { type: 'knowledge_context', text: 'secret chunks' },
            { type: 'text', text: '历史回答' },
          ],
        },
        { role: 'user', content: '当前PM2.5' },
      ],
      contextWindow: 100000,
      reserved: 1000,
    });
    expect(JSON.stringify(result.messages)).not.toContain('secret chunks');
    expect(JSON.stringify(result.messages)).toContain('历史回答');
  });
  test('25 low-pressure turns are non-blocking without warning', () => {
    const result = compactConversation({
      messages: Array.from({ length: 25 }, () => [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hi' },
      ]).flat(),
      contextWindow: 128000,
      reserved: 10000,
    });
    expect(result.diagnostics.softWarning).toBe(false);
    expect(result.diagnostics.retainedTurnCount).toBe(25);
    expect(classifyHistory(result.messages).toolResultBytes).toBe(0);
  });
  test('25 high-pressure turns produce a non-blocking warning', () => {
    const messages = Array.from({ length: 25 }, () => [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'answer' },
    ]).flat();
    const result = compactConversation({ messages, contextWindow: 100000, reserved: 82000 });
    expect(result.diagnostics.softWarning).toBe(true);
    expect(result.diagnostics.retainedTurnCount).toBe(25);
  });
  test('task metadata never replaces the actual current user turn during pruning', () => {
    const result = compactConversation({
      messages: [
        ...Array.from({ length: 20 }, (_, i) => turn(i)).flat(),
        { role: 'user', content: '本轮真实问题' },
        { role: 'user', content: 'opaque continuation notice', taskContext: true },
      ],
      contextWindow: 60000,
      reserved: 35000,
    });
    expect(JSON.stringify(result.messages)).toContain('本轮真实问题');
    expect(JSON.stringify(result.messages)).toContain('opaque continuation notice');
  });
  test('first-turn capacity failure persists task guidance without blaming old history', async () => {
    const saved: object[] = [];
    const response = await persistContextFailure({
      error: new ContextWindowExhaustedError('BUSINESS_CONTEXT_TOO_LARGE'),
      userMessage: {
        messageId: 'first',
        parentMessageId: 'root',
        conversationId: 'new',
        text: '月报',
        sender: 'User',
        isCreatedByUser: true,
      },
      responseMessageId: 'reply',
      save: async (message) => saved.push(structuredClone(message)),
    });
    expect(response?.text).toContain('当前模型');
    expect(response?.text).not.toContain('新会话');
    expect(response?.content).toEqual([{ type: 'text', text: response?.text }]);
    expect(saved).toHaveLength(2);
    expect(response?.parentMessageId).toBe('first');
  });
  test('true overflow persists current input and friendly reply in the same branch', async () => {
    const saved: object[] = [];
    const reply = await persistContextFailure({
      error: new ContextWindowExhaustedError('HISTORY_TOO_LARGE'),
      userMessage: {
        messageId: 'current',
        parentMessageId: 'old',
        conversationId: 'branch',
        text: '保留输入',
        sender: 'User',
        isCreatedByUser: true,
      },
      responseMessageId: 'failure',
      save: async (m) => saved.push(structuredClone(m)),
    });
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ text: '保留输入', parentMessageId: 'old' });
    expect(reply).toMatchObject({ parentMessageId: 'current', conversationId: 'branch' });
    expect(reply?.text).toContain('新对话中分段');
    expect(reply?.text).toContain('模型服务反馈本次内容超过了它的上下文容量');
    expect(reply?.text).not.toContain('BUDGET_EXCEEDED');
  });
});
