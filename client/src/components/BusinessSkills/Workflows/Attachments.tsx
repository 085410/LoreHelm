import { FileText, Image } from 'lucide-react';
import { Input } from '@lorehelm/client';
import type { WorkflowInputNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

export default function Attachments({
  node,
  onChange,
}: {
  node: WorkflowInputNode;
  onChange: (node: WorkflowInputNode) => void;
}) {
  const localize = useLocalize();
  const value = node.config.attachments ?? {
    enabled: false,
    kinds: ['document', 'image'] as Array<'document' | 'image'>,
    maxFiles: 5,
    maxBytes: 15 * 1024 * 1024,
    maxTextChars: 15000,
    allowFileOnly: true,
  };
  const update = (patch: Partial<typeof value>) =>
    onChange({ ...node, config: { ...node.config, attachments: { ...value, ...patch } } });
  return (
    <section className="space-y-3 rounded-lg border border-border-light p-3">
      <label className="flex items-center gap-2 text-xs font-semibold">
        <input
          type="checkbox"
          className="lorehelm-accent-checkbox"
          checked={value.enabled}
          onChange={(event) => update({ enabled: event.target.checked })}
        />
        {localize('com_ui_workflow_receive_files')}
      </label>
      {value.enabled && (
        <>
          <p className="text-[11px] leading-5 text-text-secondary">
            {localize('com_ui_workflow_receive_files_help')}
          </p>
          <fieldset className="flex flex-wrap gap-3 text-xs">
            {[
              {
                kind: 'document' as const,
                Icon: FileText,
                label: 'com_ui_workflow_documents' as const,
              },
              { kind: 'image' as const, Icon: Image, label: 'com_ui_workflow_images' as const },
            ].map(({ kind, Icon, label }) => (
              <label key={kind} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  className="lorehelm-accent-checkbox"
                  checked={value.kinds.includes(kind)}
                  disabled={value.kinds.length === 1 && value.kinds.includes(kind)}
                  onChange={(event) =>
                    update({
                      kinds: event.target.checked
                        ? [...value.kinds, kind]
                        : value.kinds.filter((item) => item !== kind),
                    })
                  }
                />
                <Icon className="size-3.5" aria-hidden="true" />
                {localize(label)}
              </label>
            ))}
          </fieldset>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <label className="space-y-1.5">
              {localize('com_ui_workflow_files_count')}
              <Input
                type="number"
                min={1}
                max={10}
                value={value.maxFiles}
                className="h-8 text-xs"
                onChange={(event) => update({ maxFiles: Number(event.target.value) })}
              />
            </label>
            <label className="space-y-1.5">
              {localize('com_ui_workflow_files_size')}
              <Input
                type="number"
                min={1}
                max={15}
                value={value.maxBytes / (1024 * 1024)}
                className="h-8 text-xs"
                onChange={(event) => update({ maxBytes: Number(event.target.value) * 1024 * 1024 })}
              />
            </label>
          </div>
          <label className="block space-y-1.5 text-xs">
            {localize('com_ui_workflow_files_chars')}
            <Input
              type="number"
              min={100}
              max={200000}
              value={value.maxTextChars}
              className="h-8 text-xs"
              onChange={(event) => update({ maxTextChars: Number(event.target.value) })}
            />
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              className="lorehelm-accent-checkbox"
              checked={value.allowFileOnly}
              onChange={(event) => update({ allowFileOnly: event.target.checked })}
            />
            {localize('com_ui_workflow_files_only')}
          </label>
          <p className="text-[11px] leading-5 text-text-secondary">
            {localize('com_ui_workflow_files_outputs')}
          </p>
          <code className="block break-all text-[10px]">
            {['files', 'documents_text', 'images'].join(' · ')}
          </code>
        </>
      )}
    </section>
  );
}
