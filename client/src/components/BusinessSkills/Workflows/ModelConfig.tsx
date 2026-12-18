import Required from '~/components/ui/brand/Required';
import type { WorkflowModel, WorkflowValue } from '@lorehelm/data-provider';
import AgentModelSelector from '~/components/SidePanel/Agents/AgentModelSelector';
import { useAgentModelOptions, useLocalize } from '~/hooks';
import JsonValueEditor from './JsonValueEditor';

export default function ModelConfig({
  value,
  onChange,
  onValidityChange,
  help,
  hideLabel = false,
  required = false,
  showParameters = true,
  popoverClassName,
}: {
  value?: WorkflowModel;
  onChange: (model: WorkflowModel) => void;
  onValidityChange?: (invalid: boolean) => void;
  help?: string;
  hideLabel?: boolean;
  required?: boolean;
  showParameters?: boolean;
  popoverClassName?: string;
}) {
  const localize = useLocalize();
  const { models, providers } = useAgentModelOptions();
  const parameters = (next: WorkflowValue | undefined) => {
    if (value && next === undefined) {
      onChange({ ...value, model_parameters: {} });
      return;
    }
    if (value && next !== null && typeof next === 'object' && !Array.isArray(next))
      onChange({ ...value, model_parameters: next ?? {} });
  };
  return (
    <section className="space-y-3">
      <label className="block space-y-1.5 text-xs">
        {!hideLabel && (
          <span className="font-semibold">
            {localize('com_ui_model')}
            {required && <Required />}
          </span>
        )}
        <AgentModelSelector
          provider={value?.provider}
          model={value?.model}
          providers={providers}
          models={models}
          onChange={(provider, model) => onChange({ provider, model, model_parameters: {} })}
          portal
          required={required}
          popoverClassName={popoverClassName}
        />
      </label>
      {!value ? (
        <p className="text-[11px] leading-5 text-text-secondary">
          {help ?? localize('com_ui_workflow_explicit_model')}
        </p>
      ) : null}
      {showParameters && onValidityChange && (
        <details className="rounded-md border border-border-light p-2 text-xs">
          <summary className="cursor-pointer font-medium">
            {localize('com_ui_model_advanced_optional')}
          </summary>
          <div className="mt-3 space-y-3">
            <p className="text-xs leading-5 text-text-secondary">
              {localize('com_ui_model_advanced_help')}
            </p>
            {value ? (
              <JsonValueEditor
                key={`${value?.provider}:${value?.model}`}
                value={value?.model_parameters ?? {}}
                label={localize('com_ui_model_advanced_json')}
                objectOnly
                onValidityChange={onValidityChange}
                onChange={parameters}
              />
            ) : (
              <p className="text-xs text-text-secondary">
                {localize('com_ui_model_advanced_select_first')}
              </p>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
