import { FormProvider, useWatch } from 'react-hook-form';
import { Permissions, PermissionTypes } from '@lorehelm/data-provider';
import { useHasAccess, useLocalize } from '~/hooks';
import type { useMCPServerForm, MCPServerFormData } from './hooks/useMCPServerForm';
import { AuthTypeEnum } from './hooks/useMCPServerForm';
import ConnectionSection from './sections/ConnectionSection';
import BasicInfoSection from './sections/BasicInfoSection';
import TransportSection from './sections/TransportSection';
import AuthSection from './sections/AuthSection';
import { getPersistedMCPHeaderCredential } from '~/utils/mcpCredentials';

interface MCPServerFormProps {
  formHook: ReturnType<typeof useMCPServerForm>;
}

export default function MCPServerForm({ formHook }: MCPServerFormProps) {
  const localize = useLocalize();
  const { methods, isEditMode, server, setIsUploadingIcon } = formHook;

  const canConfigureObo = useHasAccess({
    permissionType: PermissionTypes.MCP_SERVERS,
    permission: Permissions.CONFIGURE_OBO,
  });

  /**
   * Lockdown applies when a user without CONFIGURE_OBO opens an OBO server in
   * edit mode. Mirrors the backend allowlist policy: every field outside title,
   * description, and iconPath is read-only (URL, transport, and auth). Any
   * other change would let the user redirect OBO tokens to an arbitrary endpoint.
   */
  const authType = useWatch<MCPServerFormData, 'auth.auth_type'>({
    control: methods.control,
    name: 'auth.auth_type',
  });
  const isOboLockedReadOnly = isEditMode && authType === AuthTypeEnum.OBO && !canConfigureObo;
  const hasStoredAdminCredential = server?.config.apiKeyConfigured === true;
  const hasStoredClientSecret = Boolean(
    server?.config.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      hasStoredAdminCredential,
  );
  const hasStoredBasicCredential = Boolean(
    server?.config.apiKey?.authorization_type === 'basic' && hasStoredAdminCredential,
  );
  const hasStoredOAuthCredential = server?.config.oauthClientSecretConfigured === true;
  const persistedHeaderCredential = getPersistedMCPHeaderCredential(server?.config.apiKey);

  return (
    <FormProvider {...methods}>
      <div className="lorehelm-mcp-server-form min-w-0 space-y-6 px-1 py-1">
        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-text-primary">
            {localize('com_ui_mcp_basic_information')}
          </h3>
          <div className="space-y-4 rounded-lg border border-border-light p-4">
            <BasicInfoSection isEditMode={isEditMode} onUploadingChange={setIsUploadingIcon} />
          </div>
        </section>
        <fieldset
          disabled={isOboLockedReadOnly}
          className="space-y-3"
          aria-disabled={isOboLockedReadOnly}
        >
          <legend className="mb-4 text-sm font-semibold text-text-primary">
            {localize('com_ui_mcp_connection')}
          </legend>
          <div className="grid gap-3 rounded-lg border border-border-light p-4 sm:grid-cols-[minmax(0,1fr)_minmax(260px,0.45fr)]">
            <ConnectionSection />
            <TransportSection />
          </div>
        </fieldset>
        <fieldset
          disabled={isOboLockedReadOnly}
          className="space-y-3"
          aria-disabled={isOboLockedReadOnly}
        >
          <legend className="mb-3 text-sm font-semibold text-text-primary">
            {localize('com_ui_authentication')}
          </legend>
          <div className="rounded-lg border border-border-light p-4">
            <AuthSection
              isEditMode={isEditMode}
              serverName={server?.serverName}
              serverId={server?.dbId}
              hasStoredAdminCredential={hasStoredAdminCredential}
              hasStoredBasicCredential={hasStoredBasicCredential}
              hasStoredClientSecret={hasStoredClientSecret}
              hasStoredOAuthCredential={hasStoredOAuthCredential}
              persistedHeaderCredential={persistedHeaderCredential}
            />
          </div>
        </fieldset>
      </div>
    </FormProvider>
  );
}
