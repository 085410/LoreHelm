import type { TranslationKeys } from '~/hooks/useLocalize';

const messages: Partial<Record<string, TranslationKeys>> = {
  ONTOLOGY_SETTINGS_CHANGED: 'com_ui_ontology_settings_changed',
  ONTOLOGY_WORKSPACE_REQUIRED: 'com_ui_ontology_workspace_required',
  ONTOLOGY_CREDENTIAL_KEY_REQUIRED: 'com_ui_ontology_credential_key_required',
  ONTOLOGY_UPSTREAM_OWNER_REQUIRED: 'com_ui_ontology_owner_required',
  ONTOLOGY_UPSTREAM_WRONG_WORKSPACE: 'com_ui_ontology_wrong_workspace',
  ONTOLOGY_WIKI_REQUIRED: 'com_ui_ontology_wiki_required',
  ONTOLOGY_SOURCE_ALREADY_CONFIGURED: 'com_ui_ontology_already_configured',
  ONTOLOGY_INVALID_PRINCIPAL: 'com_ui_ontology_invalid_principal',
  ONTOLOGY_PREVIOUS_KEY_NOT_REVOKED: 'com_ui_ontology_previous_key_warning',
};

export function ontologyManagementError(error: unknown): TranslationKeys {
  const code = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  return (
    (typeof code === 'string' && Object.hasOwn(messages, code) ? messages[code] : undefined) ??
    'com_ui_ontology_operation_failed'
  );
}
