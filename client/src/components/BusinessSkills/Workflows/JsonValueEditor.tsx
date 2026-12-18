import { useEffect, useRef, useState } from 'react';
import type { WorkflowValue } from '@lorehelm/data-provider';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useLocalize } from '~/hooks';

export default function JsonValueEditor({
  value,
  onChange,
  onValidityChange,
  label,
  objectOnly = false,
  arrayOnly = false,
}: {
  value: WorkflowValue | undefined;
  onChange: (value: WorkflowValue | undefined) => void;
  onValidityChange: (invalid: boolean) => void;
  label: string;
  objectOnly?: boolean;
  arrayOnly?: boolean;
}) {
  const localize = useLocalize();
  const [text, setText] = useState(value === undefined ? '' : JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  const serialized = JSON.stringify(value);
  const previous = useRef<string | undefined>(serialized);
  useEffect(() => {
    if (serialized === previous.current) return;
    previous.current = serialized;
    setText(value === undefined ? '' : JSON.stringify(value, null, 2));
    setInvalid(false);
    onValidityChange(false);
  }, [serialized, value, onValidityChange]);
  return (
    <label className="block space-y-1.5 text-xs">
      <span>{label}</span>
      <AutoResizeTextarea
        className="w-full rounded-md border border-border-light bg-surface-primary p-2 font-mono text-xs"
        aria-label={label}
        aria-invalid={invalid}
        rows={3}
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          try {
            if (!next.trim()) {
              setInvalid(false);
              onValidityChange(false);
              previous.current = undefined;
              onChange(undefined);
              return;
            }
            const parsed: WorkflowValue = JSON.parse(next);
            if (objectOnly && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)))
              throw new Error('OBJECT_REQUIRED');
            if (arrayOnly && !Array.isArray(parsed)) throw new Error('ARRAY_REQUIRED');
            setInvalid(false);
            onValidityChange(false);
            previous.current = JSON.stringify(parsed);
            onChange(parsed);
          } catch {
            setInvalid(true);
            onValidityChange(true);
          }
        }}
      />
      {invalid ? (
        <span role="alert" className="text-text-error block text-xs">
          {localize('com_ui_workflow_json_invalid')}
        </span>
      ) : null}
    </label>
  );
}
