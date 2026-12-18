import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  Radio,
  SecretInput,
  Spinner,
} from '@lorehelm/client';
import type { ChangeEvent, ReactNode } from 'react';
import {
  MCP_SERVICE_NAME_PATTERN,
  MCPServiceIdentifierSchema,
  dataService,
  normalizeMCPServiceDisplayName,
} from '@lorehelm/data-provider';
import type {
  TMCPServiceCatalog,
  TMCPServiceCatalogInput,
  TMCPServiceCatalogUpdate,
} from '@lorehelm/data-provider';
import MCPServiceIconField from '~/components/MCP/MCPServiceIconField';
import MCPHeaderCredentialEditor from '~/components/MCP/MCPHeaderCredentialEditor';
import MCPNetworkAccessHint from '~/components/MCP/Network';
import { RATE_OFFICIAL_RESOURCE_ICON } from '~/constants/rateAssets';
import ResourceIdentity from '~/components/ui/ResourceIdentity';
import WriteOnlySecretInput from '~/components/ui/WriteOnlySecretInput';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useLocalize } from '~/hooks';
import { withMCPIdentity } from '~/utils/mcpIdentity';
import {
  encodeBasicCredential,
  getPersistedMCPHeaderCredential,
  isPersistedMCPHeaderSelection,
} from '~/utils/mcpCredentials';

type AuthType = 'none' | 'header_key' | 'basic' | 'oauth';
type AuthorizationType = 'basic' | 'bearer' | 'custom';
type HeaderTarget = 'x-api-key' | 'authorization' | 'custom';
type AuthorizationValueFormat = 'bearer' | 'direct';
type CredentialSource = 'STATIC' | 'OAUTH2_CLIENT_CREDENTIALS';
type TransportType = 'streamable-http' | 'sse';

type CatalogConnectionTemplate = {
  type?: TransportType | 'http';
  url?: string;
  apiKeyConfigured?: boolean;
  oauthClientSecretConfigured?: boolean;
  apiKey?: {
    source?: 'admin' | 'user';
    authorization_type?: AuthorizationType;
    custom_header?: string;
    credential_source?: CredentialSource;
    client_credentials?: {
      token_url?: string;
      client_id?: string;
      scope?: string;
    };
  };
  oauth?: {
    client_id?: string;
    authorization_url?: string;
    token_url?: string;
    scope?: string;
  };
};

type Values = {
  key: string;
  name: string;
  description: string;
  icon: string;
  url: string;
  transport: TransportType;
  authType: AuthType;
  apiKey: string;
  apiKeyOperation: 'KEEP' | 'REPLACE' | 'DELETE';
  credentialSource: CredentialSource;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  tokenScope: string;
  headerTarget: HeaderTarget;
  authorizationValueFormat: AuthorizationValueFormat;
  customHeader: string;
  basicUsername: string;
  basicPassword: string;
  oauthClientId: string;
  oauthClientSecret: string;
  oauthAuthorizationUrl: string;
  oauthTokenUrl: string;
  oauthScope: string;
};

const emptyValues: Values = {
  key: '',
  name: '',
  description: '',
  icon: '',
  url: '',
  transport: 'streamable-http',
  authType: 'none',
  apiKey: '',
  apiKeyOperation: 'KEEP',
  credentialSource: 'STATIC',
  tokenUrl: '',
  clientId: '',
  clientSecret: '',
  tokenScope: '',
  headerTarget: 'x-api-key',
  authorizationValueFormat: 'bearer',
  customHeader: 'x-api-key',
  basicUsername: '',
  basicPassword: '',
  oauthClientId: '',
  oauthClientSecret: '',
  oauthAuthorizationUrl: '',
  oauthTokenUrl: '',
  oauthScope: '',
};

