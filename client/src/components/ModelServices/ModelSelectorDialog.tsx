import { useId, useState } from 'react';
import { Check, ListChecks, Search } from 'lucide-react';
import { Button, OGDialog, OGDialogTemplate } from '@lorehelm/client';
import type { TModelCapability, TModelService } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import ModelCapabilities, {
  capabilityLabels,
  capabilityIcons,
  capabilityColors,
} from './Capabilities';
import ProviderAvatar from './Avatar';

type Filter = 'all' | TModelCapability;
const filterLabels: Record<Filter, TranslationKeys> = {
  ...capabilityLabels,
  all: 'com_ui_all',
};
const filters: Filter[] = [
  'all',
  'reasoning',
  'tools',
  'webSearch',
  'vision',
  'audio',
  'video',
  'embedding',
  'rerank',
];

export default function ModelSelectorDialog({
  provider,
  selectedModels,
  search,
  saving,
  onSearchChange,
  onToggle,
  onConfirm,
  onClose,
  onSelectionChange,
}: {
  provider: TModelService | null;
  selectedModels: string[];
  search: string;
  saving: boolean;
  onSearchChange: (value: string) => void;
  onToggle: (model: string, checked: boolean) => void;
  onSelectionChange?: (models: string[]) => void;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const id = useId();
  const [filter, setFilter] = useState<Filter>('all');
  const models = provider
    ? [
        ...new Set([
          ...provider.discoveredModels,
          ...(provider.manualModels ?? []),
          ...provider.enabledModels,
        ]),
      ]
    : [];
  const selectedSet = new Set(selectedModels);
  const needle = search.trim().toLocaleLowerCase();
  const matches = (model: string, selected: Filter) => {
    if (selected === 'all') return true;
    const caps = provider?.modelMetadata?.[model]?.capabilities;
    return caps?.[selected]?.supported === true;
  };
  const counts = new Map(filters.map((key) => [key, 0]));
  const visibleModels: string[] = [];
  for (const model of models) {
    for (const key of filters) {
      if (matches(model, key)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const label = provider?.modelLabels?.[model] || model;
    if (
      matches(model, filter) &&
      (!needle ||
        label.toLocaleLowerCase().includes(needle) ||
        model.toLocaleLowerCase().includes(needle))
    )
      visibleModels.push(model);
  }
  const allSelected =
    visibleModels.length > 0 && visibleModels.every((model) => selectedSet.has(model));
  return (
    <OGDialog open={Boolean(provider)} onOpenChange={(open) => !open && onClose()}>
      <OGDialogTemplate
        title={localize('com_ui_model_service_select_models')}
        className="flex h-[min(85dvh,700px)] max-h-[85dvh] w-[min(94vw,760px)] max-w-[760px] flex-col gap-0 overflow-hidden rounded-2xl bg-surface-primary p-0"
        headerClassName="shrink-0 border-b border-border-light px-6 py-5"
        mainClassName="min-h-0 flex-1 overflow-hidden px-5 py-4"
        footerClassName="shrink-0 border-t border-border-light px-5 py-4"
        showCancelButton={false}
        main={
          <div className="flex h-full min-h-0 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <p className="font-medium">
                {provider?.displayName}
                <span className="ml-2 rounded-full bg-surface-tertiary px-2 py-0.5 text-xs text-text-secondary">
                  {models.length}
                </span>
              </p>
              <span className="text-xs text-text-secondary">
                {localize('com_ui_model_service_selected_count', {
                  0: String(selectedModels.length),
                })}
              </span>
            </div>
            <div className="relative rounded-xl border border-transparent bg-surface-secondary transition-colors focus-within:border-border-medium hover:border-border-light">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-tertiary"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                aria-label={localize('com_ui_model_service_search_models')}
                placeholder={localize('com_ui_model_service_search_models')}
                onChange={(event) => onSearchChange(event.target.value)}
                className="h-11 w-full rounded-xl border-0 bg-transparent pl-10 pr-3 text-sm !outline-none !ring-0 !ring-offset-0 placeholder:text-text-tertiary focus:bg-transparent"
              />
            </div>
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label={localize('com_ui_model_capability_filter')}
            >
              {filters
                .filter(
                  (key) =>
                    ['all', 'reasoning', 'tools', 'webSearch'].includes(key) ||
                    (counts.get(key) ?? 0) > 0,
                )
                .map((key) => {
                  const Icon = key === 'all' ? null : capabilityIcons[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={filter === key}
                      onClick={() => setFilter(key)}
                      className={cn(
                        'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary',
                        filter === key
                          ? 'bg-surface-tertiary font-semibold text-text-primary'
                          : 'text-text-secondary hover:bg-surface-hover',
                      )}
                    >
                      {Icon && key !== 'all' ? (
                        <span
                          className={cn(
                            'flex size-5 items-center justify-center rounded-md',
                            capabilityColors[key],
                          )}
                        >
                          <Icon className="size-3.5" aria-hidden="true" />
                        </span>
                      ) : null}
                      {localize(filterLabels[key])}
                      <span className="text-[10px] text-text-tertiary">{counts.get(key)}</span>
                    </button>
                  );
                })}
            </div>
            {onSelectionChange ? (
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={saving || !visibleModels.length}
                  className="h-8 gap-1.5 rounded-lg px-2 text-xs"
                  onClick={() =>
                    onSelectionChange(
                      allSelected
                        ? selectedModels.filter((model) => !visibleModels.includes(model))
                        : [...new Set([...selectedModels, ...visibleModels])],
                    )
                  }
                >
                  <ListChecks className="size-3.5" aria-hidden="true" />
                  {localize(
                    allSelected ? 'com_ui_model_deselect_visible' : 'com_ui_model_select_visible',
                  )}
                </Button>
              </div>
            ) : null}
            <div
              data-testid="model-service-picker-list"
              className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain"
            >
              {visibleModels.length ? (
                visibleModels.map((model, index) => {
                  const label = provider?.modelLabels?.[model] || model;
                  const selected = selectedSet.has(model);
                  const checkboxId = `${id}-${index}`;
                  return (
                    <div
                      key={model}
                      className={cn(
                        'flex min-h-14 flex-wrap items-center gap-3 rounded-xl px-3 py-2.5 transition-colors sm:flex-nowrap',
                        selected ? 'bg-emerald-500/5' : 'hover:bg-surface-hover',
                      )}
                    >
                      <label
                        htmlFor={checkboxId}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"
                      >
                        {provider ? (
                          <ProviderAvatar
                            providerId={provider.providerId}
                            iconURL={provider.iconURL}
                          />
                        ) : null}
                        <span className="min-w-0">
                          <span className="block break-all text-sm font-medium">{label}</span>
                          {label !== model ? (
                            <span className="block break-all font-mono text-xs text-text-tertiary">
                              {model}
                            </span>
                          ) : null}
                        </span>
                      </label>
                      <ModelCapabilities metadata={provider?.modelMetadata?.[model]} />
                      <span className="relative flex size-6 shrink-0 items-center justify-center">
                        <input
                          id={checkboxId}
                          type="checkbox"
                          checked={selected}
                          disabled={saving}
                          onChange={(event) => onToggle(model, event.target.checked)}
                          className="peer absolute inset-0 cursor-pointer opacity-0"
                        />
                        <span className="pointer-events-none flex size-5 items-center justify-center rounded-md border border-border-medium text-transparent peer-checked:border-emerald-600 peer-checked:bg-emerald-600 peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-ring-primary">
                          <Check className="size-3.5" aria-hidden="true" />
                        </span>
                      </span>
                    </div>
                  );
                })
              ) : (
                <p className="px-4 py-10 text-center text-sm text-text-secondary">
                  {localize(
                    models.length
                      ? 'com_ui_model_service_no_matching_models'
                      : 'com_ui_model_service_no_models',
                  )}
                </p>
              )}
            </div>
          </div>
        }
        buttons={
          <div className="flex justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              className="h-10 rounded-xl px-5"
              disabled={saving}
              onClick={onClose}
            >
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="button"
              variant="submit"
              className="h-10 rounded-xl px-5"
              disabled={saving}
              onClick={onConfirm}
            >
              {localize('com_ui_confirm')}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}
