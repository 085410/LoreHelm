import { useMemo } from 'react';
import { ControlCombobox } from '@lorehelm/client';
import type { Option } from '~/common';
import { useLocalize } from '~/hooks';

type ModelOption = {
  label: string;
  value: string;
  provider: string;
  model: string;
};

export default function AgentModelSelector({
  provider,
  model,
  providers,
  models,
  onChange,
  popoverClassName,
  portal,
  required = false,
}: {
  provider?: string | null;
  model?: string | null;
  providers: Option[];
  models: Record<string, string[] | undefined>;
  onChange: (provider: string, model: string) => void;
  popoverClassName?: string;
  portal?: boolean;
  required?: boolean;
}) {
  const localize = useLocalize();
  const options = useMemo<ModelOption[]>(() => {
    const modelCounts = new Map<string, number>();
    for (const providerOption of providers) {
      if (typeof providerOption.value !== 'string' || !providerOption.value) {
        continue;
      }
      for (const modelName of models[providerOption.value] ?? []) {
        modelCounts.set(modelName, (modelCounts.get(modelName) ?? 0) + 1);
      }
    }

    return providers.flatMap((providerOption) => {
      const providerValue = providerOption.value;
      if (typeof providerValue !== 'string' || !providerValue) {
        return [];
      }
      return (models[providerValue] ?? []).map((modelName) => ({
        label:
          (modelCounts.get(modelName) ?? 0) > 1
            ? `${modelName} (${providerOption.label ?? providerValue})`
            : modelName,
        value: JSON.stringify([providerValue, modelName]),
        provider: providerValue,
        model: modelName,
      }));
    });
  }, [models, providers]);

  const selectedValue = provider && model ? JSON.stringify([provider, model]) : '';

  return (
    <ControlCombobox
      selectedValue={selectedValue}
      displayValue={model ?? ''}
      selectPlaceholder={localize('com_ui_select_model')}
      searchPlaceholder={localize('com_ui_select_model')}
      emptyMessage={localize('com_ui_agent_no_available_models')}
      setValue={(value) => {
        const selected = options.find((option) => option.value === value);
        if (selected) {
          onChange(selected.provider, selected.model);
        }
      }}
      items={options.map(({ label, value }) => ({ label, value }))}
      popoverClassName={popoverClassName}
      portal={portal}
      required={required}
      ariaLabel={localize('com_ui_model')}
      isCollapsed={false}
      showCarat={true}
    />
  );
}
