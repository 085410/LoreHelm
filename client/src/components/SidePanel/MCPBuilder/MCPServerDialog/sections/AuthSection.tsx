import { useEffect, useMemo, useState } from 'react';
import { Copy, CopyCheck } from 'lucide-react';
import { useFormContext, useWatch } from 'react-hook-form';
import { dataService } from '@lorehelm/data-provider';
import { Input, Label, Radio, SecretInput, useToastContext } from '@lorehelm/client';
import { AuthTypeEnum } from '../hooks/useMCPServerForm';
import type {
  AuthorizationValueFormat,
  HeaderTarget,
  MCPServerFormData,
} from '../hooks/useMCPServerForm';
import { useCopyToClipboard, useLocalize } from '~/hooks';
import WriteOnlySecretInput from '~/components/ui/WriteOnlySecretInput';
import MCPHeaderCredentialEditor from '~/components/MCP/MCPHeaderCredentialEditor';
import { isPersistedMCPHeaderSelection } from '~/utils/mcpCredentials';
import type { MCPPersistedHeaderCredential } from '~/utils/mcpCredentials';
import { cn } from '~/utils';

interface AuthSectionProps {
  isEditMode: boolean;
  serverName?: string;
  serverId?: string;
  hasStoredAdminCredential?: boolean;
  hasStoredBasicCredential?: boolean;
  hasStoredClientSecret?: boolean;
  hasStoredOAuthCredential?: boolean;
  persistedHeaderCredential?: MCPPersistedHeaderCredential | null;
}

