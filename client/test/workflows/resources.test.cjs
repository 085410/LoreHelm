const { test, expect } = require('@jest/globals');
const {
  createWorkflowTemplate,
  createWorkflowNode,
} = require('../../src/components/BusinessSkills/Workflows/draft');
const { workflowCopyName } = require('../../src/components/BusinessSkills/Workflows/names');
test('new workflow has connected markers and an input-to-output text binding; node defaults use canonical names', () => {
  const graph = createWorkflowTemplate();
  expect(graph.nodes.map((n) => [n.type, n.name])).toEqual([
    ['entry', '开始'],
    ['input', '输入'],
    ['output', '输出'],
    ['end', '结束'],
  ]);
  expect(graph.edges).toEqual([
    { source: 'start', target: 'input' },
    { source: 'input', target: 'output' },
    { source: 'output', target: 'end' },
  ]);
  expect(graph.nodes[2].inputs.text).toEqual({ kind: 'node', nodeId: 'input', path: 'text' });
  expect(graph.nodes[3].config).toEqual({});
  expect(graph.nodes[1].config.fields[0]).toMatchObject({ name: 'text', required: true });
  expect(createWorkflowNode('llm', graph.nodes)).toMatchObject({ name: 'LLM', type: 'llm' });
  expect(createWorkflowNode('python', graph.nodes)).toMatchObject({ name: '代码', type: 'python' });
});
test('copy defaults collapse repeated historic suffixes, choose the next free name, and fit the name limit', () => {
  expect(workflowCopyName('大气 · 工作流 副本 副本', [])).toBe('大气 · 工作流（副本）');
  expect(workflowCopyName('大气（副本 2）', ['大气（副本）', '大气（副本 2）'])).toBe(
    '大气（副本 3）',
  );
  expect(workflowCopyName('x'.repeat(160), []).length).toBeLessThanOrEqual(160);
});

test('the chat transport sends a reply anchor only when a real waiting prompt was selected', () => {
  const { createPayload, EModelEndpoint } = require('@lorehelm/data-provider');
  const submission = {
    userMessage: { text: '继续分析', parentMessageId: 'persisted-question' },
    endpointOption: { endpoint: EModelEndpoint.agents },
    conversation: {
      endpoint: EModelEndpoint.agents,
      conversationId: '71519f26-e912-48c4-911a-69c95f771522',
    },
    isTemporary: false,
    messages: [],
  };
  const workflowReply = {
    runId: '2179a206-8676-43a2-89ef-70d20971ae27',
    revision: 2,
    questionMessageId: 'persisted-question',
  };
  expect(createPayload({ ...submission, workflowReply }).payload.workflowReply).toEqual(
    workflowReply,
  );
  expect(createPayload(submission).payload).not.toHaveProperty('workflowReply');
});
