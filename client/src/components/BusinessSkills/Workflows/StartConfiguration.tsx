import type { WorkflowNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';

type EntryNode = Extract<WorkflowNode, { type: 'entry' }>;
export default function StartConfiguration({
  node,
  onChange,
}: {
  node: EntryNode;
  onChange: (node: EntryNode) => void;
}) {
  const localize = useLocalize();
  return (
    <section className="space-y-3 rounded-lg border border-border-light p-3">
      <label className="block space-y-2 text-xs">
        <span className="font-semibold">{localize('com_ui_agents_greeting')}</span>
        <AutoResizeTextarea
          rows={4}
          maxAutoHeight={180}
          maxLength={10000}
          value={node.config.greeting ?? ''}
          aria-label={localize('com_ui_agents_greeting')}
          placeholder={localize('com_ui_application_greeting_example')}
          className="w-full rounded-lg border border-border-light bg-surface-primary p-2 text-xs leading-5"
          onChange={(e) =>
            onChange({ ...node, config: { ...node.config, greeting: e.target.value } })
          }
        />
      </label>
      <p className="text-[11px] leading-5 text-text-secondary">
        {localize('com_ui_application_greeting_help')}
      </p>
      <label className="block space-y-2 text-xs">
        <span>{localize('com_ui_agents_suggestions')}</span>
        <AutoResizeTextarea
          rows={2}
          maxAutoHeight={112}
          value={(node.config.conversationStarters ?? []).join('\n')}
          className="w-full rounded-lg border border-border-light bg-surface-primary p-2 text-xs leading-5"
          onChange={(e) =>
            onChange({
              ...node,
              config: {
                ...node.config,
                conversationStarters: e.target.value.split('\n').slice(0, 8),
              },
            })
          }
        />
      </label>
    </section>
  );
}
