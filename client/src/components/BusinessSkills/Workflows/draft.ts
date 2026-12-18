import { createChatflowDefinition } from '@lorehelm/data-provider';
import type { WorkflowDefinition, WorkflowNode } from '@lorehelm/data-provider';

export function createWorkflowTemplate(): WorkflowDefinition {
  const x = Math.max(40, ((typeof window === 'undefined' ? 1440 : window.innerWidth) - 1132) / 2);
  const y = Math.max(80, ((typeof window === 'undefined' ? 900 : window.innerHeight) - 330) / 2);
  return createChatflowDefinition(x, y);
}

let nodeSequence = 0;

export function createWorkflowNode(
  type: WorkflowNode['type'],
  nodes: WorkflowNode[],
): WorkflowNode {
  const position = nextWorkflowPosition(nodes);
  const suffix =
    globalThis.crypto?.randomUUID?.().slice(0, 12) ??
    `${Date.now().toString(36)}_${nodeSequence++}`;
  if (type === 'domain') throw new Error('WORKFLOW_DOMAIN_MIGRATION_REQUIRED');
  if (type === 'data')
    return {
      id: `data_${suffix}`,
      name: '数据处理',
      type,
      position,
      inputs: { value: { kind: 'literal', value: {} } },
      config: { operation: 'map', fields: [{ target: 'data', source: 'value', required: true }] },
    };
  if (type === 'subworkflow')
    return {
      id: `subworkflow_${suffix}`,
      name: '子工作流',
      type,
      inputs: {},
      position,
      config: { workflowId: '', versionId: '', digest: '' },
    };
  if (type === 'entry' || type === 'end')
    return {
      id: `${type}_${suffix}`,
      name: type === 'entry' ? '开始' : '结束',
      type,
      inputs: {},
      position,
      config: {},
    };
  if (type === 'start' || type === 'input')
    return {
      id: `start_${suffix}`,
      name: '输入',
      type,
      inputs: {},
      position,
      config: { fields: [] },
    };
  if (type === 'condition')
    return {
      id: `condition_${suffix}`,
      name: '条件分支',
      type,
      inputs: { left: { kind: 'literal', value: '' }, right: { kind: 'literal', value: '' } },
      position,
      config: {
        operator: 'equals',
        branches: [{ id: 'case_1', label: 'IF', operator: 'equals', left: 'left', right: 'right' }],
      },
    };
  if (type === 'agent')
    return {
      id: `agent_${suffix}`,
      name: '智能体',
      type,
      inputs: {},
      position,
      config: {
        prompt: '',
        tools: [],
        knowledgeBaseIds: [],
        maxIterations: 6,
        maxToolCalls: 12,
        timeoutMs: 120000,
      },
    };
  if (type === 'tool')
    return {
      id: `tool_${suffix}`,
      name: '技能',
      type,
      inputs: {},
      position,
      config: { tool: { source: 'mcp', resourceId: '', operation: '' } },
    };
  const base = { id: `${type}_${suffix}`, position, inputs: {} };
  if (type === 'llm') return { ...base, type, name: 'LLM', config: { prompt: '' } };
  if (type === 'python')
    return { ...base, type, name: '代码', config: { code: '', timeoutMs: 30000 } };
  if (type === 'mcp')
    return {
      ...base,
      type,
      name: '技能',
      config: { serverName: '', toolName: '', contractFingerprint: '', effect: 'read' },
    };
  return { ...base, type: 'output', name: '输出', config: { format: 'combined' } };
}

/** Keep new cards clear of user-positioned cards, including their surrounding interaction space. */
export function nextWorkflowPosition(nodes: WorkflowNode[]) {
  const positions = nodes.map(workflowPosition);
  if (!positions.length) return { x: 48, y: 80 };
  return {
    x: Math.max(...positions.map(({ x }) => x)) + 440,
    y: Math.min(...positions.map(({ y }) => y)),
  };
}

export function workflowPosition(node: WorkflowNode, index: number) {
  return node.position ?? { x: 32 + (index % 4) * 276, y: 80 + Math.floor(index / 4) * 180 };
}

export function workflowErrorCode(error: object | null): string | undefined {
  if (!error || !('response' in error)) return;
  const response = error.response;
  if (!response || typeof response !== 'object' || !('data' in response)) return;
  let data = response.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return;
    }
  }
  if (!data || typeof data !== 'object') return;
  if ('error' in data && typeof data.error === 'string') return data.error;
  if ('code' in data && typeof data.code === 'string') return data.code;
}

export function workflowDisplayName(node: WorkflowNode): string {
  const old: Partial<Record<WorkflowNode['type'], string[]>> = {
    start: ['开始', 'Start'],
    output: ['结束', 'Output', 'End'],
    llm: ['大模型'],
    mcp: ['业务数据源', 'MCP 服务', '技能'],
    tool: ['工具', 'MCP 服务', '技能插件', '技能'],
  };
  if (!old[node.type]?.includes(node.name)) return node.name;
  if (node.type === 'tool') return node.config.tool.source === 'mcp' ? 'MCP 工具' : '内置插件';
  return (
    (
      { start: '输入', output: '输出', llm: 'LLM', mcp: 'MCP 工具' } as Partial<
        Record<WorkflowNode['type'], string>
      >
    )[node.type] ?? node.name
  );
}
