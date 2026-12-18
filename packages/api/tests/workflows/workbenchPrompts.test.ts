import {
  AGENT_WORKBENCH_PROMPT_DEFAULTS,
  agentWorkbenchConfigSchema,
} from '@lorehelm/data-provider';
import type {
  AgentWorkbenchConfig,
  WorkflowDefinition,
  WorkflowNode,
} from '@lorehelm/data-provider';
import {
  applyWorkbenchPrompts,
  workbenchPromptTargets,
} from '../../src/workflows/workbenchPrompts';
import { parseWorkflowDefinition } from '../../src/workflows/validation';
import { workflowNodePrompt } from '../../src/workflows/prompts';
import { WorkflowContractError } from '../../src/workflows/contracts';

const config = (): AgentWorkbenchConfig =>
  agentWorkbenchConfigSchema.parse({
    name: '显式提示词角色',
    prompts: {
      goal: 'GOAL_SENTINEL',
      workflowInstructions: 'EXTRACTION_SENTINEL',
      outputPreferences: 'REPORT_SENTINEL',
      constraints: 'CONSTRAINT_SENTINEL',
    },
    promptBindings: {
      goalNodeIds: ['task'],
      inputNodeIds: ['extractor'],
      outputNodeIds: ['report'],
      constraintNodeIds: ['task', 'extractor', 'report'],
    },
  });
const graph = (): WorkflowDefinition => ({
  schemaVersion: 1,
  nodes: [
    {
      id: 'task',
      name: '业务任务',
      type: 'llm',
      inputs: { text: { kind: 'input', path: 'text' } },
      config: {
        prompt: 'TASK_BASE',
        promptRole: 'task',
        promptSections: { goal: 'OLD_STALE_SECTION' },
      },
    },
    {
      id: 'extractor',
      name: '参数提取',
      type: 'llm',
      inputs: { text: { kind: 'node', nodeId: 'task', path: 'text' } },
      config: {
        prompt: 'EXTRACTION_BASE',
        promptRole: 'parameter_extraction',
        outputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
          additionalProperties: false,
        },
      },
    },
    {
      id: 'report',
      name: '结果呈现',
      type: 'agent',
      inputs: { text: { kind: 'node', nodeId: 'extractor', path: 'data.city' } },
      config: {
        prompt: 'REPORT_BASE',
        promptRole: 'report',
        tools: [],
        knowledgeBaseIds: [],
        maxIterations: 2,
        maxToolCalls: 2,
        timeoutMs: 10000,
      },
    },
    {
      id: 'output',
      name: '对话输出',
      type: 'output',
      inputs: { text: { kind: 'node', nodeId: 'report', path: 'text' } },
      config: {},
    },
  ],
  edges: [
    { source: 'task', target: 'extractor' },
    { source: 'extractor', target: 'report' },
    { source: 'report', target: 'output' },
  ],
});
const promptNode = (definition: WorkflowDefinition, id: string) =>
  definition.nodes.find((node) => node.id === id) as Extract<
    WorkflowNode,
    { type: 'llm' | 'agent' }
  >;

test('workflow-only defaults supply useful prompt sections without silently binding or granting tools', () => {
  const value = agentWorkbenchConfigSchema.parse({ name: '新智能体' });
  const { greeting, ...prompts } = AGENT_WORKBENCH_PROMPT_DEFAULTS;
  expect(value.greeting).toBe(greeting);
  expect(value.prompts).toEqual(prompts);
  expect(Object.values(value.prompts).every((section) => section.trim().length > 20)).toBe(true);
  expect(value.promptBindings).toEqual({
    goalNodeIds: [],
    inputNodeIds: [],
    outputNodeIds: [],
    constraintNodeIds: [],
  });
  expect(value.workflow).toBeUndefined();
  expect(value.mode).toBe('workflow');
  expect('autonomous' in value).toBe(false);
});

