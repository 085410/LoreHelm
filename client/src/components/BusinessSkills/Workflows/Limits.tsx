import { Input } from '@lorehelm/client';
import type { WorkflowNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

type Limits = Partial<
  Pick<
    Extract<WorkflowNode, { type: 'agent' }>['config'],
    'maxIterations' | 'maxToolCalls' | 'timeoutMs'
  >
>;
const fields = [
  { key: 'maxIterations', label: 'com_ui_workflow_agent_iterations', min: 1, max: 12, value: 6 },
  { key: 'maxToolCalls', label: 'com_ui_workflow_agent_calls', min: 0, max: 32, value: 12 },
  { key: 'timeoutMs', label: 'com_ui_workflow_timeout', min: 100, max: 300000, value: 120000 },
] as const;

export default function Limits({
  value,
  onChange,
}: {
  value: Limits;
  onChange: (value: Limits) => void;
}) {
  const localize = useLocalize();
  return (
    <details className="rounded-lg border border-border-light p-3 text-xs">
      <summary className="cursor-pointer font-semibold">
        {localize('com_ui_workflow_execution_limits')}
      </summary>
      <div className="mt-3 grid grid-cols-2 gap-3">
        {fields.map((field) => (
          <label key={field.key} className="block space-y-1.5">
            <span>{localize(field.label)}</span>
            <Input
              type="number"
              min={field.min}
              max={field.max}
              value={value[field.key] ?? field.value}
              onChange={(event) => onChange({ [field.key]: Number(event.target.value) })}
            />
          </label>
        ))}
      </div>
    </details>
  );
}