export default function AuthSection({
  isEditMode,
  serverName,
  serverId,
  hasStoredAdminCredential = false,
  hasStoredBasicCredential = false,
  hasStoredClientSecret = false,
  hasStoredOAuthCredential = false,
  persistedHeaderCredential = null,
}: AuthSectionProps) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const {
    register,
    setValue,
    clearErrors,
    formState: { errors },
  } = useFormContext<MCPServerFormData>();
  const [isCopying, setIsCopying] = useState(false);
  const authType = useWatch<MCPServerFormData, 'auth.auth_type'>({
    name: 'auth.auth_type',
  }) as AuthTypeEnum;
  const headerTarget = useWatch<MCPServerFormData, 'auth.header_target'>({
    name: 'auth.header_target',
  }) as HeaderTarget;
  const authorizationValueFormat = useWatch<MCPServerFormData, 'auth.authorization_value_format'>({
    name: 'auth.authorization_value_format',
  }) as AuthorizationValueFormat;
  const customHeaderName = useWatch<MCPServerFormData, 'auth.api_key_custom_header'>({
    name: 'auth.api_key_custom_header',
  });
  const credentialSource = useWatch<MCPServerFormData, 'auth.credential_source'>({
    name: 'auth.credential_source',
  });
  const apiKeyOperation = useWatch<MCPServerFormData, 'auth.api_key_operation'>({
    name: 'auth.api_key_operation',
  });
  useEffect(() => {
    clearErrors('auth');
  }, [authType, credentialSource, clearErrors]);

  const selectedHeaderIsConfigured = Boolean(
    !hasStoredClientSecret &&
      hasStoredAdminCredential &&
      isPersistedMCPHeaderSelection(
        persistedHeaderCredential,
        headerTarget || 'x-api-key',
        authorizationValueFormat || 'bearer',
        customHeaderName ?? '',
      ),
  );
  let previousCredentialSource: 'STATIC' | 'OAUTH2_CLIENT_CREDENTIALS' | undefined;
  if (hasStoredAdminCredential && !hasStoredBasicCredential) previousCredentialSource = 'STATIC';
  if (hasStoredClientSecret) previousCredentialSource = 'OAUTH2_CLIENT_CREDENTIALS';
  const redirectUri = serverName
    ? `${window.location.origin}/api/mcp/${serverName}/oauth/callback`
    : '';
  const copyLink = useCopyToClipboard({ text: redirectUri });

  const revealHeaderSecret = async (): Promise<string> => {
    if (!serverId) {
      throw new Error('Server ID is required');
    }
    const result = await dataService.revealTenantMCPServerSecret(serverId);
    return result.secret;
  };

  const authTypeOptions = useMemo(
    () => [
      { value: AuthTypeEnum.None, label: localize('com_ui_mcp_auth_none') },
      { value: AuthTypeEnum.ServiceHttp, label: localize('com_ui_mcp_auth_header_key') },
      { value: AuthTypeEnum.BasicAuth, label: 'Basic Auth' },
      { value: AuthTypeEnum.OAuth, label: 'OAuth 2.0' },
    ],
    [localize],
  );
  // OBO remains a supported backend configuration, but LoreHelm v1 does not expose it.
  if (authType === AuthTypeEnum.OBO) {
    return null;
  }

  return (
    <div className="space-y-3">
      <fieldset className="space-y-1.5">
        <legend>
          <Label id="auth-type-label" className="text-sm font-medium">
            {localize('com_ui_mcp_auth_kind')}
          </Label>
        </legend>
        <Radio
          options={authTypeOptions}
          value={authType || AuthTypeEnum.None}
          onChange={(value) => setValue('auth.auth_type', value as AuthTypeEnum)}
          fullWidth
          aria-labelledby="auth-type-label"
        />
      </fieldset>

      {authType === AuthTypeEnum.ServiceHttp ? (
        <MCPHeaderCredentialEditor
          idPrefix="tenant-mcp"
          credentialSource={credentialSource || 'STATIC'}
          previousCredentialSource={previousCredentialSource}
          onCredentialSourceChange={(value) => setValue('auth.credential_source', value)}
          headerTarget={headerTarget || 'x-api-key'}
          onHeaderTargetChange={(nextTarget) => {
            setValue('auth.api_key', '');
            setValue('auth.header_target', nextTarget);
            if (nextTarget === 'authorization') {
              setValue(
                'auth.authorization_value_format',
                persistedHeaderCredential?.mode === 'authorization'
                  ? (persistedHeaderCredential.authorizationFormat ?? 'bearer')
                  : 'bearer',
              );
            } else if (nextTarget === 'custom') {
              setValue(
                'auth.api_key_custom_header',
                persistedHeaderCredential?.mode === 'custom'
                  ? persistedHeaderCredential.headerName
                  : '',
              );
            }
          }}
          authorizationValueFormat={authorizationValueFormat || 'bearer'}
          onAuthorizationValueFormatChange={(value) => {
            setValue('auth.api_key', '');
            setValue('auth.authorization_value_format', value);
          }}
          customHeaderInput={
            <div className="space-y-1.5">
              <Label htmlFor="custom_header" className="text-sm font-medium">
                {localize('com_ui_mcp_custom_header_name')}
                <RequiredMark />
              </Label>
              <Input
                id="custom_header"
                aria-label={localize('com_ui_mcp_custom_header_name')}
                placeholder="X-Api-Key"
                {...register('auth.api_key_custom_header', {
                  validate: (value, current) =>
                    current.auth.auth_type !== AuthTypeEnum.ServiceHttp ||
                    current.auth.header_target !== 'custom' ||
                    Boolean(value) ||
                    localize('com_ui_field_required'),
                })}
              />
            </div>
          }
          staticSecretInput={
            <div className="space-y-1.5">
              <Label htmlFor="api_key" className="text-sm font-medium">
                {localize('com_ui_mcp_secret')}
                {(!selectedHeaderIsConfigured || apiKeyOperation === 'DELETE') && <RequiredMark />}
              </Label>
              <WriteOnlySecretInput
                id="api_key"
                aria-label={localize('com_ui_mcp_secret')}
                configured={selectedHeaderIsConfigured}
                onCancelReplace={() => {
                  setValue('auth.api_key', '');
                  clearErrors('auth.api_key');
                }}
                operation={apiKeyOperation}
                onOperationChange={(operation) => {
                  if (operation === 'DELETE') setValue('auth.api_key', '');
                  setValue('auth.api_key_operation', operation, { shouldDirty: true });
                  clearErrors('auth.api_key');
                }}
                resetKey={`${serverName ?? 'create'}:${headerTarget}:${authorizationValueFormat}`}
                onReveal={selectedHeaderIsConfigured ? revealHeaderSecret : undefined}
                autoComplete="new-password"
                controlsOnHover
                aria-invalid={errors.auth?.api_key ? 'true' : 'false'}
                {...register('auth.api_key', {
                  validate: (value, current) =>
                    current.auth.auth_type !== AuthTypeEnum.ServiceHttp ||
                    current.auth.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' ||
                    Boolean(value) ||
                    (selectedHeaderIsConfigured && current.auth.api_key_operation !== 'DELETE') ||
                    localize('com_ui_mcp_static_secret_required'),
                })}
              />
              {errors.auth?.api_key ? (
                <p role="alert" className="text-xs text-text-destructive">
                  {errors.auth.api_key.message || localize('com_ui_field_required')}
                </p>
              ) : null}
            </div>
          }
          clientCredentialsFields={
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="tenant-token-url">
                  {localize('com_ui_token_url')}
                  <RequiredMark />
                </Label>
                <Input
                  id="tenant-token-url"
                  aria-label={localize('com_ui_token_url')}
                  type="url"
                  {...register('auth.token_url', {
                    validate: (value, current) =>
                      current.auth.auth_type !== AuthTypeEnum.ServiceHttp ||
                      current.auth.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' ||
                      Boolean(value) ||
                      localize('com_ui_field_required'),
                  })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tenant-client-id">
                  {localize('com_ui_client_id')}
                  <RequiredMark />
                </Label>
                <Input
                  id="tenant-client-id"
                  aria-label={localize('com_ui_client_id')}
                  {...register('auth.client_id', {
                    validate: (value, current) =>
                      current.auth.auth_type !== AuthTypeEnum.ServiceHttp ||
                      current.auth.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' ||
                      Boolean(value) ||
                      localize('com_ui_field_required'),
                  })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tenant-client-secret">
                  {localize('com_ui_client_secret')}
                  {!hasStoredClientSecret && <RequiredMark />}
                </Label>
                <WriteOnlySecretInput
                  id="tenant-client-secret"
                  aria-label={localize('com_ui_client_secret')}
                  configured={hasStoredClientSecret}
                  onCancelReplace={() => {
                    setValue('auth.client_secret', '');
                    clearErrors('auth.client_secret');
                  }}
                  resetKey={`${serverName ?? 'create'}:${credentialSource}`}
                  autoComplete="new-password"
                  controlsOnHover
                  {...register('auth.client_secret', {
                    validate: (value, current) =>
                      current.auth.auth_type !== AuthTypeEnum.ServiceHttp ||
                      current.auth.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' ||
                      hasStoredClientSecret ||
                      Boolean(value) ||
                      localize('com_ui_field_required'),
                  })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tenant-token-scope">{localize('com_ui_mcp_token_scope')}</Label>
                <Input id="tenant-token-scope" {...register('auth.token_scope')} />
              </div>
            </div>
          }
        />
      ) : null}

      {authType === AuthTypeEnum.BasicAuth ? (
        <div className="grid gap-3 rounded-lg border border-border-light p-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="basic_username" className="text-sm font-medium">
              {localize('com_ui_mcp_basic_username')}
              {!hasStoredBasicCredential && <RequiredMark />}
            </Label>
            <Input
              id="basic_username"
              aria-label={localize('com_ui_mcp_basic_username')}
              autoComplete="off"
              placeholder={
                hasStoredBasicCredential ? localize('com_ui_leave_blank_to_keep') : undefined
              }
              aria-invalid={errors.auth?.basic_username ? 'true' : 'false'}
              {...register('auth.basic_username', {
                validate: (value, current) =>
                  current.auth.auth_type !== AuthTypeEnum.BasicAuth ||
                  Boolean(value) ||
                  (hasStoredBasicCredential && !current.auth.basic_password) ||
                  localize('com_ui_field_required'),
              })}
            />
            {errors.auth?.basic_username ? (
              <p role="alert" className="text-xs text-text-destructive">
                {localize('com_ui_field_required')}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="basic_password" className="text-sm font-medium">
              {localize('com_auth_password')}
              {!hasStoredBasicCredential && <RequiredMark />}
            </Label>
            <WriteOnlySecretInput
              id="basic_password"
              aria-label={localize('com_auth_password')}
              configured={hasStoredBasicCredential}
              onCancelReplace={() => {
                setValue('auth.basic_password', '');
                clearErrors('auth.basic_password');
              }}
              resetKey={serverName}
              autoComplete="new-password"
              controlsOnHover
              aria-invalid={errors.auth?.basic_password ? 'true' : 'false'}
              {...register('auth.basic_password', {
                validate: (value, current) =>
                  current.auth.auth_type !== AuthTypeEnum.BasicAuth ||
                  Boolean(value) ||
                  (hasStoredBasicCredential && !current.auth.basic_username) ||
                  localize('com_ui_field_required'),
              })}
            />
            {errors.auth?.basic_password ? (
              <p role="alert" className="text-xs text-text-destructive">
                {localize('com_ui_field_required')}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {authType === AuthTypeEnum.OAuth ? (
        <div className="space-y-3 rounded-lg border border-border-light p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="oauth_client_id" className="text-sm font-medium">
                {localize('com_ui_client_id')}
                {!isEditMode && <RequiredMark />}
              </Label>
              <SecretInput
                id="oauth_client_id"
                aria-label={localize('com_ui_client_id')}
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                controlsOnHover
                placeholder={isEditMode ? localize('com_ui_leave_blank_to_keep') : ''}
                aria-invalid={errors.auth?.oauth_client_id ? 'true' : 'false'}
                {...register('auth.oauth_client_id', {
                  validate: (value, current) =>
                    current.auth.auth_type !== AuthTypeEnum.OAuth ||
                    isEditMode ||
                    Boolean(value) ||
                    localize('com_ui_field_required'),
                })}
                className={cn(errors.auth?.oauth_client_id && 'border-border-destructive')}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="oauth_client_secret" className="text-sm font-medium">
                {localize('com_ui_client_secret')}
              </Label>
              <WriteOnlySecretInput
                id="oauth_client_secret"
                configured={hasStoredOAuthCredential}
                onCancelReplace={() => {
                  setValue('auth.oauth_client_secret', '');
                  clearErrors('auth.oauth_client_secret');
                }}
                resetKey={serverName}
                controlsOnHover
                {...register('auth.oauth_client_secret')}
              />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="oauth_authorization_url" className="text-sm font-medium">
                {localize('com_ui_auth_url')}
              </Label>
              <Input
                id="oauth_authorization_url"
                placeholder="https://..."
                {...register('auth.oauth_authorization_url')}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="oauth_token_url" className="text-sm font-medium">
                {localize('com_ui_token_url')}
              </Label>
              <Input
                id="oauth_token_url"
                placeholder="https://..."
                {...register('auth.oauth_token_url')}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="oauth_scope" className="text-sm font-medium">
              {localize('com_ui_scope')}
            </Label>
            <Input id="oauth_scope" placeholder="read write" {...register('auth.oauth_scope')} />
          </div>

          {isEditMode && redirectUri ? (
            <div className="space-y-1.5">
              <Label htmlFor="auth-redirect-uri" className="text-sm font-medium">
                {localize('com_ui_redirect_uri')}
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="auth-redirect-uri"
                  type="text"
                  readOnly
                  value={redirectUri}
                  className="flex-1 text-xs text-text-secondary"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (isCopying) return;
                    showToast({ message: localize('com_ui_copied_to_clipboard') });
                    copyLink(setIsCopying);
                  }}
                  className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border-light text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
                  aria-label={localize('com_ui_copy_link')}
                >
                  {isCopying ? <CopyCheck className="size-4" /> : <Copy className="size-4" />}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RequiredMark() {
  return (
    <span aria-hidden="true" className="ml-0.5 text-red-500">
      *
    </span>
  );
}
