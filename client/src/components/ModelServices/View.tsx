import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import {
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  ServerOff,
  Settings2,
  Trash2,
} from 'lucide-react';
import {
  Button,
  OGDialog,
  OGDialogTemplate,
  Spinner,
  TooltipAnchor,
  useToastContext,
} from '@lorehelm/client';
import type {
  TModelService,
  TModelServiceProviderId,
  TModelServiceSettings,
} from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';
import EnableSwitch from '~/components/ui/EnableSwitch';
import StatusDot from '~/components/ui/StatusDot';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import {
  useDeleteModelServiceMutation,
  useDiscoverModelServiceMutation,
  useModelServicesQuery,
  useRevealModelServiceApiKeyMutation,
  useTestModelServiceMutation,
  useUpdateModelServiceMutation,
} from '~/data-provider';
import { cn } from '~/utils';
import { isCustomModelServiceProviderId } from '~/utils/modelServiceProvider';
import AddManualModelDialog from './Manual';
import ModelSelectorDialog from './ModelSelectorDialog';
import { isModelServiceAvailable } from './availability';
import ModelSettingsDialog from './Settings';
import ModelCapabilities from './Capabilities';
import ProviderAvatar from './Avatar';
import useModelServiceLocalize from './localize';

type FormState = {
  modelSettings: TModelServiceSettings;
  enabled: boolean;
  baseURL: string;
  apiKey: string;
  displayName: string;
  enabledModels: string[];
};

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

const AUTOSAVE_DELAY_MS = 700;

function createForm(provider: TModelService): FormState {
  return {
    modelSettings: provider.modelSettings ?? {},
    enabled: provider.enabled,
    baseURL: provider.baseURL,
    apiKey: '',
    displayName: provider.displayName,
    enabledModels: provider.enabledModels,
  };
}

function getApiError(error: unknown, fallback: string): string {
  const message = (error as { response?: { data?: { message?: unknown } } })?.response?.data
    ?.message;
  return typeof message === 'string' ? message : fallback;
}

function getSaveStatusKey(status: SaveStatus): TranslationKeys {
  if (status === 'saving') {
    return 'com_ui_saving';
  }
  if (status === 'saved') {
    return 'com_ui_saved';
  }
  return 'com_ui_model_service_save_error';
}