function valuesForCatalog(catalog?: TMCPServiceCatalog | null): Values {
  if (!catalog) {
    return emptyValues;
  }
  const template = catalog.connectionTemplate as CatalogConnectionTemplate;
  let authType: Values['authType'] = 'none';
  if (template.apiKey) {
    authType = template.apiKey.authorization_type === 'basic' ? 'basic' : 'header_key';
  } else if (template.oauth) {
    authType = 'oauth';
  }
  const persistedHeader = getPersistedMCPHeaderCredential(template.apiKey);
  return {
    key: catalog.key,
    name: catalog.name,
    description: catalog.description ?? '',
    icon: catalog.icon ?? '',
    url: template.url ?? '',
    transport: template.type === 'sse' ? 'sse' : 'streamable-http',
    authType,
    apiKey: '',
    apiKeyOperation: 'KEEP',
    credentialSource: template.apiKey?.credential_source ?? 'STATIC',
    tokenUrl: template.apiKey?.client_credentials?.token_url ?? '',
    clientId: template.apiKey?.client_credentials?.client_id ?? '',
    clientSecret: '',
    tokenScope: template.apiKey?.client_credentials?.scope ?? '',
    headerTarget: persistedHeader?.mode ?? 'x-api-key',
    authorizationValueFormat: persistedHeader?.authorizationFormat ?? 'bearer',
    customHeader: persistedHeader?.mode === 'custom' ? persistedHeader.headerName : '',
    basicUsername: '',
    basicPassword: '',
    oauthClientId: template.oauth?.client_id ?? '',
    oauthClientSecret: '',
    oauthAuthorizationUrl: template.oauth?.authorization_url ?? '',
    oauthTokenUrl: template.oauth?.token_url ?? '',
    oauthScope: template.oauth?.scope ?? '',
  };
}

