import type { ReactNode } from 'react';
import { Label, Radio } from '@lorehelm/client';
import { useLocalize } from '~/hooks';

export type MCPHeaderTarget = 'x-api-key' | 'authorization' | 'custom';
export type MCPHeaderFormat = 'bearer' | 'direct';
export type MCPDynamicProvider = 'OAUTH2_CLIENT_CREDENTIALS';

type Props = {
  idPrefix: string;
  credentialSource: 'STATIC' | MCPDynamicProvider;
  previousCredentialSource?: 'STATIC' | MCPDynamicProvider;
  onCredentialSourceChange: (value: 'STATIC' | MCPDynamicProvider) => void;
  headerTarget: MCPHeaderTarget;
  onHeaderTargetChange: (value: MCPHeaderTarget) => void;
  authorizationValueFormat: MCPHeaderFormat;
  onAuthorizationValueFormatChange: (value: MCPHeaderFormat) => void;
  customHeaderInput: ReactNode;
  staticSecretInput: ReactNode;
  clientCredentialsFields: ReactNode;
};

export default function MCPHeaderCredentialEditor({
  idPrefix,
  credentialSource,
  previousCredentialSource,
  onCredentialSourceChange,
  headerTarget,
  onHeaderTargetChange,
  authorizationValueFormat,
  onAuthorizationValueFormatChange,
  customHeaderInput,
  staticSecretInput,
  clientCredentialsFields,
}: Props) {
  const localize = useLocalize();
  return (
    <div className="space-y-4 rounded-lg bg-surface-secondary p-3">
      <fieldset className="space-y-1.5">
        <Label id={`${idPrefix}-credential-source-label`}>
          {localize('com_ui_mcp_credential_source')}
        </Label>
        <Radio
          options={[
            { value: 'STATIC', label: localize('com_ui_mcp_static_credential') },
            { value: 'OAUTH2_CLIENT_CREDENTIALS', label: localize('com_ui_mcp_dynamic_token') },
          ]}
          value={credentialSource}
          onChange={(value) => onCredentialSourceChange(value as Props['credentialSource'])}
          fullWidth
          aria-labelledby={`${idPrefix}-credential-source-label`}
        />
      </fieldset>
      {previousCredentialSource && previousCredentialSource !== credentialSource ? (
        <p className="text-xs leading-5 text-text-secondary">
          {localize(
            previousCredentialSource === 'STATIC'
              ? 'com_ui_mcp_static_secret_switch_notice'
              : 'com_ui_mcp_dynamic_secret_switch_notice',
          )}
        </p>
      ) : null}
      <fieldset className="space-y-1.5">
        <Label id={`${idPrefix}-header-name-label`}>{localize('com_ui_mcp_header_name')}</Label>
        <Radio
          options={[
            { value: 'x-api-key', label: 'x-api-key' },
            { value: 'authorization', label: 'Authorization' },
            { value: 'custom', label: localize('com_ui_custom') },
          ]}
          value={headerTarget}
          onChange={(value) => onHeaderTargetChange(value as MCPHeaderTarget)}
          fullWidth
          aria-labelledby={`${idPrefix}-header-name-label`}
        />
      </fieldset>
      {headerTarget === 'custom' && customHeaderInput}
      {headerTarget === 'authorization' && (
        <fieldset className="space-y-1.5">
          <Label id={`${idPrefix}-authorization-value-label`}>
            {localize('com_ui_mcp_authorization_value_format')}
          </Label>
          <Radio
            options={[
              { value: 'bearer', label: localize('com_ui_mcp_auth_bearer_credential') },
              { value: 'direct', label: localize('com_ui_mcp_auth_direct_secret') },
            ]}
            value={authorizationValueFormat}
            onChange={(value) => onAuthorizationValueFormatChange(value as MCPHeaderFormat)}
            fullWidth
            aria-labelledby={`${idPrefix}-authorization-value-label`}
          />
        </fieldset>
      )}
      {credentialSource === 'STATIC' ? (
        staticSecretInput
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label id={`${idPrefix}-provider-label`}>
              {localize('com_ui_mcp_dynamic_provider')}
            </Label>
            <Radio
              options={[{ value: 'OAUTH2_CLIENT_CREDENTIALS', label: 'OAuth2 Client Credentials' }]}
              value="OAUTH2_CLIENT_CREDENTIALS"
              onChange={() => undefined}
              fullWidth
              aria-labelledby={`${idPrefix}-provider-label`}
            />
            <p className="text-xs leading-5 text-text-secondary">
              {localize('com_ui_mcp_oauth2_client_credentials_hint')}
            </p>
          </div>
          {clientCredentialsFields}
        </div>
      )}
    </div>
  );
}