test('prompt sections are frozen into explicitly selected roles without changing source graphs, schemas, base prompts or tool grants', () => {
  const original = graph();
  const saved = structuredClone(original);
  const fixed = applyWorkbenchPrompts(original, config());
  expect(original).toEqual(saved);
  expect(promptNode(fixed, 'task').config.promptSections).toEqual({
    goal: 'GOAL_SENTINEL',
    constraints: 'CONSTRAINT_SENTINEL',
  });
  expect(promptNode(fixed, 'extractor').config.promptSections).toEqual({
    workflowInstructions: 'EXTRACTION_SENTINEL',
    constraints: 'CONSTRAINT_SENTINEL',
  });
  expect(promptNode(fixed, 'report').config.promptSections).toEqual({
    outputPreferences: 'REPORT_SENTINEL',
    constraints: 'CONSTRAINT_SENTINEL',
  });
  expect(promptNode(fixed, 'extractor').config.outputSchema).toEqual(
    promptNode(original, 'extractor').config.outputSchema,
  );
  expect(promptNode(fixed, 'task').config.prompt).toBe('TASK_BASE');
  expect(
    (promptNode(fixed, 'report') as Extract<WorkflowNode, { type: 'agent' }>).config.tools,
  ).toEqual([]);
  const task = workflowNodePrompt(promptNode(fixed, 'task'));
  expect(task).toContain('GOAL_SENTINEL');
  expect(task).not.toContain('EXTRACTION_SENTINEL');
  expect(task).not.toContain('REPORT_SENTINEL');
  expect(workflowNodePrompt(promptNode(fixed, 'extractor'))).toContain('EXTRACTION_SENTINEL');
  expect(workflowNodePrompt(promptNode(fixed, 'report'))).toContain('REPORT_SENTINEL');
  expect(() => parseWorkflowDefinition(fixed)).not.toThrow();
});

test('clearing a binding removes previously sealed sections instead of inheriting hidden prompts', () => {
  const first = applyWorkbenchPrompts(graph(), config());
  const empty = agentWorkbenchConfigSchema.parse({ name: '清空绑定' });
  const next = applyWorkbenchPrompts(first, empty);
  for (const node of next.nodes)
    if (node.type === 'llm' || node.type === 'agent') {
      expect(node.config.promptSections).toBeUndefined();
      expect(workflowNodePrompt(node)).not.toContain('SENTINEL');
    }
  expect(promptNode(first, 'extractor').config.promptSections?.workflowInstructions).toBe(
    'EXTRACTION_SENTINEL',
  );
});

test.each([
  ['inputNodeIds', ['task']],
  ['outputNodeIds', ['task']],
  ['goalNodeIds', ['output']],
  ['constraintNodeIds', ['missing']],
  ['goalNodeIds', ['task', 'task']],
] as const)('rejects invalid role, non-model, missing or duplicate %s targets', (key, ids) => {
  const value = config();
  value.promptBindings[key] = [...ids];
  expect(() => applyWorkbenchPrompts(graph(), value)).toThrow(WorkflowContractError);
});

test('parameter-extraction role requires an output schema in mapping and in direct workflow admission', () => {
  const definition = graph();
  delete promptNode(definition, 'extractor').config.outputSchema;
  expect(() => applyWorkbenchPrompts(definition, config())).toThrow(WorkflowContractError);
  expect(() => parseWorkflowDefinition(definition)).toThrow('WORKFLOW_PARAMETER_SCHEMA_REQUIRED');
});

test('directly authored prompt sections cannot bypass explicit role checks', () => {
  const definition = graph();
  promptNode(definition, 'task').config.promptSections = {
    workflowInstructions: 'cannot inject extraction into task',
  };
  expect(() => parseWorkflowDefinition(definition)).toThrow('WORKFLOW_INPUT_PROMPT_ROLE_INVALID');
  expect(() => workflowNodePrompt(promptNode(definition, 'task'))).toThrow(
    'WORKFLOW_INPUT_PROMPT_ROLE_INVALID',
  );
  promptNode(definition, 'task').config.promptSections = {
    outputPreferences: 'cannot inject report into task',
  };
  expect(() => parseWorkflowDefinition(definition)).toThrow('WORKFLOW_OUTPUT_PROMPT_ROLE_INVALID');
});

test('parameter schema must itself be a valid schema rather than a label used to unlock prompt mapping', () => {
  const definition = graph();
  promptNode(definition, 'extractor').config.outputSchema = {
    type: 'synthetic-invalid-json-schema-type',
  };
  expect(() => parseWorkflowDefinition(definition)).toThrow('WORKFLOW_DATA_SCHEMA_INVALID');
});

test('target discovery reports declared roles and schemas rather than inferring roles from names', () => {
  const definition = graph();
  definition.nodes[0].name = '参数提取';
  expect(workbenchPromptTargets(definition)).toEqual([
    { nodeId: 'task', name: '参数提取', type: 'llm', promptRole: 'task', hasOutputSchema: false },
    {
      nodeId: 'extractor',
      name: '参数提取',
      type: 'llm',
      promptRole: 'parameter_extraction',
      hasOutputSchema: true,
    },
    {
      nodeId: 'report',
      name: '结果呈现',
      type: 'agent',
      promptRole: 'report',
      hasOutputSchema: false,
    },
  ]);
});
