import { Blocks, Puzzle } from 'lucide-react';
import { Button, Spinner } from '@lorehelm/client';
import {
  BUILTIN_REPORT_TOOLS,
  isBuiltinReportTool,
  isBuiltinComputationTool,
} from '@lorehelm/data-provider';
import type { WorkflowToolReference } from '@lorehelm/data-provider';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import { useWorkflowToolCatalogQuery } from '~/data-provider';
import PluginIcon from '~/components/ui/brand/PluginIcon';
import Section from '~/components/ui/brand/Section';
import { useLocalize } from '~/hooks';

export default function Builtins({
  value,
  onChange,
  compact = false,
}: {
  value: WorkflowToolReference[];
  onChange: (tools: WorkflowToolReference[]) => void;
  compact?: boolean;
}) {
  const localize = useLocalize();
  const catalog = useWorkflowToolCatalogQuery();
  const tools = (catalog.data?.tools ?? []).filter((tool) => isBuiltinReportTool(tool.ref));
  const enabled = value.some(isBuiltinReportTool);
  const ready =
    tools.length === BUILTIN_REPORT_TOOLS.length &&
    tools.every((tool) => tool.dependency.status === 'READY');
  return (
    <Section
      variant={compact ? 'grouped' : 'card'}
      icon={compact ? Puzzle : Blocks}
      showGroupedIcon={compact}
      title={localize('com_ui_agent_builtin_selection')}
      tone={compact ? 'rose' : 'violet'}
    >
      {catalog.isLoading && <Spinner className="size-5" />}
      {catalog.isError && (
        <Button variant="outline" onClick={() => catalog.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      )}
      <div className={compact ? 'rateweave-choice-grid' : undefined}>
        <label
          className={
            compact
              ? 'rate-plugin-choice rate-plugin-choice-compact'
              : 'rate-plugin-choice resource-card-surface relative isolate overflow-hidden'
          }
          data-selected={enabled}
          data-disabled={!enabled && !ready}
        >
          {!compact && <ResourceCardBackdrop preset="ice" />}
          <input
            type="checkbox"
            className="lorehelm-accent-checkbox relative z-10 mt-1"
            aria-label={localize('com_ui_agent_report_plugin')}
            checked={enabled}
            disabled={!enabled && !ready}
            onChange={(event) => {
              if (event.target.checked && !ready) return;
              onChange([
                ...value.filter((ref) => !isBuiltinReportTool(ref)),
                ...(event.target.checked ? tools.map((tool) => tool.ref) : []),
              ]);
            }}
          />
          <span className={`relative z-10 shrink-0 ${compact ? 'rateweave-plugin-avatar' : ''}`}>
            <PluginIcon operation={compact ? 'word.report' : 'word.visual'} />
          </span>
          <span className="relative z-10 min-w-0">
            <span className="block font-medium">{localize('com_ui_agent_report_plugin')}</span>
            <span
              className={
                compact
                  ? 'mt-1 line-clamp-2 text-xs leading-4 text-text-secondary'
                  : 'mt-1 block text-xs leading-5 text-text-secondary'
              }
              title={compact ? localize('com_ui_agent_report_plugin_description') : undefined}
            >
              {localize('com_ui_agent_report_plugin_description')}
            </span>
            {catalog.isSuccess && !ready && (
              <span className="mt-1 block text-xs text-text-secondary">
                {localize('com_ui_agent_builtin_unavailable')}
              </span>
            )}
          </span>
        </label>
      </div>
      {value
        .filter((ref) => !isBuiltinReportTool(ref) && !isBuiltinComputationTool(ref))
        .map((ref) => (
          <div
            key={`${ref.source}:${ref.resourceId}:${ref.operation}`}
            className="flex items-center justify-between text-xs"
          >
            <span>{localize('com_ui_agent_builtin_unavailable')}</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onChange(value.filter((item) => item !== ref))}
            >
              {localize('com_ui_remove')}
            </Button>
          </div>
        ))}
    </Section>
  );
}
