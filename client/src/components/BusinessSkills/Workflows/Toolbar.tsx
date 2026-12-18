import { Copy, Play, Trash2 } from 'lucide-react';
import { Button } from '@lorehelm/client';
import type { WorkflowNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

export default function Toolbar({
  node,
  removable,
  duplicable,
  onRemove,
  onDuplicate,
  onTest,
}: {
  node: WorkflowNode;
  removable: boolean;
  duplicable: boolean;
  onRemove: () => void;
  onDuplicate?: () => void;
  onTest?: () => void;
}) {
  const localize = useLocalize();
  return (
    <div
      role="toolbar"
      aria-label={localize('com_ui_workflow_node_menu', { 0: node.name })}
      className="rateweave-node-actions"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {onTest && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={localize('com_ui_workflow_run_node', { 0: node.name })}
          title={localize('com_ui_workflow_node_test')}
          onClick={onTest}
        >
          <Play className="size-3.5" aria-hidden="true" />
        </Button>
      )}
      {onDuplicate && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          disabled={!duplicable}
          aria-label={localize('com_ui_workflow_duplicate_node')}
          title={localize('com_ui_workflow_duplicate_node')}
          onClick={onDuplicate}
        >
          <Copy className="size-3.5" aria-hidden="true" />
        </Button>
      )}
      <Button
        type="button"
        size="icon"
        variant="ghost"
        disabled={!removable}
        aria-label={localize('com_ui_workflow_remove_node')}
        title={localize(removable ? 'com_ui_workflow_delete_shortcut' : 'com_ui_rw_required_node')}
        onClick={onRemove}
      >
        <Trash2 className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
}
