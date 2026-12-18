import { useEffect, useId, useRef, useState } from 'react';
import { Cpu, Info, RotateCcw, ChevronDown, CircleHelp, RefreshCw } from 'lucide-react';
import {
  Button,
  OGDialog,
  OGDialogTemplate,
  Spinner,
  Select,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectItem,
} from '@lorehelm/client';
import { modelServiceModelSettingsSchema } from '@lorehelm/data-provider';
import type { FormEvent } from 'react';
import type {
  TModelServiceModelSettings,
  TModelMetadata,
  TModelRuntimeCapabilities,
} from '@lorehelm/data-provider';
import type { CompatibilityDraft } from './Compatibility';
import ModelCompatibility from './Compatibility';
import { metadataSourceLabels } from './metadata';
import useModelServiceLocalize from './localize';
import ModelSettingsHelp, { modelSettingsHelp } from './Help';

const fields = [
  'contextWindow',
  'maxInputTokens',
  'maxOutputTokens',
  'outputTokenLimit',
] as const satisfies ReadonlyArray<keyof TModelServiceModelSettings>;

const helpButtonClass =
  'inline-flex size-6 shrink-0 items-center justify-center rounded-full text-text-tertiary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary disabled:opacity-50';

const inputClass =
  'h-11 w-full rounded-xl border border-border-light bg-surface-primary px-3.5 text-sm text-text-primary shadow-sm transition-colors placeholder:text-text-tertiary hover:border-border-medium focus:border-border-heavy focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';

