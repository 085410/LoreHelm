import {
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lorehelm/client';
import type { WorkflowObject, WorkflowValue } from '@lorehelm/data-provider';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useLocalize } from '~/hooks';

export type WaitingField = { name: string; label?: string; schema: WorkflowObject };

/** The schema belongs to the waiting run's snapshot, never the current editable graph. */
export function parseWaitingAnswers(
  fields: string[],
  schemas: WaitingField[] | undefined,
  answers: Record<string, string>,
  fallback: string,
): Record<string, WorkflowValue> {
  return Object.fromEntries(
    fields.map((name) => {
      const schema = schemas?.find((field) => field.name === name)?.schema;
      const text = answers[name] ?? fallback;
      const type = schema?.type;
      let value: WorkflowValue = text;
      if (Array.isArray(schema?.enum) || ['boolean', 'object', 'array'].includes(String(type))) {
        try {
          value = JSON.parse(text);
        } catch {
          throw new Error(`WORKBENCH_WAITING_INPUT_TYPE:${name}:${String(type ?? 'enum')}`);
        }
      } else if (type === 'number' || type === 'integer') {
        value = Number(text);
        if (
          !text.trim() ||
          !Number.isFinite(value) ||
          (type === 'integer' && !Number.isInteger(value))
        )
          throw new Error(`WORKBENCH_WAITING_INPUT_TYPE:${name}:${type}`);
      }
      if (
        (type === 'boolean' && typeof value !== 'boolean') ||
        (type === 'object' &&
          (value === null || typeof value !== 'object' || Array.isArray(value))) ||
        (type === 'array' && !Array.isArray(value))
      )
        throw new Error(`WORKBENCH_WAITING_INPUT_TYPE:${name}:${String(type)}`);
      return [name, value];
    }),
  );
}

export default function WaitingInputs({
  fields,
  schemas,
  answers,
  onChange,
}: {
  fields: string[];
  schemas?: WaitingField[];
  answers: Record<string, string>;
  onChange: (name: string, value: string) => void;
}) {
  const localize = useLocalize();
  return (
    <>
      {fields.map((name) => {
        const field = schemas?.find((field) => field.name === name);
        const schema = field?.schema;
        const type = schema?.type;
        const label = field?.label ?? name;
        const enumeration = Array.isArray(schema?.enum) ? schema.enum : undefined;
        let control;
        if (enumeration || type === 'boolean') {
          const options = enumeration ?? [true, false];
          control = (
            <Select
              value={answers[name] ?? ''}
              onValueChange={(value) => value && onChange(name, value)}
            >
              <SelectTrigger aria-label={label} className="h-8 text-xs">
                <SelectValue placeholder={localize('com_ui_workflow_choose_value')} />
              </SelectTrigger>
              <SelectContent className="rateweave-editor">
                {options.map((value) => (
                  <SelectItem value={JSON.stringify(value)} key={JSON.stringify(value)}>
                    {typeof value === 'string' ? value : JSON.stringify(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        } else if (type === 'object' || type === 'array') {
          control = (
            <AutoResizeTextarea
              aria-label={label}
              className="w-full rounded-md border border-border-light bg-surface-primary p-2 font-mono text-xs"
              rows={3}
              placeholder={type === 'object' ? '{}' : '[]'}
              value={answers[name] ?? ''}
              onChange={(event) => onChange(name, event.target.value)}
            />
          );
        } else {
          control = (
            <Input
              aria-label={label}
              className="h-8 text-xs"
              type={type === 'number' || type === 'integer' ? 'number' : 'text'}
              step={type === 'integer' ? 1 : 'any'}
              value={answers[name] ?? ''}
              onChange={(event) => onChange(name, event.target.value)}
            />
          );
        }
        return (
          <div key={name} className="space-y-1.5 text-xs">
            <span>
              {label}
              {type ? ` · ${String(type)}` : ''}
            </span>
            {control}
          </div>
        );
      })}
    </>
  );
}
