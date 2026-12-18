import { useState } from 'react';
import { Search } from 'lucide-react';
import { Input, CloseButton } from '@lorehelm/client';
import { WORKFLOW_CORE_NODES } from '@lorehelm/data-provider';
import type { WorkflowNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import { NodeIcon } from './appearance';
import { workflowNodeDragType } from './drag';
export default function Picker({
  disabled,
  onAdd,
  onClose,
  variant = 'rail',
}: {
  disabled: boolean;
  onAdd: (type: WorkflowNode['type'], source?: 'mcp' | 'builtin') => void;
  onClose?: () => void;
  variant?: 'rail' | 'insert';
}) {
  const localize = useLocalize();
  const [search, setSearch] = useState('');
  const nodes = WORKFLOW_CORE_NODES.filter((node) =>
    `${localize(node.title)} ${localize(node.description)}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  return (
    <aside
      className="rateweave-library flex min-h-0 flex-col border border-border-light bg-surface-primary p-3"
      data-variant={variant}
      aria-label={localize('com_ui_workflow_add_node')}
    >
      <div className="rateweave-library-heading mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {localize(variant === 'insert' ? 'com_ui_rw_insert_node' : 'com_ui_workflow_add_node')}
        </h2>
        {onClose && (
          <CloseButton
            className={variant === 'rail' ? 'rateweave-library-close' : undefined}
            aria-label={localize('com_ui_close')}
            onClick={onClose}
          />
        )}
      </div>
      <div className="rateweave-library-search relative mb-3">
        <Search className="absolute left-2 top-2.5 size-4 text-text-secondary" />
        <Input
          className="h-9 pl-8"
          aria-label={localize('com_ui_workflow_search_nodes')}
          placeholder={localize('com_ui_workflow_search_nodes')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div className="rateweave-library-list min-h-0 flex-1 space-y-2 overflow-y-auto" role="list">
        {nodes.map((node) => {
          const source = 'source' in node ? node.source : undefined;
          return (
            <div key={node.title} role="listitem">
              <button
                type="button"
                disabled={
                  disabled ||
                  node.type === 'loop' ||
                  (variant === 'insert' && (node.type === 'entry' || node.type === 'end'))
                }
                data-testid={`workflow-add-${node.type}-${source ?? ''}`}
                draggable={!disabled && node.type !== 'loop' && variant === 'rail'}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'copy';
                  event.dataTransfer.setData(
                    workflowNodeDragType,
                    JSON.stringify({ type: node.type, source }),
                  );
                }}
                className="rateweave-picker-item flex w-full items-center gap-2.5 rounded-lg border border-border-light p-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => {
                  if (node.type !== 'loop') onAdd(node.type, source);
                }}
              >
                <NodeIcon type={node.type} source={source} />
                <span className="rateweave-picker-copy min-w-0">
                  <span className="block text-sm font-medium">{localize(node.title)}</span>
                  <span
                    className="mt-0.5 block truncate text-[11px] text-text-secondary"
                    title={localize(node.description)}
                  >
                    {localize(node.description)}
                  </span>
                </span>
              </button>
            </div>
          );
        })}
        {!nodes.length && (
          <p className="p-3 text-xs text-text-secondary">
            {localize('com_ui_mcp_directory_no_matches')}
          </p>
        )}
      </div>
    </aside>
  );
}