export default function ModelSettingsDialog({
  model,
  settings,
  onClose,
  onSave,
  metadata,
  capabilities,
  onRefresh,
  refreshFailed = false,
}: {
  model: string;
  settings?: TModelServiceModelSettings;
  onClose: () => void;
  onSave: (settings: TModelServiceModelSettings) => Promise<void>;
  metadata?: TModelMetadata;
  capabilities?: TModelRuntimeCapabilities;
  onRefresh?: () => Promise<TModelMetadata | undefined>;
  refreshFailed?: boolean;
}) {
  const localize = useModelServiceLocalize();
  const parameterId = useId();
  const helpTrigger = useRef<HTMLButtonElement | null>(null);
  const [helpTopic, setHelpTopic] = useState<keyof typeof modelSettingsHelp | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [parameter, setParameter] = useState('');
  const [nativeWebSearch, setNativeWebSearch] = useState(false);
  const [searchProtocol, setSearchProtocol] =
    useState<TModelServiceModelSettings['nativeSearchProtocol']>('auto');
  const [compatibility, setCompatibility] = useState<CompatibilityDraft>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [details, setDetails] = useState(metadata);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(refreshFailed);
  const loadedSettings = useRef('');
  useEffect(() => {
    setRefreshError(refreshFailed);
  }, [refreshFailed]);
  const mounted = useRef(true);
  useEffect(() => {
    setDetails(metadata);
  }, [metadata]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = async () => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    setRefreshError(false);
    try {
      const updated = await onRefresh();
      if (mounted.current) setDetails(updated);
    } catch {
      if (mounted.current) setRefreshError(true);
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  };
  useEffect(() => {
    const snapshot = JSON.stringify(settings ?? {});
    if (snapshot === loadedSettings.current) return;
    loadedSettings.current = snapshot;
    setValues(Object.fromEntries(fields.map((key) => [key, String(settings?.[key] ?? '')])));
    setParameter(settings?.outputTokenParameter ?? '');
    setNativeWebSearch(settings?.nativeWebSearch ?? false);
    setSearchProtocol(settings?.nativeSearchProtocol ?? 'auto');
    setCompatibility({
      capabilityOverrides: settings?.capabilityOverrides,
      modelIdentity: settings?.modelIdentity,
      requestProtocol: settings?.requestProtocol,
      reasoningReplay: settings?.reasoningReplay,
    });
  }, [settings]);

  const automaticWebSearch = details?.capabilities.webSearch;
  const authoritativeWebSearchNegative =
    automaticWebSearch?.supported === false &&
    ['API', 'PROFILE'].includes(automaticWebSearch.source);
  const webSearchSupported =
    !authoritativeWebSearchNegative &&
    (compatibility.capabilityOverrides?.webSearch ?? automaticWebSearch?.supported) === true;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const nativeSettings: Partial<TModelServiceModelSettings> = {};
    if (nativeWebSearch || settings?.nativeWebSearch !== undefined)
      nativeSettings.nativeWebSearch = nativeWebSearch;
    const parsed = modelServiceModelSettingsSchema.safeParse({
      ...Object.fromEntries(
        fields.flatMap((key) => {
          const value = values[key]?.trim();
          return value ? [[key, /^\d+$/.test(value) ? Number(value) : NaN]] : [];
        }),
      ),
      ...(parameter ? { outputTokenParameter: parameter } : {}),
      ...nativeSettings,
      ...(searchProtocol !== 'auto' ? { nativeSearchProtocol: searchProtocol } : {}),
      ...(Object.keys(compatibility.capabilityOverrides ?? {}).length
        ? { capabilityOverrides: compatibility.capabilityOverrides }
        : {}),
      ...(compatibility.modelIdentity?.trim()
        ? { modelIdentity: compatibility.modelIdentity.trim() }
        : {}),
      ...(compatibility.requestProtocol && compatibility.requestProtocol !== 'auto'
        ? { requestProtocol: compatibility.requestProtocol }
        : {}),
      ...(compatibility.reasoningReplay && compatibility.reasoningReplay !== 'auto'
        ? { reasoningReplay: compatibility.reasoningReplay }
        : {}),
    });
    if (!parsed.success) {
      setError(localize('com_ui_model_service_settings_invalid'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(parsed.data);
      onClose();
    } catch {
      setError(localize('com_ui_model_service_save_error'));
    } finally {
      setSaving(false);
    }
  };

  const helpButton = (topic: keyof typeof modelSettingsHelp) => (
    <button
      type="button"
      aria-label={localize('com_ui_model_service_help_open', {
        term: localize(modelSettingsHelp[topic].title),
      })}
      aria-haspopup="dialog"
      className={helpButtonClass}
      disabled={saving}
      onClick={(event) => {
        helpTrigger.current = event.currentTarget;
        setHelpTopic(topic);
      }}
    >
      <CircleHelp className="size-4" aria-hidden="true" />
    </button>
  );

  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <OGDialogTemplate
        title={localize('com_ui_model_service_configuration_title')}
        className="flex max-h-[90dvh] w-[min(94vw,620px)] max-w-xl flex-col gap-0 overflow-hidden rounded-2xl bg-surface-primary p-0"
        headerClassName="shrink-0 border-b border-border-light px-6 py-5"
        mainClassName="min-h-0 flex-1 overflow-y-auto px-6 py-5"
        footerClassName="shrink-0 border-t border-border-light bg-surface-secondary px-6 py-4"
        showCancelButton={false}
        main={
          <form
            id="model-service-settings"
            className="space-y-6"
            onSubmit={(event) => void save(event)}
          >
            <div
              className="flex min-w-0 items-center gap-3 rounded-xl border border-border-light bg-surface-secondary px-3.5 py-3"
              aria-label={localize('com_ui_model')}
              title={model}
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-primary text-text-secondary shadow-sm">
                <Cpu className="size-4" aria-hidden="true" />
              </span>
              <span className="min-w-0 truncate font-mono text-sm font-medium tracking-wide">
                {model}
              </span>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs leading-5 text-text-secondary">
                  {localize('com_ui_model_capacity_auto_help')}
                </p>
                {onRefresh ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 shrink-0 gap-1.5 rounded-lg px-2 text-xs"
                    disabled={refreshing || saving}
                    onClick={() => void refresh()}
                  >
                    <RefreshCw
                      className={refreshing ? 'size-3.5 animate-spin' : 'size-3.5'}
                      aria-hidden="true"
                    />
                    {localize('com_ui_model_metadata_refresh')}
                  </Button>
                ) : null}
              </div>
              {details?.checkedAt ? (
                <p className="text-xs text-text-tertiary">
                  {localize('com_ui_model_metadata_checked', {
                    time: new Date(details.checkedAt).toLocaleString(),
                  })}
                </p>
              ) : null}
              {refreshError ? (
                <p role="status" className="text-xs text-text-destructive">
                  {localize('com_ui_model_metadata_refresh_failed')}
                </p>
              ) : null}
            </div>
            <section className="space-y-3 rounded-xl bg-surface-secondary p-4">
              <label className="flex items-center justify-between gap-4 text-sm font-semibold">
                {localize('com_ui_native_search_default')}
                <button
                  type="button"
                  role="switch"
                  aria-label={localize('com_ui_native_search_default')}
                  aria-checked={nativeWebSearch}
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary disabled:opacity-40 ${nativeWebSearch ? 'bg-surface-submit' : 'bg-switch-unchecked'}`}
                  disabled={
                    saving ||
                    !webSearchSupported ||
                    (!capabilities?.nativeSearch && searchProtocol === 'auto')
                  }
                  onClick={() => setNativeWebSearch(!nativeWebSearch)}
                >
                  <span
                    className={`absolute top-0.5 size-4 rounded-full bg-white shadow-sm transition-transform ${nativeWebSearch ? 'left-0.5 translate-x-4' : 'left-0.5'}`}
                  />
                </button>
              </label>
              <p className="text-xs leading-5 text-text-secondary">
                {localize(
                  webSearchSupported
                    ? 'com_ui_native_search_help'
                    : 'com_ui_native_search_unconfirmed',
                )}
              </p>
              {webSearchSupported &&
                (!capabilities?.nativeSearch || settings?.nativeSearchProtocol) && (
                  <div className="space-y-2">
                    <label
                      htmlFor={`${parameterId}-search`}
                      className="text-xs text-text-secondary"
                    >
                      {localize('com_ui_native_search_protocol')}
                    </label>
                    <Select
                      value={searchProtocol}
                      onValueChange={(value) =>
                        setSearchProtocol(
                          value as TModelServiceModelSettings['nativeSearchProtocol'],
                        )
                      }
                    >
                      <SelectTrigger
                        id={`${parameterId}-search`}
                        className="h-10 rounded-xl border-border-light bg-surface-primary text-sm"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="rounded-xl border-border-light bg-surface-primary">
                        {['auto', 'responses', 'bailian', 'zhipu', 'ark', 'openrouter'].map(
                          (protocol) => (
                            <SelectItem key={protocol} value={protocol}>
                              {localize(
                                `com_ui_native_protocol_${protocol}` as Parameters<
                                  typeof localize
                                >[0],
                              )}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                    {!capabilities?.nativeSearch && searchProtocol === 'auto' && (
                      <p className="text-xs text-text-secondary">
                        {localize('com_ui_native_search_choose_protocol')}
                      </p>
                    )}
                  </div>
                )}
            </section>
            <div className="grid grid-cols-1 gap-x-5 gap-y-5 sm:grid-cols-2">
              {fields.map((key) => {
                const automatic = key === 'outputTokenLimit' ? undefined : details?.capacities[key];
                const manual = /^\d+$/.test(values[key] ?? '') ? Number(values[key]) : undefined;
                const effective = manual && automatic ? Math.min(manual, automatic.value) : manual;
                return (
                  <div key={key} className="space-y-2 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={`${parameterId}-${key}`}
                        className="text-[13px] font-medium text-text-secondary"
                      >
                        {localize(modelSettingsHelp[key].title)}
                      </label>
                      {helpButton(key)}
                    </div>
                    <input
                      id={`${parameterId}-${key}`}
                      name={key}
                      inputMode="numeric"
                      autoComplete="off"
                      value={values[key] ?? ''}
                      disabled={saving}
                      placeholder={
                        automatic
                          ? String(automatic.value)
                          : localize('com_ui_model_service_settings_inherit')
                      }
                      className={inputClass}
                      onChange={(event) => {
                        setValues((current) => ({ ...current, [key]: event.target.value }));
                        setError('');
                      }}
                    />
                    {key !== 'outputTokenLimit' ? (
                      <div className="space-y-1 text-xs leading-5 text-text-tertiary">
                        <p>
                          {automatic
                            ? localize('com_ui_model_capacity_detected', {
                                value: automatic.value.toLocaleString(),
                                source: localize(metadataSourceLabels[automatic.source]),
                              })
                            : localize('com_ui_model_capacity_unconfirmed')}
                        </p>
                        {automatic?.reference ? (
                          <a
                            href={automatic.reference}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline underline-offset-2"
                          >
                            {localize('com_ui_model_metadata_reference')}
                          </a>
                        ) : null}
                        {effective && Number.isSafeInteger(effective) ? (
                          <p className="text-text-secondary">
                            {localize('com_ui_model_capacity_effective', {
                              value: effective.toLocaleString(),
                            })}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={parameterId}
                  className="text-[13px] font-medium text-text-secondary"
                >
                  {localize('com_ui_model_service_output_parameter')}
                </label>
                {helpButton('outputTokenParameter')}
              </div>
              <Select
                value={parameter || 'automatic'}
                disabled={saving}
                onValueChange={(value) => {
                  setParameter(value === 'automatic' ? '' : value);
                  setError('');
                }}
              >
                <SelectTrigger id={parameterId} className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="model-settings-select-content z-[1000] max-w-[calc(100vw-2rem)] rounded-xl border-border-light bg-surface-primary p-1 text-text-primary shadow-xl">
                  <SelectItem value="automatic">
                    {localize('com_ui_model_service_output_auto')}
                  </SelectItem>
                  <SelectItem value="max_tokens">
                    {localize('com_ui_model_service_output_answer')}
                  </SelectItem>
                  <SelectItem value="max_completion_tokens">
                    {localize('com_ui_model_service_output_total')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <ModelCompatibility
              draft={compatibility}
              metadata={details}
              disabled={saving}
              onChange={(draft) => {
                setCompatibility(draft);
                if (draft.capabilityOverrides?.webSearch === false) setNativeWebSearch(false);
                setError('');
              }}
            />
            <details className="group rounded-xl border border-border-light bg-surface-secondary text-xs text-text-secondary">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-3 [&::-webkit-details-marker]:hidden">
                <Info className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{localize('com_ui_more_info')}</span>
                <ChevronDown
                  className="ml-auto size-3.5 transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <p className="border-t border-border-light px-3.5 py-3 leading-6">
                {localize('com_ui_model_service_settings_limits_help')}
              </p>
            </details>
            {error ? (
              <p
                role="alert"
                className="bg-surface-destructive/10 rounded-lg px-3 py-2 text-sm text-text-destructive"
              >
                {error}
              </p>
            ) : null}
          </form>
        }
        buttons={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="outline"
              className="h-10 gap-2 rounded-xl px-3.5"
              disabled={saving}
              onClick={() => {
                setValues({});
                setParameter('');
                setNativeWebSearch(false);
                setSearchProtocol('auto');
                setCompatibility({});
                setError('');
              }}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              {localize('com_ui_model_service_settings_reset')}
            </Button>
            <div className="ml-auto flex gap-2.5">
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
                type="submit"
                form="model-service-settings"
                variant="submit"
                className="h-10 min-w-20 rounded-xl px-5 shadow-sm"
                disabled={saving}
              >
                {saving ? <Spinner className="size-4" /> : null}
                {localize('com_ui_save')}
              </Button>
            </div>
          </div>
        }
      />
      {helpTopic ? (
        <ModelSettingsHelp
          topic={helpTopic}
          triggerRef={helpTrigger}
          onClose={() => setHelpTopic(null)}
        />
      ) : null}
    </OGDialog>
  );
}
