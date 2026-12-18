import type { WorkflowDefinition, WorkflowNode } from '@lorehelm/data-provider';
import { parseWorkflowDraft, workflowDigest } from './validation';

export type WorkflowMigrationPlan = {
  sourceDigest: string;
  status: 'UNCHANGED' | 'SAFE' | 'REVIEW_REQUIRED';
  nodes: Array<{
    nodeId: string;
    status: 'REMOVE_EMPTY' | 'REVIEW_REQUIRED';
    consumers: string[];
    steps: string[];
  }>;
  definition?: WorkflowDefinition;
};
/** No lossy guessing: only an unused empty legacy resource node can be removed automatically. */
export function planWorkflowV2Migration(source: WorkflowDefinition): WorkflowMigrationPlan {
  const graph = parseWorkflowDraft(structuredClone(source));
  const nodes: WorkflowMigrationPlan['nodes'] = graph.nodes
    .filter((node): node is Extract<WorkflowNode, { type: 'domain' }> => node.type === 'domain')
    .map((node) => {
      const consumers = graph.nodes
        .filter((target) =>
          Object.values(target.inputs).some((binding) =>
            binding.kind === 'node'
              ? binding.nodeId === node.id
              : binding.kind === 'branch' &&
                binding.sources.some((source) => source.nodeId === node.id),
          ),
        )
        .map((node) => node.id);
      const empty =
        !node.config.includeInstructions &&
        !node.config.resourceKeys.length &&
        !node.config.capabilityKeys.length &&
        !node.config.mappingIds.length &&
        !Object.keys(node.config.parameters).length &&
        !consumers.length;
      return {
        nodeId: node.id,
        status: empty ? 'REMOVE_EMPTY' : 'REVIEW_REQUIRED',
        consumers,
        steps: empty
          ? ['移除空节点并保留前后依赖连接']
          : [
              '将提示词迁入独立大模型或智能体节点',
              '将地区规则迁为参数提取与条件分支',
              '由 MCP Center 重新确认工具契约与参数映射',
              '有复用需求时封装为固定版本子工作流；保留资源来源和权限检查',
            ],
      };
    });
  let status: WorkflowMigrationPlan['status'] = 'UNCHANGED';
  if (nodes.length) status = 'SAFE';
  if (nodes.some((node) => node.status === 'REVIEW_REQUIRED')) status = 'REVIEW_REQUIRED';
  if (status === 'SAFE')
    for (const removed of nodes) {
      const incoming = graph.edges.filter((edge) => edge.target === removed.nodeId);
      const outgoing = graph.edges.filter((edge) => edge.source === removed.nodeId);
      graph.edges = graph.edges.filter(
        (edge) => edge.source !== removed.nodeId && edge.target !== removed.nodeId,
      );
      for (const before of incoming)
        for (const after of outgoing) {
          const edge = {
            source: before.source,
            target: after.target,
            ...(before.sourceHandle ? { sourceHandle: before.sourceHandle } : {}),
          };
          if (
            !graph.edges.some(
              (existing) =>
                existing.source === edge.source &&
                existing.target === edge.target &&
                existing.sourceHandle === edge.sourceHandle,
            )
          )
            graph.edges.push(edge);
        }
      graph.nodes = graph.nodes.filter((node) => node.id !== removed.nodeId);
    }
  return {
    sourceDigest: workflowDigest(source),
    status,
    nodes,
    ...(status === 'SAFE' ? { definition: graph } : {}),
  };
}
