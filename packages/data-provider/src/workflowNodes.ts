import type { WorkflowNode, WorkflowDefinition, WorkflowInputNode } from './workflows';

export function workflowStartOutputs(
  node: WorkflowInputNode,
): Array<{ path: string; type: string }> {
  return [
    ...node.config.fields.map((field) => ({ path: field.name, type: field.type })),
    ...(node.config.timeZone
      ? ['current_time', 'current_date', 'time_zone'].map((path) => ({ path, type: 'string' }))
      : []),
    ...(node.config.attachments?.enabled
      ? [
          { path: 'files', type: 'array' },
          { path: 'documents_text', type: 'string' },
          { path: 'images', type: 'array' },
        ]
      : []),
  ];
}

export const WORKFLOW_REPLY_FIELD = 'reply';

export function workflowConversation(definition: WorkflowDefinition): {
  greeting?: string;
  conversationStarters?: string[];
} {
  const node =
    definition.schemaVersion === 2
      ? definition.nodes.find((item) => item.type === 'entry')
      : definition.nodes.find((item) => item.type === 'start');
  if (!node) return {};
  const { greeting, conversationStarters } = node.config;
  return {
    ...(greeting !== undefined ? { greeting } : {}),
    ...(conversationStarters !== undefined ? { conversationStarters } : {}),
  };
}

export function createChatflowDefinition(x = 64, y = 160): WorkflowDefinition {
  return {
    schemaVersion: 2,
    nodes: [
      { id: 'start', name: '开始', type: 'entry', position: { x, y }, inputs: {}, config: {} },
      {
        id: 'input',
        name: '输入',
        type: 'input',
        position: { x: x + 300, y },
        inputs: {},
        config: { fields: [{ name: 'text', label: '用户问题', type: 'string', required: true }] },
      },
      {
        id: 'output',
        name: '输出',
        type: 'output',
        position: { x: x + 600, y },
        inputs: { text: { kind: 'node', nodeId: 'input', path: 'text' } },
        config: { format: 'combined' },
      },
      { id: 'end', name: '结束', type: 'end', position: { x: x + 900, y }, inputs: {}, config: {} },
    ],
    edges: [
      { source: 'start', target: 'input' },
      { source: 'input', target: 'output' },
      { source: 'output', target: 'end' },
    ],
  };
}

export function normalizeChatflowDefinition(definition: WorkflowDefinition): WorkflowDefinition {
  if (definition.schemaVersion === 2) return definition;
  const ids = new Set(definition.nodes.map((node) => node.id));
  const allocate = (prefix: string) => {
    let id = prefix;
    for (let index = 1; ids.has(id); index++) id = `${prefix}_${index}`;
    ids.add(id);
    return id;
  };
  const roots = definition.nodes.filter(
    (node) => !definition.edges.some((edge) => edge.target === node.id),
  );
  const entryId = allocate('chat_start');
  const legacy = definition.nodes.find((node) => node.type === 'start');
  const { greeting, conversationStarters } = legacy?.config ?? {};
  const first = (legacy ?? roots[0])?.position ?? { x: 340, y: 160 };
  const offset = Math.max(0, 316 - first.x);
  const nodes: WorkflowNode[] = definition.nodes.map((original) => {
    const node =
      original.position && offset
        ? { ...original, position: { x: original.position.x + offset, y: original.position.y } }
        : original;
    if (node.type !== 'start') return node;
    const { greeting: _greeting, conversationStarters: _starters, ...config } = node.config;
    const name = ['开始', 'Start'].includes(node.name) ? '输入' : node.name;
    return { ...node, name, type: 'input', config };
  });
  const edges = [...definition.edges];
  nodes.unshift({
    id: entryId,
    name: '开始',
    type: 'entry',
    inputs: {},
    config: {
      ...(greeting !== undefined ? { greeting } : {}),
      ...(conversationStarters !== undefined ? { conversationStarters } : {}),
    },
    position: { x: first.x + offset - 300, y: first.y },
  });
  edges.push(...roots.map((root) => ({ source: entryId, target: root.id })));
  for (const node of definition.nodes) {
    if (node.type !== 'output' || definition.edges.some((edge) => edge.source === node.id))
      continue;
    const id = allocate('chat_end');
    const { x, y } = node.position ?? { x: 640, y: 160 };
    nodes.push({
      id,
      name: '结束',
      type: 'end',
      config: {},
      inputs: {},
      position: { x: x + offset + 300, y },
    });
    edges.push({ source: node.id, target: id });
  }
  return { ...definition, schemaVersion: 2, nodes, edges };
}

export function isWorkflowNodeTestable(type: WorkflowNode['type']): boolean {
  return ['llm', 'agent', 'mcp', 'tool', 'python', 'data', 'condition'].includes(type);
}

/** Authoring palette. Legacy persisted node types remain readable but are never offered here. */
export const WORKFLOW_NODE_CATEGORIES = ['basic', 'ai', 'tools', 'control', 'reuse'] as const;
export const WORKFLOW_CORE_NODES = [
  {
    type: 'entry',
    category: 'basic',
    title: 'com_ui_workflow_node_entry',
    description: 'com_ui_workflow_picker_entry',
  },
  {
    type: 'input',
    category: 'basic',
    title: 'com_ui_workflow_node_start',
    description: 'com_ui_workflow_picker_start',
  },
  {
    type: 'output',
    category: 'basic',
    title: 'com_ui_workflow_node_output',
    description: 'com_ui_workflow_picker_output',
  },
  {
    type: 'end',
    category: 'basic',
    title: 'com_ui_workflow_node_end',
    description: 'com_ui_workflow_picker_end',
  },
  {
    type: 'llm',
    category: 'ai',
    title: 'com_ui_workflow_node_llm',
    description: 'com_ui_workflow_picker_llm',
  },
  {
    type: 'tool',
    source: 'builtin',
    category: 'tools',
    title: 'com_ui_workflow_skill_plugin',
    description: 'com_ui_workflow_picker_skill_plugin',
  },
  {
    type: 'python',
    category: 'tools',
    title: 'com_ui_workflow_node_python',
    description: 'com_ui_workflow_picker_python',
  },
  {
    type: 'condition',
    category: 'control',
    title: 'com_ui_workflow_node_condition',
    description: 'com_ui_workflow_picker_condition',
  },
  {
    type: 'loop',
    category: 'control',
    title: 'com_ui_workflow_node_loop',
    description: 'com_ui_workflow_picker_loop_unavailable',
  },
  {
    type: 'subworkflow',
    category: 'reuse',
    title: 'com_ui_workflow_node_subworkflow',
    description: 'com_ui_workflow_picker_subworkflow',
  },
] as const;