export default function CatalogDialog({
  open,
  catalog,
  busy,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  catalog?: TMCPServiceCatalog | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: TMCPServiceCatalogInput | TMCPServiceCatalogUpdate) => Promise<void>;
}) {
  const localize = useLocalize();
  const [uploadingIcon, setUploadingIcon] = useState(false);
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState,
    setValue,
    setError,
    clearErrors,
    trigger,
  } = useForm<Values>({
    defaultValues: emptyValues,
  });
  const submitting = useRef(false);
  const authType = useWatch({ control, name: 'authType' });
  const headerTarget = useWatch({ control, name: 'headerTarget' });
  const credentialSource = useWatch({ control, name: 'credentialSource' });
  const apiKeyOperation = useWatch({ control, name: 'apiKeyOperation' });
  const authorizationValueFormat = useWatch({ control, name: 'authorizationValueFormat' });
  const customHeader = useWatch({ control, name: 'customHeader' });
  const transport = useWatch({ control, name: 'transport' });
  const icon = useWatch({ control, name: 'icon' });
  const description = useWatch({ control, name: 'description' });
  const url = useWatch({ control, name: 'url' });
  const nameField = register('name', {
    required: localize('com_ui_required_field'),
    maxLength: {
      value: 160,
      message: localize('com_ui_mcp_title_invalid'),
    },
    pattern: {
      value: MCP_SERVICE_NAME_PATTERN,
      message: localize('com_ui_mcp_title_invalid'),
    },
    validate: (value) => Boolean(value.trim()) || localize('com_ui_required_field'),
  });
  const storedApiKey = (catalog?.connectionTemplate as CatalogConnectionTemplate | undefined)
    ?.apiKey;
  const persistedHeader = useMemo(
    () => getPersistedMCPHeaderCredential(storedApiKey),
    [storedApiKey],
  );
  const hasStoredHeaderKey = Boolean(
    storedApiKey &&
      storedApiKey.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' &&
      storedApiKey.authorization_type !== 'basic' &&
      (catalog?.connectionTemplate as CatalogConnectionTemplate | undefined)?.apiKeyConfigured,
  );
  const hasStoredClientSecret = Boolean(
    storedApiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      (catalog?.connectionTemplate as CatalogConnectionTemplate | undefined)?.apiKeyConfigured,
  );
  const selectedHeaderIsConfigured = Boolean(
    hasStoredHeaderKey &&
      isPersistedMCPHeaderSelection(
        persistedHeader,
        headerTarget,
        authorizationValueFormat,
        customHeader,
      ),
  );
  const hasStoredBasicCredential = Boolean(
    storedApiKey?.authorization_type === 'basic' &&
      (catalog?.connectionTemplate as CatalogConnectionTemplate | undefined)?.apiKeyConfigured,
  );
  const hasStoredOAuthSecret = Boolean(
    (catalog?.connectionTemplate as CatalogConnectionTemplate | undefined)
      ?.oauthClientSecretConfigured,
  );
  let previousCredentialSource: CredentialSource | undefined;
  if (hasStoredHeaderKey) previousCredentialSource = 'STATIC';
  if (hasStoredClientSecret) previousCredentialSource = 'OAUTH2_CLIENT_CREDENTIALS';

  useEffect(() => {
    reset(valuesForCatalog(catalog));
  }, [catalog, open, reset]);

  useEffect(() => {
    clearErrors([
      'apiKey',
      'customHeader',
      'tokenUrl',
      'clientId',
      'clientSecret',
      'basicUsername',
      'basicPassword',
      'oauthClientId',
      'oauthClientSecret',
      'oauthAuthorizationUrl',
      'oauthTokenUrl',
    ]);
  }, [authType, credentialSource, clearErrors]);

  const authOptions = useMemo(
    () => [
      { value: 'none', label: localize('com_ui_mcp_auth_none') },
      { value: 'header_key', label: localize('com_ui_mcp_auth_header_key') },
      { value: 'basic', label: 'Basic Auth' },
      { value: 'oauth', label: 'OAuth 2.0' },
    ],
    [localize],
  );
  const transportOptions = useMemo(
    () => [
      { value: 'streamable-http', label: localize('com_ui_mcp_type_streamable_http') },
      { value: 'sse', label: localize('com_ui_mcp_type_sse') },
    ],
    [localize],
  );
  const revealHeaderSecret = async (): Promise<string> => {
    if (!catalog) {
      throw new Error('Catalog is required');
    }
    const result = await dataService.revealMCPProductCatalogSecret(catalog._id);
    return result.secret;
  };

  const submit = async (values: Values) => {
    if (submitting.current || busy || uploadingIcon) return;
    if (
      values.authType === 'header_key' &&
      values.credentialSource === 'STATIC' &&
      values.apiKeyOperation === 'DELETE' &&
      !values.apiKey
    ) {
      setError('apiKey', {
        type: 'manual',
        message: localize('com_ui_mcp_static_secret_required'),
      });
      return;
    }
    const connectionTemplate: Record<string, unknown> = {
      description: values.description.trim() || undefined,
      type: values.transport,
      url: values.url.trim(),
      ...(values.icon.trim() && { iconPath: values.icon.trim() }),
    };
    if (values.authType === 'header_key') {
      const authorizationType: AuthorizationType =
        values.headerTarget === 'authorization' && values.authorizationValueFormat === 'bearer'
          ? 'bearer'
          : 'custom';
      let customHeader = values.customHeader.trim();
      if (values.headerTarget === 'x-api-key') {
        customHeader = 'x-api-key';
      } else if (values.headerTarget === 'authorization') {
        customHeader = 'Authorization';
      }
      connectionTemplate.apiKey = {
        source: 'admin',
        authorization_type: authorizationType,
        ...(values.credentialSource === 'OAUTH2_CLIENT_CREDENTIALS' && {
          credential_source: values.credentialSource,
        }),
        ...(values.credentialSource === 'STATIC' &&
          values.apiKeyOperation !== 'DELETE' &&
          values.apiKey && { key: values.apiKey }),
        ...(values.credentialSource === 'OAUTH2_CLIENT_CREDENTIALS' && {
          client_credentials: {
            token_url: values.tokenUrl.trim(),
            client_id: values.clientId.trim(),
            ...(values.clientSecret && { client_secret: values.clientSecret }),
            ...(values.tokenScope.trim() && { scope: values.tokenScope.trim() }),
          },
        }),
        ...(authorizationType === 'custom' && {
          custom_header: customHeader,
        }),
      };
    } else if (values.authType === 'basic') {
      connectionTemplate.apiKey = {
        source: 'admin',
        authorization_type: 'basic',
        ...(values.basicUsername &&
          values.basicPassword && {
            key: encodeBasicCredential(values.basicUsername, values.basicPassword),
          }),
      };
    } else if (values.authType === 'oauth') {
      connectionTemplate.oauth = {
        ...(values.oauthClientId.trim() && { client_id: values.oauthClientId.trim() }),
        ...(values.oauthClientSecret && { client_secret: values.oauthClientSecret }),
        ...(values.oauthAuthorizationUrl.trim() && {
          authorization_url: values.oauthAuthorizationUrl.trim(),
        }),
        ...(values.oauthTokenUrl.trim() && { token_url: values.oauthTokenUrl.trim() }),
        ...(values.oauthScope.trim() && { scope: values.oauthScope.trim() }),
      };
    }
    const payload: Omit<TMCPServiceCatalogInput, 'key'> = {
      name: normalizeMCPServiceDisplayName(values.name),
      description: values.description.trim() || undefined,
      icon: values.icon.trim() || (catalog ? '' : undefined),
      status: catalog?.status ?? 'ACTIVE',
      connectionTemplate,
    };
    submitting.current = true;
    try {
      await onSubmit(catalog ? payload : withMCPIdentity(payload, 'key', values.key));
    } catch (error) {
      const code = (error as { response?: { data?: { error?: string } } })?.response?.data?.error;
      if (['INVALID_CATALOG_KEY', 'CATALOG_KEY_CONFLICT', 'KEY_IMMUTABLE'].includes(code ?? '')) {
        setError('key', {
          type: 'server',
          message: localize(
            code === 'CATALOG_KEY_CONFLICT'
              ? 'com_ui_mcp_service_identifier_conflict'
              : 'com_ui_mcp_service_identifier_invalid',
          ),
        });
        return;
      }
      if (code === 'CATALOG_MCP_NAME_CONFLICT') {
        setError('name', {
          type: 'server',
          message: localize('com_ui_mcp_catalog_name_conflict'),
        });
        return;
      }
      throw error;
    } finally {
      submitting.current = false;
    }
  };
  const actionLabel = catalog ? localize('com_ui_update') : localize('com_ui_create');
  const saving = busy || formState.isSubmitting;

  return (
    <OGDialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting.current && !busy) onOpenChange(next);
      }}
    >
      <OGDialogTemplate
        title={catalog ? localize('com_ui_mcp_catalog_edit') : localize('com_ui_mcp_catalog_add')}
        className="max-h-[90vh] w-11/12 max-w-4xl overflow-y-auto bg-surface-primary"
        main={
          <form
            id="mcp-catalog-form"
            className="space-y-5"
            data-dirty={formState.isDirty}
            onSubmit={handleSubmit(submit)}
          >
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-text-primary">
                {localize('com_ui_mcp_basic_information')}
              </h3>
              <div className="space-y-4 rounded-lg border border-border-light p-4">
                <ResourceIdentity
                  avatar={
                    <>
                      <input type="hidden" {...register('icon')} />
                      <MCPServiceIconField
                        value={icon}
                        defaultIcon={RATE_OFFICIAL_RESOURCE_ICON}
                        layout="stacked"
                        disabled={busy}
                        onUploadingChange={setUploadingIcon}
                        onChange={(url) =>
                          setValue('icon', url, { shouldDirty: true, shouldValidate: true })
                        }
                      />
                    </>
                  }
                >
                  <div className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-4">
                    <Field label={localize('com_ui_name')} htmlFor="mcp-catalog-name" required>
                      <Input
                        id="mcp-catalog-name"
                        aria-label={localize('com_ui_name')}
                        aria-invalid={formState.errors.name ? 'true' : 'false'}
                        {...nameField}
                        onChange={(event: ChangeEvent<HTMLInputElement>) => {
                          if (formState.errors.name?.type === 'server') {
                            clearErrors('name');
                          }
                          void nameField.onChange(event).then(() => trigger('name'));
                        }}
                      />
                      {formState.errors.name ? (
                        <p className="text-xs text-red-700" role="alert">
                          {formState.errors.name.message}
                        </p>
                      ) : null}
                    </Field>
                    <div className="space-y-1.5">
                      <div className="flex min-h-5 items-center justify-between gap-2">
                        <Label htmlFor="mcp-catalog-key" className="font-medium">
                          {localize('com_ui_mcp_service_identifier')}
                          {!catalog && (
                            <span aria-hidden="true" className="ml-0.5 text-red-500">
                              *
                            </span>
                          )}
                        </Label>
                      </div>
                      <Input
                        id="mcp-catalog-key"
                        readOnly={Boolean(catalog)}
                        aria-required={!catalog}
                        autoComplete="off"
                        placeholder="rate-xx-xx"
                        className="min-w-0 font-mono text-xs read-only:cursor-default read-only:bg-surface-secondary read-only:text-text-secondary"
                        aria-invalid={formState.errors.key ? 'true' : 'false'}
                        aria-describedby="mcp-catalog-key-hint"
                        {...register('key', {
                          validate: (value) =>
                            Boolean(catalog) ||
                            MCPServiceIdentifierSchema.safeParse(value).success ||
                            localize('com_ui_mcp_service_identifier_invalid'),
                        })}
                      />
                      <p
                        id="mcp-catalog-key-hint"
                        className="text-xs leading-5 text-text-secondary"
                      >
                        {localize(
                          catalog
                            ? 'com_ui_mcp_service_identifier_immutable'
                            : 'com_ui_mcp_service_identifier_create_hint',
                        )}
                      </p>
                      {formState.errors.key && (
                        <p role="alert" className="text-xs text-red-700">
                          {formState.errors.key.message}
                        </p>
                      )}
                    </div>
                  </div>
                </ResourceIdentity>
                <Field label={localize('com_ui_description')} htmlFor="mcp-catalog-description">
                  <AutoResizeTextarea
                    id="mcp-catalog-description"
                    rows={3}
                    sizingValue={description}
                    className="lorehelm-quiet-textarea w-full rounded-lg border border-border-light bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground"
                    placeholder={localize('com_ui_mcp_description_placeholder')}
                    {...register('description')}
                  />
                  <p className="text-xs leading-5 text-text-secondary">
                    {localize('com_ui_mcp_description_hint')}
                  </p>
                </Field>
              </div>
            </section>

            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-text-primary">
                {localize('com_ui_mcp_connection')}
              </h3>
              <div className="rounded-lg border border-border-light p-4">
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(260px,0.45fr)]">
                  <Field
                    label={localize('com_ui_mcp_endpoint_url')}
                    htmlFor="mcp-catalog-url"
                    required
                  >
                    <Input
                      id="mcp-catalog-url"
                      aria-label={localize('com_ui_mcp_endpoint_url')}
                      placeholder="https://mcp.example.com/mcp"
                      {...register('url', { required: localize('com_ui_required_field') })}
                    />
                    <MCPNetworkAccessHint url={url} scope="PLATFORM" enabled={open} />
                  </Field>
                  <fieldset className="space-y-1.5">
                    <Label id="mcp-catalog-transport-label">
                      {localize('com_ui_mcp_transport')}
                    </Label>
                    <Radio
                      options={transportOptions}
                      value={transport}
                      onChange={(value) => setValue('transport', value as TransportType)}
                      fullWidth
                      aria-labelledby="mcp-catalog-transport-label"
                    />
                  </fieldset>
                </div>
              </div>
            </section>

            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-text-primary">
                {localize('com_ui_authentication')}
              </h3>
              <div className="space-y-4 rounded-lg border border-border-light p-4">
                <fieldset className="space-y-1.5">
                  <Label id="mcp-catalog-auth-label" className="text-sm font-medium">
                    {localize('com_ui_mcp_auth_kind')}
                  </Label>
                  <Radio
                    options={authOptions}
                    value={authType}
                    onChange={(value) => setValue('authType', value as AuthType)}
                    fullWidth
                    aria-labelledby="mcp-catalog-auth-label"
                  />
                </fieldset>

                {authType === 'header_key' ? (
                  <MCPHeaderCredentialEditor
                    idPrefix="mcp-catalog"
                    credentialSource={credentialSource}
                    onCredentialSourceChange={(value) => setValue('credentialSource', value)}
                    previousCredentialSource={previousCredentialSource}
                    headerTarget={headerTarget}
                    onHeaderTargetChange={(nextTarget) => {
                      setValue('apiKey', '');
                      setValue('headerTarget', nextTarget);
                      if (nextTarget === 'authorization') {
                        setValue(
                          'authorizationValueFormat',
                          persistedHeader?.mode === 'authorization'
                            ? (persistedHeader.authorizationFormat ?? 'bearer')
                            : 'bearer',
                        );
                      } else if (nextTarget === 'custom') {
                        setValue(
                          'customHeader',
                          persistedHeader?.mode === 'custom' ? persistedHeader.headerName : '',
                        );
                      }
                    }}
                    authorizationValueFormat={authorizationValueFormat}
                    onAuthorizationValueFormatChange={(value) => {
                      setValue('apiKey', '');
                      setValue('authorizationValueFormat', value);
                    }}
                    customHeaderInput={
                      <Field
                        label={localize('com_ui_mcp_custom_header_name')}
                        htmlFor="mcp-catalog-custom-header"
                        required
                      >
                        <Input
                          id="mcp-catalog-custom-header"
                          aria-label={localize('com_ui_mcp_custom_header_name')}
                          placeholder="X-Api-Key"
                          {...register('customHeader', {
                            validate: (value, current) =>
                              current.authType !== 'header_key' ||
                              current.headerTarget !== 'custom' ||
                              Boolean(value) ||
                              localize('com_ui_required_field'),
                          })}
                        />
                      </Field>
                    }
                    staticSecretInput={
                      <Field
                        label={localize('com_ui_mcp_secret')}
                        htmlFor="mcp-catalog-api-key"
                        required={!selectedHeaderIsConfigured}
                      >
                        <WriteOnlySecretInput
                          id="mcp-catalog-api-key"
                          aria-label={localize('com_ui_mcp_secret')}
                          configured={selectedHeaderIsConfigured}
                          onCancelReplace={() => {
                            setValue('apiKey', '');
                            clearErrors('apiKey');
                          }}
                          operation={apiKeyOperation}
                          onOperationChange={(operation) => {
                            if (operation === 'DELETE') setValue('apiKey', '');
                            setValue('apiKeyOperation', operation, { shouldDirty: true });
                            clearErrors('apiKey');
                          }}
                          resetKey={`${catalog?._id ?? 'create'}:${open}:${headerTarget}:${authorizationValueFormat}`}
                          onReveal={selectedHeaderIsConfigured ? revealHeaderSecret : undefined}
                          autoComplete="new-password"
                          controlsOnHover
                          {...register('apiKey', {
                            validate: (value, current) =>
                              current.authType !== 'header_key' ||
                              current.credentialSource !== 'STATIC' ||
                              Boolean(value) ||
                              (selectedHeaderIsConfigured &&
                                current.apiKeyOperation !== 'DELETE') ||
                              localize('com_ui_mcp_static_secret_required'),
                          })}
                        />
                        {formState.errors.apiKey ? (
                          <p role="alert" className="text-xs text-text-destructive">
                            {formState.errors.apiKey.message}
                          </p>
                        ) : null}
                      </Field>
                    }
                    clientCredentialsFields={
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field
                          label={localize('com_ui_token_url')}
                          htmlFor="mcp-catalog-cc-token-url"
                          required
                        >
                          <Input
                            id="mcp-catalog-cc-token-url"
                            aria-label={localize('com_ui_token_url')}
                            type="url"
                            {...register('tokenUrl', {
                              validate: (value, current) =>
                                current.authType !== 'header_key' ||
                                current.credentialSource !== 'OAUTH2_CLIENT_CREDENTIALS' ||
                                Boolean(value) ||
                                localize('com_ui_required_field'),
                            })}
                          />
                        </Field>
                        <Field
                          label={localize('com_ui_client_id')}
                          htmlFor="mcp-catalog-cc-client-id"
                          required
                        >
                          <Input
                            id="mcp-catalog-cc-client-id"
                            aria-label={localize('com_ui_client_id')}
                            {...register('clientId', {
                              validate: (value, current) =>
                                current.authType !== 'header_key' ||
                                current.credentialSource !== 'OAUTH2_CLIENT_CREDENTIALS' ||
                                Boolean(value) ||
                                localize('com_ui_required_field'),
                            })}
                          />
                        </Field>
                        <Field
                          label={localize('com_ui_client_secret')}
                          htmlFor="mcp-catalog-cc-client-secret"
                          required={!hasStoredClientSecret}
                        >
                          <WriteOnlySecretInput
                            id="mcp-catalog-cc-client-secret"
                            aria-label={localize('com_ui_client_secret')}
                            configured={hasStoredClientSecret}
                            onCancelReplace={() => {
                              setValue('clientSecret', '');
                              clearErrors('clientSecret');
                            }}
                            resetKey={`${catalog?._id ?? 'create'}:${open}:${credentialSource}`}
                            autoComplete="new-password"
                            controlsOnHover
                            {...register('clientSecret', {
                              validate: (value, current) =>
                                current.authType !== 'header_key' ||
                                current.credentialSource !== 'OAUTH2_CLIENT_CREDENTIALS' ||
                                hasStoredClientSecret ||
                                Boolean(value) ||
                                localize('com_ui_required_field'),
                            })}
                          />
                        </Field>
                        <Field
                          label={localize('com_ui_mcp_token_scope')}
                          htmlFor="mcp-catalog-cc-scope"
                        >
                          <Input id="mcp-catalog-cc-scope" {...register('tokenScope')} />
                        </Field>
                      </div>
                    }
                  />
                ) : null}

                {authType === 'basic' ? (
                  <div className="grid gap-3 rounded-lg bg-surface-secondary p-3 sm:grid-cols-2">
                    <Field
                      label={localize('com_ui_mcp_basic_username')}
                      htmlFor="mcp-catalog-basic-username"
                      required={!hasStoredBasicCredential}
                    >
                      <Input
                        id="mcp-catalog-basic-username"
                        aria-label={localize('com_ui_mcp_basic_username')}
                        autoComplete="off"
                        placeholder={
                          hasStoredBasicCredential
                            ? localize('com_ui_leave_blank_to_keep')
                            : undefined
                        }
                        {...register('basicUsername', {
                          validate: (value, current) =>
                            current.authType !== 'basic' ||
                            hasStoredBasicCredential ||
                            Boolean(value) ||
                            localize('com_ui_required_field'),
                        })}
                      />
                    </Field>
                    <Field
                      label={localize('com_auth_password')}
                      htmlFor="mcp-catalog-basic-password"
                      required={!hasStoredBasicCredential}
                    >
                      <WriteOnlySecretInput
                        id="mcp-catalog-basic-password"
                        aria-label={localize('com_auth_password')}
                        configured={hasStoredBasicCredential}
                        onCancelReplace={() => {
                          setValue('basicPassword', '');
                          clearErrors('basicPassword');
                        }}
                        resetKey={`${catalog?._id ?? 'create'}:${open}`}
                        autoComplete="new-password"
                        controlsOnHover
                        {...register('basicPassword', {
                          validate: (value, current) =>
                            current.authType !== 'basic' ||
                            hasStoredBasicCredential ||
                            Boolean(value) ||
                            localize('com_ui_required_field'),
                        })}
                      />
                    </Field>
                  </div>
                ) : null}

                {authType === 'oauth' ? (
                  <div className="grid gap-3 rounded-lg bg-surface-secondary p-3 sm:grid-cols-2">
                    <Field label={localize('com_ui_client_id')} htmlFor="mcp-catalog-client-id">
                      <SecretInput
                        id="mcp-catalog-client-id"
                        autoComplete="new-password"
                        controlsOnHover
                        {...register('oauthClientId')}
                      />
                    </Field>
                    <Field
                      label={localize('com_ui_client_secret')}
                      htmlFor="mcp-catalog-client-secret"
                    >
                      <WriteOnlySecretInput
                        id="mcp-catalog-client-secret"
                        configured={hasStoredOAuthSecret}
                        onCancelReplace={() => {
                          setValue('oauthClientSecret', '');
                          clearErrors('oauthClientSecret');
                        }}
                        resetKey={`${catalog?._id ?? 'create'}:${open}`}
                        autoComplete="new-password"
                        controlsOnHover
                        {...register('oauthClientSecret')}
                      />
                    </Field>
                    <Field label={localize('com_ui_auth_url')} htmlFor="mcp-catalog-auth-url">
                      <Input id="mcp-catalog-auth-url" {...register('oauthAuthorizationUrl')} />
                    </Field>
                    <Field label={localize('com_ui_token_url')} htmlFor="mcp-catalog-token-url">
                      <Input id="mcp-catalog-token-url" {...register('oauthTokenUrl')} />
                    </Field>
                    <Field label={localize('com_ui_scope')} htmlFor="mcp-catalog-scope">
                      <Input id="mcp-catalog-scope" {...register('oauthScope')} />
                    </Field>
                  </div>
                ) : null}
              </div>
            </section>
          </form>
        }
        buttons={
          <Button
            type="submit"
            variant="submit"
            form="mcp-catalog-form"
            disabled={saving || uploadingIcon}
          >
            {saving || uploadingIcon ? <Spinner className="size-4" /> : actionLabel}
          </Button>
        }
      />
    </OGDialog>
  );
}

function Field({
  label,
  htmlFor,
  required = false,
  children,
}: {
  label: string;
  htmlFor: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="font-medium">
        {label}
        {required && (
          <span aria-hidden="true" className="ml-0.5 text-red-500">
            *
          </span>
        )}
      </Label>
      {children}
    </div>
  );
}
