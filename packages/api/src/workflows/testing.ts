import type { WorkflowDefinition, WorkflowNode, WorkflowObject } from '@lorehelm/data-provider';
import { WorkflowError } from './validation';

export function workflowTestDefinition(
  node: WorkflowNode,
  inputs: WorkflowObject,
  source?: WorkflowDefinition,
): WorkflowDefinition {
  if (
    node.type === 'domain' ||
    node.type === 'entry' ||
    node.type === 'input' ||
    node.type === 'end'
  )
    throw new WorkflowError('WORKFLOW_NODE_TEST_UNAVAILABLE');
  const tested = {
    ...node,
    inputs: Object.fromEntries(
      Object.entries(inputs).map(([key, value]) => [key, { kind: 'literal' as const, value }]),
    ),
  };
  if (node.type === 'output')
    return {
      schemaVersion: 1,
      nodes: [{ ...node, inputs: tested.inputs, config: { format: node.config.format } }],
      edges: [],
    };
  const endId = node.id === 'test_end' ? 'test_result' : 'test_end';
  let handles: Array<string | undefined> = [undefined];
  if (node.type === 'condition')
    handles = node.config.branches
      ? [...node.config.branches.map((branch) => branch.id), 'else']
      : ['true', 'false'];
  const input = source?.nodes.find((item) => item.type === 'start' || item.type === 'input');
  const isolatedInput: WorkflowNode[] =
    (node.type === 'llm' || node.type === 'agent') &&
    node.config.receiveAttachments &&
    input &&
    input.config.attachments?.enabled
      ? [
          {
            id: node.id === 'test_input' ? 'test_input_1' : 'test_input',
            type: 'start',
            name: '输入',
            inputs: {},
            config: { fields: [], attachments: input.config.attachments },
          },
        ]
      : [];
  return {
    schemaVersion: 1,
    nodes: [
      ...isolatedInput,
      tested,
      {
        id: endId,
        type: 'output',
        name: '单节点测试结果',
        inputs: { data: { kind: 'node', nodeId: node.id, path: '' } },
        config: { format: 'structured' },
      },
    ],
    edges: [
      ...isolatedInput.map((item) => ({ source: item.id, target: node.id })),
      ...handles.map((handle) => ({
        source: node.id,
        target: endId,
        ...(handle ? { sourceHandle: handle } : {}),
      })),
    ],
  };
}
