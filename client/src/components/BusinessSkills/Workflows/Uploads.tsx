import { useRef, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import { Button } from '@lorehelm/client';
import type { TFile, WorkflowInputNode } from '@lorehelm/data-provider';
import { useUploadFileMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

type Policy = NonNullable<WorkflowInputNode['config']['attachments']>;
export default function Uploads({
  assistantId,
  policy,
  files,
  onChange,
  disabled,
  onBusy,
  onError,
}: {
  assistantId: string;
  policy: Policy;
  files: TFile[];
  onChange: (files: TFile[]) => void;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onError: (message: string) => void;
}) {
  const localize = useLocalize();
  const upload = useUploadFileMutation();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const accept = [
    ...(policy.kinds.includes('image')
      ? ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
      : []),
    ...(policy.kinds.includes('document')
      ? ['.pdf', '.docx', '.xlsx', '.xls', '.txt', '.csv', '.md', '.odt', '.ods']
      : []),
  ].join(',');
  const select = async (selected: File[]) => {
    if (!selected.length) return;
    if (
      files.length + selected.length > policy.maxFiles ||
      [...files, ...selected].reduce(
        (bytes, file) => bytes + ('size' in file ? file.size : file.bytes),
        0,
      ) > policy.maxBytes
    ) {
      onError(localize('com_ui_workflow_upload_limits'));
      return;
    }
    setBusy(true);
    onBusy(true);
    const current = [...files];
    try {
      for (const file of selected) {
        const form = new FormData();
        form.append('endpoint', 'agents');
        form.append('agent_id', assistantId);
        form.append('message_file', 'true');
        form.append('file_id', crypto.randomUUID());
        form.append('file', file, encodeURIComponent(file.name));
        if (file.type.startsWith('image/')) {
          const image = await createImageBitmap(file);
          form.append('width', String(image.width));
          form.append('height', String(image.height));
          image.close();
        } else form.append('tool_resource', 'context');
        current.push(await upload.mutateAsync(form));
        onChange([...current]);
      }
    } catch {
      onError(localize('com_ui_workflow_upload_failed'));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {files.map((file) => (
            <li
              key={file.file_id}
              className="flex max-w-full items-center gap-1 rounded-md border border-border-light px-2 py-1 text-xs"
            >
              <Paperclip className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{file.filename}</span>
              <button
                type="button"
                className="rounded p-1 hover:bg-surface-hover"
                disabled={disabled || busy}
                aria-label={`${localize('com_ui_remove')} ${file.filename}`}
                onClick={() => onChange(files.filter((item) => item.file_id !== file.file_id))}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={input}
        type="file"
        multiple
        accept={accept}
        hidden
        tabIndex={-1}
        aria-label={localize('com_ui_workflow_upload_files')}
        onChange={(event) => {
          const selected = Array.from(event.target.files ?? []);
          event.target.value = '';
          void select(selected);
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 text-xs"
        disabled={disabled || busy || files.length >= policy.maxFiles}
        onClick={() => input.current?.click()}
      >
        <Paperclip className="size-3.5" />
        {localize(busy ? 'com_ui_workflow_uploading_files' : 'com_ui_workflow_upload_files')}
      </Button>
    </div>
  );
}