export default function ModelServicesView() {
  const localize = useLocalize();
  const localizeModelService = useModelServiceLocalize();
  const { showToast } = useToastContext();
  const providersQuery = useModelServicesQuery();
  const updateProvider = useUpdateModelServiceMutation();
  const deleteProvider = useDeleteModelServiceMutation();
  const testProvider = useTestModelServiceMutation();
  const discoverModels = useDiscoverModelServiceMutation();
  const revealApiKey = useRevealModelServiceApiKeyMutation();
  const providers = useMemo(() => providersQuery.data ?? [], [providersQuery.data]);
  const providersRef = useRef(providers);
  const [selectedId, setSelectedId] = useState<TModelServiceProviderId>('alibaba-bailian');
  const [manualOpen, setManualOpen] = useState(false);
  const [settingsModel, setSettingsModel] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [keyEdited, setKeyEdited] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [pickerProvider, setPickerProvider] = useState<TModelService | null>(null);
  const [pickerSelection, setPickerSelection] = useState<string[]>([]);
  const selected = useMemo(
    () => providers.find((provider) => provider.providerId === selectedId),
    [providers, selectedId],
  );
  const selectedProviderId = selected?.providerId;
  const [form, setForm] = useState<FormState | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const formRef = useRef<FormState | null>(null);
  const selectedIdRef = useRef(selectedId);
  const draftVersionRef = useRef(0);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSavesRef = useRef(new Map<string, Promise<TModelService>>());
  const lastPersistedSaveRef = useRef<{ key: string; provider: TModelService } | null>(null);
  const isDraftDirtyRef = useRef(false);
  const autosaveTimerRef = useRef<number | null>(null);
  const savedStatusTimerRef = useRef<number | null>(null);
  const revealRequestRef = useRef(0);
  const keyRegionActiveRef = useRef(false);
  const keyRegionRef = useRef<HTMLDivElement>(null);
  const keyEditedRef = useRef(false);

  const hideApiKey = useCallback(() => {
    keyRegionActiveRef.current = false;
    revealRequestRef.current += 1;
    setShowKey(false);
  }, []);

  const clearAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current != null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  const updateDraft = useCallback((next: FormState): number => {
    formRef.current = next;
    draftVersionRef.current += 1;
    isDraftDirtyRef.current = true;
    setForm(next);
    setSaveStatus('idle');
    return draftVersionRef.current;
  }, []);

  const loadPersistedDraft = useCallback((next: FormState) => {
    formRef.current = next;
    draftVersionRef.current += 1;
    isDraftDirtyRef.current = false;
    setForm(next);
    setSaveStatus('idle');
  }, []);

  const persistDraft = useCallback(
    (
      providerId: TModelServiceProviderId,
      draft: FormState,
      draftVersion: number,
      saveKeyEdit = false,
    ) => {
      const saveKey = `${providerId}:${draftVersion}:${saveKeyEdit}`;
      const pendingSave = pendingSavesRef.current.get(saveKey);
      if (pendingSave) {
        return pendingSave;
      }
      if (lastPersistedSaveRef.current?.key === saveKey) {
        return Promise.resolve(lastPersistedSaveRef.current.provider);
      }
      const snapshot = {
        providerId,
        draft: { ...draft, enabledModels: [...draft.enabledModels] },
        draftVersion,
      };
      const run = async () => {
        if (
          selectedIdRef.current === snapshot.providerId &&
          draftVersionRef.current === snapshot.draftVersion
        ) {
          setSaveStatus('saving');
        }
        let saved: TModelService;
        try {
          saved = await updateProvider.mutateAsync({
            providerId: snapshot.providerId,
            data: {
              enabled: snapshot.draft.enabled,
              baseURL: snapshot.draft.baseURL,
              enabledModels: snapshot.draft.enabledModels,
              modelSettings: snapshot.draft.modelSettings,
              ...(isCustomModelServiceProviderId(snapshot.providerId)
                ? { displayName: snapshot.draft.displayName }
                : {}),
              ...(saveKeyEdit ? { apiKey: snapshot.draft.apiKey.trim() } : {}),
            },
          });
        } catch (error) {
          if (
            selectedIdRef.current === snapshot.providerId &&
            draftVersionRef.current === snapshot.draftVersion
          ) {
            setSaveStatus('error');
            showToast({
              status: 'error',
              message: getApiError(error, localize('com_ui_model_service_save_error')),
            });
          }
          throw error;
        }

        lastPersistedSaveRef.current = { key: saveKey, provider: saved };

        if (
          selectedIdRef.current !== snapshot.providerId ||
          draftVersionRef.current !== snapshot.draftVersion
        ) {
          return saved;
        }

        isDraftDirtyRef.current = false;

        if (saveKeyEdit) {
          keyEditedRef.current = false;
          setKeyEdited(false);
          revealRequestRef.current += 1;
          setRevealedKey(
            keyRegionActiveRef.current && selectedIdRef.current === snapshot.providerId
              ? snapshot.draft.apiKey.trim() || null
              : null,
          );
          const current = formRef.current;
          if (current) {
            const next = { ...current, apiKey: '', enabled: saved.enabled };
            formRef.current = next;
            setForm(next);
          }
        }
        setSaveStatus('saved');
        if (savedStatusTimerRef.current != null) {
          window.clearTimeout(savedStatusTimerRef.current);
        }
        savedStatusTimerRef.current = window.setTimeout(() => {
          setSaveStatus((current) => (current === 'saved' ? 'idle' : current));
        }, 1600);
        return saved;
      };
      const task = saveQueueRef.current.then(run, run);
      saveQueueRef.current = task.then(
        () => undefined,
        () => undefined,
      );
      pendingSavesRef.current.set(saveKey, task);
      void task.then(
        () => pendingSavesRef.current.delete(saveKey),
        () => pendingSavesRef.current.delete(saveKey),
      );
      return task;
    },
    [localize, showToast, updateProvider],
  );

  const scheduleTextAutosave = useCallback(
    (providerId: TModelServiceProviderId, draft: FormState, draftVersion: number) => {
      clearAutosaveTimer();
      autosaveTimerRef.current = window.setTimeout(() => {
        autosaveTimerRef.current = null;
        void persistDraft(providerId, draft, draftVersion).catch(() => undefined);
      }, AUTOSAVE_DELAY_MS);
    },
    [clearAutosaveTimer, persistDraft],
  );

  const flushDraft = useCallback(
    async (includeKey = true) => {
      clearAutosaveTimer();
      const draft = formRef.current;
      const saveKeyEdit = keyEditedRef.current;
      if (!draft || (saveKeyEdit && !includeKey)) return;
      if (!isDraftDirtyRef.current && !saveKeyEdit) {
        return lastPersistedSaveRef.current?.provider.providerId === selectedIdRef.current
          ? lastPersistedSaveRef.current.provider
          : undefined;
      }
      return persistDraft(
        selectedIdRef.current,
        saveKeyEdit && !draft.apiKey.trim() ? { ...draft, enabled: false } : draft,
        draftVersionRef.current,
        saveKeyEdit,
      );
    },
    [clearAutosaveTimer, persistDraft],
  );

  useEffect(() => {
    const saveOnOutsideClick = (event: MouseEvent) => {
      if (
        keyEditedRef.current &&
        keyRegionRef.current &&
        !keyRegionRef.current.contains(event.target as Node)
      ) {
        queueMicrotask(() => void flushDraft().catch(() => undefined));
      }
    };
    document.addEventListener('click', saveOnOutsideClick, true);
    return () => document.removeEventListener('click', saveOnOutsideClick, true);
  }, [flushDraft]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    providersRef.current = providers;
    lastPersistedSaveRef.current = null;
    if (!providers.some((provider) => provider.providerId === selectedIdRef.current)) {
      setSelectedId(providers[0]?.providerId ?? 'alibaba-bailian');
    }
  }, [providers]);

  useEffect(() => {
    const currentProvider = providersRef.current.find(
      (provider) => provider.providerId === selectedId,
    );
    if (!currentProvider) {
      return;
    }
    clearAutosaveTimer();
    lastPersistedSaveRef.current = null;
    loadPersistedDraft(createForm(currentProvider));
    keyEditedRef.current = false;
    setKeyEdited(false);
    keyRegionActiveRef.current = false;
    revealRequestRef.current += 1;
    setShowKey(false);
    setRevealedKey(null);
    setModelQuery('');
    setSettingsModel(null);
    setPickerProvider(null);
  }, [clearAutosaveTimer, loadPersistedDraft, selectedId, selectedProviderId]);

  useEffect(
    () => () => {
      clearAutosaveTimer();
      if (savedStatusTimerRef.current != null) {
        window.clearTimeout(savedStatusTimerRef.current);
      }
    },
    [clearAutosaveTimer],
  );

  useEffect(() => {
    const hideWhenBackgrounded = () => {
      if (document.visibilityState !== 'visible') {
        hideApiKey();
      }
    };
    window.addEventListener('blur', hideApiKey);
    document.addEventListener('visibilitychange', hideWhenBackgrounded);
    return () => {
      window.removeEventListener('blur', hideApiKey);
      document.removeEventListener('visibilitychange', hideWhenBackgrounded);
    };
  }, [hideApiKey]);

  const testConnection = async () => {
    if (!selected) return;
    try {
      const saved = await flushDraft();
      if (saved && !saved.apiKeyConfigured) return;
    } catch {
      return;
    }
    try {
      await testProvider.mutateAsync(selected.providerId);
      showToast({
        status: 'success',
        message: localize('com_ui_model_service_connection_success'),
      });
    } catch (error) {
      showToast({
        status: 'error',
        message: getApiError(error, localize('com_ui_model_service_connection_error')),
      });
    }
  };

  const openModelPicker = async () => {
    if (!selected) return;
    let provider: TModelService;
    try {
      provider = (await flushDraft()) ?? selected;
    } catch {
      return;
    }
    if (provider.apiKeyConfigured) {
      try {
        const result = await discoverModels.mutateAsync(selected.providerId);
        provider = result.provider;
      } catch (error) {
        if (!provider.discoveredModels.length && !provider.manualModels?.length) {
          showToast({
            status: 'error',
            message: getApiError(error, localize('com_ui_model_service_connection_error')),
          });
          return;
        }
        showToast({
          status: 'error',
          message: localize('com_ui_model_service_cached_models'),
        });
      }
    }
    if (selectedIdRef.current !== provider.providerId) return;
    setPickerProvider(provider);
    setPickerSelection([...(formRef.current?.enabledModels ?? provider.enabledModels)]);
    setModelQuery('');
  };

  const confirmModelSelection = () => {
    const current = formRef.current;
    if (!current || !pickerProvider || selectedIdRef.current !== pickerProvider.providerId) return;
    setPickerProvider(null);
    setModelQuery('');
    if (
      current.enabledModels.length === pickerSelection.length &&
      current.enabledModels.every((model) => pickerSelection.includes(model))
    ) {
      return;
    }
    clearAutosaveTimer();
    const next = { ...current, enabledModels: [...pickerSelection] };
    updateDraft(next);
    void flushDraft().catch(() => undefined);
  };

  const handleProviderEnabledChange = (enabled: boolean) => {
    const current = formRef.current;
    if (!current) {
      return;
    }
    clearAutosaveTimer();
    const next = { ...current, enabled };
    updateDraft(next);
    void flushDraft().catch(() => undefined);
  };

  const handleTextChange = (field: 'apiKey' | 'baseURL' | 'displayName', value: string) => {
    const current = formRef.current;
    if (!current) {
      return;
    }
    const next = { ...current, [field]: value };
    if (field === 'apiKey') {
      clearAutosaveTimer();
      keyEditedRef.current = true;
      revealRequestRef.current += 1;
      formRef.current = next;
      draftVersionRef.current += 1;
      setForm(next);
      setSaveStatus('idle');
      setRevealedKey(null);
      setKeyEdited(true);
      return;
    }
    const draftVersion = updateDraft(next);
    if (!keyEditedRef.current) scheduleTextAutosave(selectedIdRef.current, next, draftVersion);
  };

  const handleApiKeyVisibility = async (visible = true) => {
    if (revealApiKey.isLoading) {
      return;
    }
    if (showKey && visible) {
      setShowKey(false);
      return;
    }
    if (keyEdited || formRef.current?.apiKey) {
      setShowKey(visible);
      return;
    }
    if (revealedKey) {
      setShowKey(visible);
      return;
    }
    if (!selected?.apiKeyConfigured) {
      return;
    }

    const requestId = revealRequestRef.current + 1;
    revealRequestRef.current = requestId;
    try {
      const response = await revealApiKey.mutateAsync(selected.providerId);
      if (revealRequestRef.current !== requestId || selectedIdRef.current !== selected.providerId) {
        return;
      }
      if (typeof response?.apiKey !== 'string' || !response.apiKey) {
        throw new Error('Invalid credential response');
      }
      setRevealedKey(response.apiKey);
      setShowKey(visible);
    } catch (error) {
      if (revealRequestRef.current !== requestId) {
        return;
      }
      showToast({
        status: 'error',
        message: getApiError(error, localize('com_ui_model_service_reveal_error')),
      });
    }
  };

  const handleCopyApiKey = () => {
    const apiKey = revealedKey ?? formRef.current?.apiKey;
    if (!apiKey) {
      return;
    }
    const copied = copy(apiKey);
    showToast({
      status: copied ? 'success' : 'error',
      message: localize(copied ? 'com_ui_copied_to_clipboard' : 'com_ui_copy_failed'),
    });
  };

  if (providersQuery.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-8" />
      </div>
    );
  }

  if (!selected || !form) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-text-secondary">
        {localize('com_ui_model_service_load_error')}
      </div>
    );
  }

  const busy = testProvider.isLoading || discoverModels.isLoading || deleteProvider.isLoading;
  const hasKeyForAction = keyEdited ? Boolean(form.apiKey.trim()) : selected.apiKeyConfigured;
  const isCustom = isCustomModelServiceProviderId(selected.providerId);
  const apiKeyValue = revealedKey ?? form.apiKey;
  let apiKeyVisibilityIcon = <EyeOff className="size-4" />;
  if (showKey) {
    apiKeyVisibilityIcon = <Eye className="size-4" />;
  }
  if (revealApiKey.isLoading) {
    apiKeyVisibilityIcon = <Spinner className="size-4" />;
  }
  const hasModelCandidates =
    selected.discoveredModels.length > 0 || Boolean(selected.manualModels?.length);

  const confirmDelete = async () => {
    try {
      await deleteProvider.mutateAsync(selected.providerId);
      setDeleteOpen(false);
      showToast({
        status: 'success',
        message: localize('com_ui_model_service_custom_deleted'),
      });
    } catch (error) {
      showToast({
        status: 'error',
        message: getApiError(error, localize('com_ui_model_service_save_error')),
      });
    }
  };

  return (
    <WorkspaceBackground className="lorehelm-workspace-background flex h-full min-h-0 flex-col overflow-auto text-text-primary">
      <div className="rate-page-body flex flex-1 flex-col gap-5">
        <div
          data-testid="model-service-card"
          className="grid min-h-[560px] overflow-hidden rounded-2xl border border-border-light bg-surface-secondary shadow-sm md:h-[616px] md:min-h-0 md:grid-cols-[260px_minmax(0,1fr)]"
        >
          <nav
            className="flex min-h-0 flex-col border-b border-border-light p-3 md:border-b-0 md:border-r"
            aria-label={localize('com_ui_model_services')}
          >
            <div className="min-h-0 flex-1 space-y-0.5 overflow-auto">
              {providers.map((provider) => (
                <button
                  key={provider.providerId}
                  type="button"
                  onClick={async () => {
                    try {
                      await flushDraft();
                      setSelectedId(provider.providerId);
                    } catch {
                      // Keep the current draft available for retry.
                    }
                  }}
                  className={cn(
                    'relative flex w-full items-center justify-between rounded-xl px-3 py-3 pl-5 text-left text-sm transition-colors',
                    provider.providerId === selectedId
                      ? 'bg-surface-hover font-semibold text-text-primary'
                      : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <ProviderAvatar providerId={provider.providerId} iconURL={provider.iconURL} />
                    <span className="truncate">{provider.displayName}</span>
                  </span>
                  <StatusDot available={isModelServiceAvailable(provider)} corner />
                </button>
              ))}
            </div>
          </nav>

          <section className="min-w-0 bg-surface-primary p-5 md:min-h-0 md:overflow-y-auto md:overscroll-contain md:p-7">
            <div className="mb-7 flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <ProviderAvatar
                  providerId={selected.providerId}
                  iconURL={selected.iconURL}
                  className="size-9"
                />
                <div className="min-w-0">
                  <h2 className="text-xl font-semibold">{selected.displayName}</h2>
                  <div className="mt-1 flex items-center gap-2 text-xs text-text-secondary">
                    {selected.connectionStatus === 'connected' ? (
                      <CheckCircle2 className="size-3.5 text-green-600" />
                    ) : (
                      <ServerOff className="size-3.5" />
                    )}
                    <span>
                      {localize(`com_ui_model_service_status_${selected.connectionStatus}`)}
                    </span>
                    {selected.lastCheckedAt ? (
                      <span>· {new Date(selected.lastCheckedAt).toLocaleString()}</span>
                    ) : null}
                    {selected.lastError ? <span>· {selected.lastError}</span> : null}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {isCustom ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setDeleteOpen(true)}
                    aria-label={localize('com_ui_delete')}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                ) : null}
                <EnableSwitch
                  checked={form.enabled}
                  onCheckedChange={handleProviderEnabledChange}
                  aria-label={localize('com_ui_model_service_enabled')}
                />
              </div>
            </div>

            <div className="space-y-5">
              {isCustom ? (
                <>
                  <p className="rounded-lg border border-border-light bg-surface-secondary px-3 py-2 text-xs text-text-secondary">
                    {localize('com_ui_model_service_protocol_openai')}
                  </p>
                  <label className="block">
                    <span className="mb-2 block text-sm font-medium">
                      {localize('com_ui_model_service_custom_name')}
                    </span>
                    <input
                      value={form.displayName}
                      maxLength={80}
                      onChange={(event) => handleTextChange('displayName', event.target.value)}
                      onBlur={() => void flushDraft(false).catch(() => undefined)}
                      className="w-full rounded-lg border border-border-medium bg-surface-secondary px-3 py-2.5 text-sm outline-none transition-colors focus:border-border-medium focus:border-b-border-heavy focus:shadow-none focus:outline-none focus:ring-0 focus:ring-offset-0 focus-visible:outline-none focus-visible:ring-0"
                    />
                  </label>
                </>
              ) : null}
              <div className="block">
                <label htmlFor="model-service-api-key" className="mb-2 block text-sm font-medium">
                  {localize('com_ui_model_service_api_key')}
                </label>
                <div
                  ref={keyRegionRef}
                  className="relative"
                  onMouseEnter={() => {
                    keyRegionActiveRef.current = true;
                  }}
                  onMouseLeave={hideApiKey}
                  onFocusCapture={() => {
                    keyRegionActiveRef.current = true;
                  }}
                  onBlurCapture={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      hideApiKey();
                    }
                  }}
                >
                  <input
                    id="model-service-api-key"
                    type={showKey ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={apiKeyValue}
                    onFocus={() => {
                      if (!showKey) void handleApiKeyVisibility(false);
                    }}
                    onChange={(event) => handleTextChange('apiKey', event.target.value)}
                    placeholder={!keyEdited && selected.apiKeyConfigured ? '********' : undefined}
                    className="w-full rounded-lg border border-border-medium bg-surface-secondary px-3 py-2.5 pr-20 font-mono text-sm outline-none transition-colors placeholder:text-text-tertiary focus:border-border-medium focus:border-b-border-heavy focus:shadow-none focus:outline-none focus:ring-0 focus:ring-offset-0 focus-visible:outline-none focus-visible:ring-0"
                  />
                  {showKey && apiKeyValue ? (
                    <button
                      type="button"
                      className="absolute inset-y-0 right-10 px-2 text-text-secondary transition-colors hover:text-text-primary"
                      aria-label={localize('com_ui_copy_to_clipboard')}
                      onClick={handleCopyApiKey}
                    >
                      <Copy className="size-4" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={!apiKeyValue && !selected.apiKeyConfigured}
                    aria-disabled={revealApiKey.isLoading}
                    aria-busy={revealApiKey.isLoading}
                    aria-pressed={showKey}
                    className="absolute inset-y-0 right-0 px-3 text-text-secondary transition-colors hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label={
                      showKey
                        ? localize('com_ui_model_service_hide_key')
                        : localize('com_ui_model_service_show_key')
                    }
                    onClick={() => void handleApiKeyVisibility()}
                  >
                    {apiKeyVisibilityIcon}
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-text-tertiary">
                    {localizeModelService('com_ui_model_service_key_autosave_hint')}
                  </span>
                  <span
                    className={cn('text-xs', saveStatus === 'error' && 'text-text-destructive')}
                    role="status"
                  >
                    {saveStatus !== 'idle' && localize(getSaveStatusKey(saveStatus))}
                  </span>
                </div>
              </div>
              <label className="block">
                <span className="mb-2 block text-sm font-medium">
                  {localize('com_ui_model_service_endpoint')}
                </span>
                <input
                  type="url"
                  value={form.baseURL}
                  readOnly={selected.providerId === 'volcengine'}
                  onChange={(event) => handleTextChange('baseURL', event.target.value)}
                  onBlur={() => void flushDraft(false).catch(() => undefined)}
                  placeholder={isCustom ? 'https://api.example.com' : undefined}
                  className="w-full rounded-lg border border-border-medium bg-surface-secondary px-3 py-2.5 text-sm outline-none transition-colors focus:border-border-medium focus:border-b-border-heavy focus:shadow-none focus:outline-none focus:ring-0 focus:ring-offset-0 focus-visible:outline-none focus-visible:ring-0"
                />
                {isCustom ? (
                  <span className="mt-1.5 block text-xs leading-5 text-text-tertiary">
                    {localize('com_ui_model_service_endpoint_help')}
                  </span>
                ) : null}
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !hasKeyForAction}
                  onClick={() => void testConnection()}
                >
                  {testProvider.isLoading ? <Spinner className="size-4" /> : null}
                  {localize('com_ui_model_service_test')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || (!hasKeyForAction && !hasModelCandidates)}
                  onClick={() => void openModelPicker()}
                >
                  {discoverModels.isLoading ? (
                    <Spinner className="size-4" />
                  ) : (
                    <RefreshCw className="size-4" />
                  )}
                  {localize('com_ui_model_service_discover')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={async () => {
                    await flushDraft()
                      .then(() => setManualOpen(true))
                      .catch(() => undefined);
                  }}
                >
                  <Plus className="size-4" />
                  {localize('com_ui_model_service_add_model')}
                </Button>
              </div>

              <div className="border-t border-border-light pt-5">
                <div className="mb-3">
                  <h3 className="text-sm font-semibold">
                    {localize('com_ui_model_service_selected_models')}
                  </h3>
                  <p className="mt-1 text-xs text-text-secondary">
                    {localize('com_ui_model_service_selected_count', {
                      0: String(form.enabledModels.length),
                    })}
                  </p>
                </div>
                {form.enabledModels.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border-medium px-4 py-6 text-center text-sm text-text-secondary">
                    {localize('com_ui_model_service_no_selected_models')}
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-xl border border-border-light">
                    <div
                      data-testid="model-service-model-list"
                      className="max-h-[120px] divide-y divide-border-light overflow-y-auto overscroll-contain"
                    >
                      {form.enabledModels.map((model) => {
                        const label = selected.modelLabels?.[model] || model;
                        const isManual = selected.manualModels?.includes(model);
                        return (
                          <div
                            key={model}
                            className="flex min-h-11 flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:flex-nowrap"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <ProviderAvatar
                                providerId={selected.providerId}
                                iconURL={selected.iconURL}
                              />
                              <span className="min-w-0">
                                <span className="block truncate font-mono text-sm">{label}</span>
                                {label !== model ? (
                                  <span className="block truncate text-xs text-text-tertiary">
                                    {model}
                                  </span>
                                ) : null}
                              </span>
                              {isManual ? (
                                <span className="shrink-0 rounded-full bg-surface-tertiary px-1.5 py-0.5 text-[10px] text-text-secondary">
                                  {localize('com_ui_model_service_source_manual')}
                                </span>
                              ) : null}
                            </span>
                            <div className="flex shrink-0 items-center gap-3">
                              <ModelCapabilities metadata={selected.modelMetadata?.[model]} />
                              <TooltipAnchor
                                description={localize('com_ui_model_service_settings_title')}
                                tooltipClassName="model-service-tooltip"
                                className="size-8 p-0"
                                render={
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={busy}
                                    aria-label={localize('com_ui_model_service_configure_model', {
                                      model: label,
                                    })}
                                    onClick={() => setSettingsModel(model)}
                                  >
                                    <Settings2 className="size-4" aria-hidden="true" />
                                  </Button>
                                }
                              />
                              <CheckCircle2 className="size-4 text-green-600" aria-hidden="true" />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
        {settingsModel ? (
          <ModelSettingsDialog
            key={`${selected.providerId}:${settingsModel}`}
            model={settingsModel}
            settings={form.modelSettings[settingsModel]}
            metadata={selected.modelMetadata?.[settingsModel]}
            capabilities={selected.modelCapabilities?.[settingsModel]}
            refreshFailed={Boolean(selected.lastError)}
            onRefresh={async () => {
              await flushDraft();
              const result = await discoverModels.mutateAsync(selected.providerId);
              if (selectedIdRef.current !== selected.providerId) return undefined;
              return result.provider.modelMetadata?.[settingsModel];
            }}
            onClose={() => setSettingsModel(null)}
            onSave={async (settings) => {
              const current = formRef.current;
              if (!current) return;
              clearAutosaveTimer();
              const modelSettings = { ...current.modelSettings };
              if (Object.keys(settings).length) modelSettings[settingsModel] = settings;
              else delete modelSettings[settingsModel];
              const next = { ...current, modelSettings };
              updateDraft(next);
              await flushDraft();
            }}
          />
        ) : null}
        <AddManualModelDialog
          open={manualOpen}
          providerId={selected.providerId}
          onOpenChange={setManualOpen}
        />
        <ModelSelectorDialog
          key={pickerProvider?.providerId ?? 'closed'}
          provider={pickerProvider}
          selectedModels={pickerSelection}
          search={modelQuery}
          saving={updateProvider.isLoading}
          onSearchChange={setModelQuery}
          onSelectionChange={setPickerSelection}
          onToggle={(model, checked) =>
            setPickerSelection((current) =>
              checked
                ? [...new Set([...current, model])]
                : current.filter((item) => item !== model),
            )
          }
          onConfirm={confirmModelSelection}
          onClose={() => {
            setPickerProvider(null);
            setModelQuery('');
          }}
        />
        <OGDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
          <OGDialogTemplate
            title={localize('com_ui_delete')}
            className="w-11/12 max-w-md"
            showCancelButton={false}
            main={
              <p className="text-sm text-text-secondary">
                {localize('com_ui_model_service_delete_confirm')}
              </p>
            }
            buttons={
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setDeleteOpen(false)}>
                  {localize('com_ui_cancel')}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={deleteProvider.isLoading}
                  onClick={() => void confirmDelete()}
                >
                  {deleteProvider.isLoading ? <Spinner className="size-4" /> : null}
                  {localize('com_ui_delete')}
                </Button>
              </div>
            }
          />
        </OGDialog>
      </div>
    </WorkspaceBackground>
  );
}
