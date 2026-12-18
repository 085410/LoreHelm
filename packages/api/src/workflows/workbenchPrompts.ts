import type {
  AgentWorkbenchConfig,
  WorkflowDefinition,
  WorkflowPromptTarget,
} from '@lorehelm/data-provider';
import { WorkflowContractError } from './contracts';

export function workbenchPromptTargets(definition: WorkflowDefinition): WorkflowPromptTarget[] {
  return definition.nodes.flatMap((node) =>
    node.type === 'llm' || node.type === 'agent'
      ? [
          {
            nodeId: node.id,
            name: node.name,
            type: node.type,
            promptRole: node.config.promptRole,
            hasOutputSchema: Boolean(node.config.outputSchema),
          },
        ]
      : [],
  );
}

export function applyWorkbenchPrompts(
  definition: WorkflowDefinition,
  config: AgentWorkbenchConfig,
): WorkflowDefinition {
  const fixed = structuredClone(definition);
  if (config.applicationVersion === 1) return fixed;
  if (config.promptContextVersion === 2) {
    for (const node of fixed.nodes) {
      if (node.type !== 'llm' && node.type !== 'agent') continue;
      const context = node.config.context;
      node.config.promptSections = {
        ...(context?.goal !== false ? { goal: config.prompts.goal } : {}),
        ...(context?.constraints !== false ? { constraints: config.prompts.constraints } : {}),
        ...(node.config.promptRole === 'parameter_extraction' &&
        context?.workflowInstructions !== false
          ? { workflowInstructions: config.prompts.workflowInstructions }
          : {}),
        ...(node.config.promptRole === 'report' && context?.outputPreferences !== false
          ? { outputPreferences: config.prompts.outputPreferences }
          : {}),
      };
    }
    return fixed;
  }
  // Historical drafts remain readable; V2 editor saves use role-based inheritance.
  const bindings = [
    ['goalNodeIds', 'goal'],
    ['inputNodeIds', 'workflowInstructions'],
    ['outputNodeIds', 'outputPreferences'],
    ['constraintNodeIds', 'constraints'],
  ] as const;
  for (const node of fixed.nodes)
    if (node.type === 'llm' || node.type === 'agent') delete node.config.promptSections;
  for (const [key, section] of bindings) {
    const ids = config.promptBindings[key];
    if (new Set(ids).size !== ids.length)
      throw new WorkflowContractError([
        { path: `promptBindings.${key}`, message: '同一节点不能重复绑定' },
      ]);
    for (const id of ids) {
      const node = fixed.nodes.find((item) => item.id === id);
      if (!node || (node.type !== 'llm' && node.type !== 'agent'))
        throw new WorkflowContractError([
          { path: `promptBindings.${key}`, message: `提示词目标节点不可用：${id}` },
        ]);
      if (
        section === 'workflowInstructions' &&
        (node.config.promptRole !== 'parameter_extraction' || !node.config.outputSchema)
      )
        throw new WorkflowContractError([
          {
            path: `nodes.${fixed.nodes.indexOf(node)}.config.promptRole`,
            message: '工作流调用提示只能绑定具有结构化输出的参数提取节点',
          },
        ]);
      if (section === 'outputPreferences' && node.config.promptRole !== 'report')
        throw new WorkflowContractError([
          {
            path: `nodes.${fixed.nodes.indexOf(node)}.config.promptRole`,
            message: '输出偏好只能绑定报告或结果呈现节点',
          },
        ]);
      node.config.promptSections = {
        ...node.config.promptSections,
        [section]: config.prompts[section],
      };
    }
  }
  return fixed;
}

export function unusedWorkbenchContext(
  definition: WorkflowDefinition,
  config: AgentWorkbenchConfig,
): string[] {
  if (config.applicationVersion === 1 || config.promptContextVersion !== 2) return [];
  const nodes = definition.nodes.filter((node) => node.type === 'llm' || node.type === 'agent');
  const keys = ['goal', 'workflowInstructions', 'outputPreferences', 'constraints'] as const;
  return keys.filter(
    (key) =>
      config.prompts[key] &&
      !nodes.some((node) => {
        if (node.config.context?.[key] === false) return false;
        if (key === 'workflowInstructions')
          return node.config.promptRole === 'parameter_extraction';
        if (key === 'outputPreferences') return node.config.promptRole === 'report';
        return true;
      }),
  );
}
