import { WORKFLOW_CORE_NODES } from '@lorehelm/data-provider';

export const workflowNodeDragType = 'application/x-rateweave-node';

export function draggedWorkflowNode(raw: string) {
  try {
    const value: { type?: string; source?: string } | null = JSON.parse(raw);
    if (!value || typeof value !== 'object') return undefined;
    const node = WORKFLOW_CORE_NODES.find(
      (item) =>
        item.type !== 'loop' &&
        item.type === value.type &&
        ('source' in item ? item.source : undefined) === value.source,
    );
    if (!node || node.type === 'loop') return undefined;
    return { type: node.type, source: 'source' in node ? node.source : undefined };
  } catch {
    return undefined;
  }
}
