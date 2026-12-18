import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, KeyRound, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import {
  Button,
  Dropdown,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  Spinner,
} from '@lorehelm/client';
import type {
  TCreateEmbeddingProfileRequest,
  TDiscoverEmbeddingModelsRequest,
  TDiscoveredEmbeddingModel,
  TEmbeddingModelDiscoveryErrorCode,
  TEmbeddingProfile,
  TEmbeddingProfileProvider,
  TUpdateEmbeddingProfileRequest,
} from '@lorehelm/data-provider';
import type { ReactNode } from 'react';
import { useDiscoverEmbeddingModelsMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';
import {
  embeddingDiscoveryErrorKeys,
  getEmbeddingModelDiscoveryFailure,
  getEmbeddingProfileValidationFields,
  isEmbeddingBaseUrlValid,
  getProviderOption,
  providerOptions,
} from './utils';

type FormValues = {
  provider: TEmbeddingProfileProvider;
  baseUrl: string;
  model: string;
  dimensions: string;
  credential: string;
};

type CredentialMode = 'preserve' | 'replace' | 'clear';

const emptyValues: FormValues = {
  provider: 'OPENAI_COMPATIBLE',
  baseUrl: '',
  model: '',
  dimensions: '',
  credential: '',
};

function valuesForProfile(profile?: TEmbeddingProfile | null): FormValues {
  if (!profile) {
    return emptyValues;
  }
  return {
    provider: profile.provider,
    baseUrl: profile.baseUrl,
    model: profile.model,
    dimensions: profile.dimensions?.toString() ?? '',
    credential: '',
  };
}

function Field({
  label,
  htmlFor,
  action,
  className = '',
  children,
}: {
  label: ReactNode;
  htmlFor: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <div className="flex min-h-8 items-center justify-between gap-3">
        <Label htmlFor={htmlFor}>{label}</Label>
        {action}
      </div>
      {children}
    </div>
  );
}

function RequiredLabel({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <span className="text-text-destructive" aria-hidden="true">
        {' *'}
      </span>
    </>
  );
}

export default function EmbeddingProfileDialog({
  open,
  profile,
  busy,
  onOpenChange,
  onSubmit,
  shared = false,
  platform = false,
}: {
  open: boolean;
  profile?: TEmbeddingProfile | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (
    payload: TCreateEmbeddingProfileRequest | TUpdateEmbeddingProfileRequest,
  ) => Promise<boolean>;
  shared?: boolean;
  platform?: boolean;
}) {
  const localize = useLocalize();
  const editing = Boolean(profile);
  const { mutateAsync: discover } = useDiscoverEmbeddingModelsMutation(
    platform ? 'platform' : shared,
  );
  const {
    register,
    control,
    reset,
    handleSubmit,
    setError,
    clearErrors,
    setValue,
    getValues,
    formState,
  } = useForm<FormValues>({ defaultValues: emptyValues });
  const provider = useWatch({ control, name: 'provider' });
  const baseUrl = useWatch({ control, name: 'baseUrl' });
  const credential = useWatch({ control, name: 'credential' });
  const providerOption = getProviderOption(provider ?? 'OPENAI_COMPATIBLE');
  const [credentialMode, setCredentialMode] = useState<CredentialMode>('replace');
  const [formError, setFormError] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<TDiscoveredEmbeddingModel[]>([]);
  const [discoveryType, setDiscoveryType] = useState<string | null>(null);
  const [discoveryError, setDiscoveryError] = useState<TEmbeddingModelDiscoveryErrorCode | null>(
    null,
  );
  const [discoveryAttempted, setDiscoveryAttempted] = useState(false);
  const [manualModel, setManualModel] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const discoveryVersion = useRef(0);
  const activeDiscovery = useRef<number | null>(null);
  const autoAttempt = useRef<number | null>(null);
  const canDiscover =
    !busy && isEmbeddingBaseUrlValid(baseUrl ?? '') && (credential?.length ?? 0) <= 8192;
  const canAutoDiscover =
    provider !== 'OPENAI_COMPATIBLE' ||
    Boolean(credential?.trim()) ||
    (credentialMode === 'preserve' && profile?.hasCredential === true);

  useEffect(() => {
    const version = discoveryVersion;
    discoveryVersion.current++;
    activeDiscovery.current = null;
    autoAttempt.current = null;
    setDiscovering(false);
    reset(valuesForProfile(profile));
    setCredentialMode(profile?.hasCredential ? 'preserve' : 'replace');
    setFormError(null);
    setDiscoveredModels([]);
    setDiscoveryType(null);
    setDiscoveryError(null);
    setDiscoveryAttempted(false);
    setManualModel(false);
    setAdvancedOpen(profile?.dimensions != null);
    return () => {
      version.current++;
    };
  }, [open, profile, reset]);

  const invalidateDiscovery = (clearModel: boolean) => {
    discoveryVersion.current++;
    activeDiscovery.current = null;
    setDiscovering(false);
    setDiscoveredModels([]);
    setDiscoveryType(null);
    setDiscoveryError(null);
    setDiscoveryAttempted(false);
    setManualModel(false);
    clearErrors('model');
    if (clearModel) {
      setValue('model', '');
    }
  };

  const discoverModels = useCallback(async () => {
    const values = getValues();
    if (
      !open ||
      busy ||
      !isEmbeddingBaseUrlValid(values.baseUrl) ||
      values.credential.length > 8192
    )
      return;
    const version = discoveryVersion.current;
    if (activeDiscovery.current === version) return;
    activeDiscovery.current = version;
    autoAttempt.current = version;
    const payload: TDiscoverEmbeddingModelsRequest = {
      provider: values.provider,
      baseUrl: values.baseUrl.trim(),
    };
    if (values.credential) {
      payload.credential = values.credential;
    }
    if (editing && profile && credentialMode !== 'clear') {
      payload.profileId = profile.id;
    }

    setDiscoveryAttempted(true);
    setDiscoveryError(null);
    setDiscovering(true);
    clearErrors('model');
    try {
      const result = await discover(payload);
      if (version !== discoveryVersion.current) return;
      setDiscoveredModels(result.models);
      setDiscoveryType(result.discoveryType);
      setManualModel(false);
      const currentModel = getValues('model').trim();
      const currentModelExists = result.models.some(({ id }) => id === currentModel);
      setValue('model', editing || currentModelExists ? currentModel : '', {
        shouldValidate: false,
      });
      clearErrors('model');
    } catch (error) {
      if (version !== discoveryVersion.current) return;
      const failure = getEmbeddingModelDiscoveryFailure(error);
      setDiscoveredModels([]);
      setDiscoveryType(null);
      setDiscoveryError(failure?.code ?? 'CONNECTION_FAILED');
    } finally {
      if (version === discoveryVersion.current) {
        activeDiscovery.current = null;
        setDiscovering(false);
      }
    }
  }, [open, busy, getValues, editing, profile, credentialMode, discover, setValue, clearErrors]);

  useEffect(() => {
    if (!open || !canDiscover || !canAutoDiscover || manualModel) return;
    const version = discoveryVersion.current;
    if (autoAttempt.current === version) return;
    const timer = setTimeout(() => {
      if (version === discoveryVersion.current && autoAttempt.current !== version)
        void discoverModels();
    }, 800);
    return () => clearTimeout(timer);
  }, [
    open,
    canDiscover,
    canAutoDiscover,
    manualModel,
    provider,
    baseUrl,
    credential,
    credentialMode,
    discoverModels,
  ]);

  const submit = async (values: FormValues) => {
    setFormError(null);
    const dimensionsText = values.dimensions.trim();
    const dimensions = dimensionsText ? Number(dimensionsText) : null;
    const base = {
      provider: values.provider,
      baseUrl: values.baseUrl.trim(),
      model: values.model.trim(),
    };
    let payload: TCreateEmbeddingProfileRequest | TUpdateEmbeddingProfileRequest;
    if (editing) {
      const updatePayload: TUpdateEmbeddingProfileRequest = { ...base, dimensions };
      if (credentialMode === 'replace' && values.credential) {
        updatePayload.credential = values.credential;
      } else if (credentialMode === 'clear') {
        updatePayload.clearCredential = true;
      }
      payload = updatePayload;
    } else {
      const createPayload: TCreateEmbeddingProfileRequest = {
        ...base,
        ...(dimensions != null && { dimensions }),
      };
      if (values.credential) {
        createPayload.credential = values.credential;
      }
      payload = createPayload;
    }
    try {
      const saved = await onSubmit(payload);
      if (saved) {
        reset(emptyValues);
        setCredentialMode('replace');
      }
    } catch (error) {
      const fields = getEmbeddingProfileValidationFields(error);
      if (fields === null) {
        setFormError(localize('com_ui_embedding_save_error'));
        return;
      }
      let fieldErrorApplied = false;
      for (const field of fields) {
        const formField = field === 'clearCredential' ? 'credential' : field;
        if (
          formField === 'provider' ||
          formField === 'baseUrl' ||
          formField === 'model' ||
          formField === 'dimensions' ||
          formField === 'credential'
        ) {
          setError(formField, {
            type: 'server',
            message: localize(
              formField === 'baseUrl'
                ? 'com_ui_embedding_invalid_base_url'
                : 'com_ui_embedding_invalid_value',
            ),
          });
          fieldErrorApplied = true;
        }
      }
      if (!fieldErrorApplied) {
        setFormError(localize('com_ui_embedding_validation_error'));
      }
    }
  };

  const close = (nextOpen: boolean) => {
    if (!nextOpen) {
      discoveryVersion.current++;
      activeDiscovery.current = null;
      setDiscovering(false);
      reset(emptyValues);
      setCredentialMode('replace');
      setFormError(null);
      setDiscoveredModels([]);
      setDiscoveryType(null);
      setDiscoveryError(null);
      setDiscoveryAttempted(false);
      setManualModel(false);
      setAdvancedOpen(false);
    }
    onOpenChange(nextOpen);
  };

  let discoveryButtonLabel:
    | 'com_ui_embedding_discover_models'
    | 'com_ui_embedding_discovering_models'
    | 'com_ui_embedding_refresh_models' = 'com_ui_embedding_discover_models';
  if (discovering) {
    discoveryButtonLabel = 'com_ui_embedding_discovering_models';
  } else if (discoveryAttempted) {
    discoveryButtonLabel = 'com_ui_embedding_refresh_models';
  }

  let discoveryHint: ReactNode = null;
  if (discovering) {
    discoveryHint = (
      <span className="inline-flex items-center gap-1.5">
        <Spinner className="size-3.5" />
        {localize('com_ui_embedding_discovering_models')}
      </span>
    );
  } else if (discoveredModels.length > 0) {
    discoveryHint = (
      <span className="inline-flex items-center gap-1.5">
        <CheckCircle2 className="size-3.5 text-green-600 dark:text-green-400" />
        {localize('com_ui_embedding_models_loaded', {
          count: discoveredModels.length,
          defaultValue: '已获取 {{count}} 个可选模型，请选择要使用的模型。',
          fallbackLng: [],
        })}
      </span>
    );
  } else if (!discoveryAttempted) {
    discoveryHint = localize('com_ui_embedding_discovery_auto_help', {
      defaultValue: '填好地址与访问凭据后会自动获取模型；无需密钥的服务可点击“获取模型”。',
      fallbackLng: [],
    });
  }

  return (
    <OGDialog open={open} onOpenChange={close}>
      <OGDialogTemplate
        title={localize(editing ? 'com_ui_embedding_edit_profile' : 'com_ui_embedding_add_profile')}
        className="flex max-h-[92vh] w-11/12 max-w-2xl flex-col bg-surface-primary"
        mainClassName="min-h-0 overflow-y-auto pr-1"
        main={
          <form
            id="embedding-profile-form"
            className="embedding-profile-form space-y-5"
            noValidate
            onSubmit={handleSubmit(submit)}
          >
            {formError ? (
              <p className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-sm text-text-destructive">
                {formError}
              </p>
            ) : null}
            <Field
              label={<RequiredLabel>{localize('com_ui_embedding_interface_type')}</RequiredLabel>}
              htmlFor="embedding-profile-provider"
            >
              <Controller
                name="provider"
                control={control}
                rules={{ required: localize('com_ui_required_field') }}
                render={({ field }) => (
                  <Dropdown
                    id="embedding-profile-provider"
                    portal={false}
                    value={field.value}
                    onChange={(nextProvider) => {
                      field.onChange(nextProvider);
                      invalidateDiscovery(!editing);
                    }}
                    options={providerOptions}
                    buttonClassName="embedding-profile-field h-11 w-full rounded-xl bg-surface-primary"
                    popoverClassName="embedding-model-menu z-[1000]"
                    sameWidth
                    ariaLabel={localize('com_ui_embedding_interface_type')}
                  />
                )}
              />
              <p className="text-xs text-text-secondary">
                {localize(providerOption.descriptionKey)}
              </p>
              {formState.errors.provider ? (
                <p className="text-xs text-text-destructive">{formState.errors.provider.message}</p>
              ) : null}
            </Field>

            <Field
              label={<RequiredLabel>{localize('com_ui_embedding_base_url')}</RequiredLabel>}
              htmlFor="embedding-base-url"
            >
              <Input
                id="embedding-base-url"
                type="url"
                placeholder={providerOption.baseUrlPlaceholder}
                autoComplete="url"
                className="embedding-profile-field h-11 rounded-xl"
                {...register('baseUrl', {
                  required: localize('com_ui_required_field'),
                  maxLength: {
                    value: 2048,
                    message: localize('com_ui_embedding_invalid_base_url'),
                  },
                  validate: (value) =>
                    isEmbeddingBaseUrlValid(value) || localize('com_ui_embedding_invalid_base_url'),
                  onChange: () => {
                    invalidateDiscovery(!editing);
                  },
                })}
              />
              {formState.errors.baseUrl ? (
                <p className="text-xs text-text-destructive">{formState.errors.baseUrl.message}</p>
              ) : null}
            </Field>

            <div className="space-y-2">
              <Label htmlFor="embedding-profile-credential">
                {localize(providerOption.credentialLabelKey)}
              </Label>
              {editing && profile?.hasCredential && credentialMode === 'preserve' ? (
                <div className="lorehelm-surface-item flex flex-wrap items-center gap-2 rounded-lg border border-border-light bg-surface-secondary p-3">
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-text-primary">
                    <CheckCircle2 className="size-4 text-green-600 dark:text-green-400" />
                    {localize('com_ui_embedding_credential_configured')}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCredentialMode('replace');
                      invalidateDiscovery(false);
                    }}
                  >
                    <RotateCcw className="size-4" />
                    {localize('com_ui_embedding_replace_credential')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCredentialMode('clear');
                      invalidateDiscovery(false);
                    }}
                  >
                    <Trash2 className="size-4" />
                    {localize('com_ui_embedding_clear_credential')}
                  </Button>
                </div>
              ) : null}

              {credentialMode === 'replace' ? (
                <div className="space-y-2">
                  <div className="relative">
                    <KeyRound
                      className="pointer-events-none absolute left-3 top-3 size-4 text-text-secondary"
                      aria-hidden="true"
                    />
                    <Input
                      id="embedding-profile-credential"
                      type="password"
                      autoComplete="new-password"
                      className="embedding-profile-field h-11 rounded-xl pl-9"
                      {...register('credential', {
                        maxLength: {
                          value: 8192,
                          message: localize('com_ui_embedding_invalid_value'),
                        },
                        onChange: () => invalidateDiscovery(!editing),
                      })}
                    />
                  </div>
                  {formState.errors.credential ? (
                    <p className="text-xs text-text-destructive">
                      {formState.errors.credential.message}
                    </p>
                  ) : null}
                  {editing && profile?.hasCredential ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setCredentialMode('preserve');
                        setValue('credential', '');
                        invalidateDiscovery(false);
                      }}
                    >
                      {localize('com_ui_cancel')}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {editing && profile?.hasCredential && credentialMode === 'clear' ? (
                <div className="flex flex-col gap-2 rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-sm text-text-primary sm:flex-row sm:items-center sm:justify-between">
                  <span>{localize('com_ui_embedding_clear_credential_notice')}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCredentialMode('preserve');
                      invalidateDiscovery(false);
                    }}
                  >
                    {localize('com_ui_cancel')}
                  </Button>
                </div>
              ) : null}
            </div>

            <Field
              className="bg-surface-secondary/40 rounded-2xl border border-border-light px-4 py-3"
              label={<RequiredLabel>{localize('com_ui_model')}</RequiredLabel>}
              htmlFor="embedding-profile-model"
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8 min-w-[5.5rem] justify-center gap-1.5 px-2 text-text-secondary hover:bg-surface-tertiary hover:text-text-primary"
                  disabled={discovering || !canDiscover}
                  onClick={discoverModels}
                >
                  <RefreshCw
                    className={`size-3.5 ${discovering ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  {localize(discoveryButtonLabel)}
                </Button>
              }
            >
              <Controller
                name="model"
                control={control}
                rules={{
                  required: localize('com_ui_embedding_model_selection_required', {
                    defaultValue: '请选择一个模型后再保存。',
                    fallbackLng: [],
                  }),
                  maxLength: {
                    value: 255,
                    message: localize('com_ui_embedding_invalid_value'),
                  },
                }}
                render={({ field }) => {
                  if (manualModel) {
                    return (
                      <Input
                        id="embedding-profile-model"
                        value={field.value}
                        placeholder={providerOption.modelPlaceholder}
                        autoComplete="off"
                        className="embedding-profile-field h-11 rounded-xl"
                        onChange={field.onChange}
                      />
                    );
                  }
                  let options: Array<{ value: string; label: string }> = [];
                  if (discoveredModels.length > 0) {
                    options = discoveredModels.map(({ id, label }) => ({ value: id, label }));
                  } else if (field.value) {
                    options = [{ value: field.value, label: field.value }];
                  }
                  return (
                    <Dropdown
                      id="embedding-profile-model"
                      portal={false}
                      value={field.value}
                      onChange={(nextModel) => {
                        field.onChange(nextModel);
                        // Dropdown is a custom controlled input. Explicitly clear a
                        // stale submit-time required error once a real model ID is
                        // selected; otherwise the old message can remain visible
                        // until another submit in some RHF/Ariakit event paths.
                        if (nextModel.trim()) {
                          clearErrors('model');
                        }
                      }}
                      options={options}
                      placeholder={
                        discovering
                          ? localize('com_ui_embedding_discovering_models')
                          : localize('com_ui_embedding_model_choose', {
                              defaultValue: '请选择模型',
                              fallbackLng: [],
                            })
                      }
                      disabled={discovering || discoveredModels.length === 0}
                      searchable={discoveredModels.length > 8}
                      searchPlaceholder={localize('com_ui_search')}
                      searchEmptyText={localize('com_ui_embedding_discovery_no_models')}
                      buttonClassName="embedding-profile-field h-11 w-full rounded-xl bg-surface-primary"
                      popoverClassName="embedding-model-menu z-[1000]"
                      sameWidth
                      ariaLabel={localize('com_ui_model')}
                      renderValue={(option) => String(option.value)}
                      renderOption={(option) => {
                        const id = String(option.value);
                        const label = typeof option.label === 'string' ? option.label : id;
                        return (
                          <span className="flex min-w-0 flex-1 flex-col py-0.5 text-left">
                            <span className="truncate font-medium text-text-primary">{id}</span>
                            {label !== id ? (
                              <span className="truncate text-xs text-text-secondary">{label}</span>
                            ) : null}
                          </span>
                        );
                      }}
                    />
                  );
                }}
              />
              <div
                role="status"
                aria-live="polite"
                className="text-xs leading-5 text-text-secondary"
              >
                {discoveryHint}
              </div>
              {discoveryError ? (
                <div className="space-y-1 rounded-lg bg-amber-500/5 px-3 py-2" role="alert">
                  <p className="text-sm leading-5 text-text-primary">
                    {localize(embeddingDiscoveryErrorKeys[discoveryError])}
                  </p>
                  {discoveryError === 'NETWORK_POLICY_BLOCKED' ? (
                    <p className="text-xs text-text-secondary">
                      {localize('com_ui_embedding_network_policy_help')}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {discoveryAttempted &&
              !discovering &&
              !discoveryError &&
              discoveredModels.length === 0 ? (
                <p className="text-sm text-text-secondary">
                  {localize('com_ui_embedding_discovery_no_models')}
                </p>
              ) : null}
              {discoveryType === 'OPENAI_COMPATIBLE' && discoveredModels.length > 0 ? (
                <p className="text-xs text-text-secondary">
                  {localize('com_ui_embedding_discovery_generic_warning')}
                </p>
              ) : null}
              {discoveryAttempted &&
              !discovering &&
              (discoveryError !== null || discoveredModels.length === 0) &&
              !manualModel ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setManualModel(true)}
                >
                  {localize('com_ui_embedding_manual_model')}
                </Button>
              ) : null}
              {formState.isSubmitted && formState.errors.model ? (
                <p role="alert" className="text-xs leading-5 text-text-destructive">
                  {formState.errors.model.message}
                </p>
              ) : null}
            </Field>

            <div className="space-y-3 border-t border-border-light pt-3">
              <Button
                type="button"
                variant="ghost"
                className="px-0 hover:bg-transparent"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((current) => !current)}
              >
                <ChevronDown
                  className={`size-4 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
                {localize('com_ui_embedding_advanced_settings')}
              </Button>
              {advancedOpen ? (
                <Field
                  label={localize('com_ui_embedding_dimensions_optional')}
                  htmlFor="embedding-profile-dimensions"
                >
                  <Input
                    id="embedding-profile-dimensions"
                    type="number"
                    min={1}
                    max={65536}
                    step={1}
                    inputMode="numeric"
                    className="embedding-profile-field h-11 rounded-xl"
                    placeholder={localize('com_ui_embedding_dimensions_auto')}
                    {...register('dimensions', {
                      validate: (value) =>
                        value === '' ||
                        (/^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 65536) ||
                        localize('com_ui_embedding_dimensions_invalid'),
                    })}
                  />
                  <p className="text-xs text-text-secondary">
                    {localize('com_ui_embedding_dimensions_help')}
                  </p>
                  {formState.errors.dimensions ? (
                    <p className="text-xs text-text-destructive">
                      {formState.errors.dimensions.message}
                    </p>
                  ) : null}
                </Field>
              ) : null}
            </div>
          </form>
        }
        selection={
          <Button
            type="submit"
            form="embedding-profile-form"
            variant="submit"
            disabled={busy || discovering}
          >
            {busy ? <Spinner className="size-4" /> : null}
            {localize('com_ui_save')}
          </Button>
        }
      />
    </OGDialog>
  );
}
