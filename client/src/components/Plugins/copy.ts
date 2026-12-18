import type { PluginAudit } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';

export function pluginReasonKey(code: string): TranslationKeys {
  const known: Record<string, TranslationKeys> = {
    REPORT_MODE_REQUIRED: 'com_ui_plugins_report_mode_required',
    SKILL_EXECUTION_REQUESTED: 'com_ui_plugins_execution_requested',
    SKILL_EXECUTION_STARTED: 'com_ui_plugins_execution_started',
    SKILL_EXECUTION_FINISHED: 'com_ui_plugins_execution_finished',
    SKILL_EXECUTION_FAILED: 'com_ui_plugins_execution_failed',
    SKILL_EXECUTION_TIMEOUT: 'com_ui_plugins_execution_timeout',
    EXECUTION_TIMEOUT: 'com_ui_plugins_execution_timeout',
    SKILL_ARTIFACT_PERSISTED: 'com_ui_plugins_artifact_saved',
    SKILL_ARTIFACT_FAILED: 'com_ui_plugins_artifact_failed',
    SKILL_ATTACHMENT_PERSISTED: 'com_ui_plugins_delivered',
    SKILL_EXECUTION_DENIED: 'com_ui_plugins_execution_denied',
    SKILL_ORIGINAL_MISSING: 'com_ui_plugins_original_missing',
    SKILL_INPUT_INVALID: 'com_ui_plugins_input_invalid',
    SKILL_FILE_SCOPE_DENIED: 'com_ui_plugins_file_denied',
    SANDBOX_ISOLATION_NOT_READY: 'com_ui_plugins_backend_isolation',
    SANDBOX_RESOURCE_CONTROL_UNAVAILABLE: 'com_ui_plugins_backend_resource_control',
    SANDBOX_IMAGE_NOT_PINNED: 'com_ui_plugins_backend_profile',
    SANDBOX_PROFILE_MISMATCH: 'com_ui_plugins_backend_profile',
    SANDBOX_PROFILE_PROBE_FAILED: 'com_ui_plugins_backend_profile',
    SANDBOX_REQUEST_TIMEOUT: 'com_ui_plugins_request_timeout',
    SANDBOX_HTTP_401: 'com_ui_plugins_backend_unknown',
    SANDBOX_RESPONSE_INVALID: 'com_ui_plugins_backend_unknown',
    SANDBOX_UNAVAILABLE: 'com_ui_plugins_backend_unavailable',
    SANDBOX_HEALTH_EXPIRED: 'com_ui_plugins_backend_unavailable',
    SANDBOX_JOB_LIMIT: 'com_ui_plugins_execution_limit',
    SANDBOX_TASK_CLOSED: 'com_ui_plugins_task_closed',
    EXECUTION_FAILED: 'com_ui_plugins_execution_failed',
    SANDBOX_JOB_BUSY: 'com_ui_plugins_busy',
    SANDBOX_BUSY: 'com_ui_plugins_busy',
    SANDBOX_CANCELLED: 'com_ui_plugins_cancelled',
    SANDBOX_CONFIGURATION_INVALID: 'com_ui_plugins_backend_unknown',
    SANDBOX_DOCKER_OPERATION_FAILED: 'com_ui_plugins_backend_unavailable',
    SKILL_INPUT_LIMIT: 'com_ui_plugins_execution_limit',
    SKILL_DATA_INPUT_TOO_LARGE: 'com_ui_plugins_execution_limit',
    SKILL_EXECUTION_IDENTITY_REQUIRED: 'com_ui_plugins_identity_required',
    MARKET_RESPONSE_INVALID: 'com_ui_plugins_response_invalid',
    PLUGIN_REQUEST_NETWORK: 'com_ui_plugins_connection_failed',
    PLUGIN_REQUEST_TIMEOUT: 'com_ui_plugins_request_timeout',
    PLUGIN_BUSY: 'com_ui_plugins_busy',
    PLUGIN_IDENTITY_REQUIRED: 'com_ui_plugins_identity_required',
    PLUGIN_RESOURCE_NOT_READABLE: 'com_ui_plugins_resource_scope',
    PLUGIN_RESOURCE_MISSING_OR_TOO_LARGE: 'com_ui_plugins_resource_missing',
    PLUGIN_REFERENCE_INVALID: 'com_ui_plugins_reference_invalid',
    PLUGIN_SNAPSHOT_MISMATCH: 'com_ui_plugins_snapshot_mismatch',
    PLUGIN_CALL_ID_REUSED: 'com_ui_plugins_call_reused',
    MARKET_TARGET_BLOCKED: 'com_ui_plugins_target_blocked',
    MARKET_PROXY_UNSUPPORTED: 'com_ui_plugins_proxy_unsupported',
    VERSION_NOT_LISTED: 'com_ui_plugins_version_not_listed',
    ALREADY_INSTALLED_USE_UPDATE: 'com_ui_plugins_already_installed',

    EXECUTION_BACKEND_NOT_CONFIGURED: 'com_ui_plugins_backend_missing',
    EXECUTION_BACKEND_UNVERIFIED: 'com_ui_plugins_backend_unknown',
    SCRIPT_EXECUTION_REQUIRED: 'com_ui_plugins_scripts_required',
    DEPENDENCIES_UNVERIFIED: 'com_ui_plugins_dependencies_unknown',
    HOST_UNSUPPORTED: 'com_ui_plugins_host_unsupported',
    EXTERNAL_REQUIREMENTS_UNVERIFIED: 'com_ui_plugins_external_unknown',
    LICENSE_UNKNOWN: 'com_ui_plugins_license_unknown',
    MARKET_KEY_REQUIRED: 'com_ui_plugins_market_key',
    MARKET_RATE_LIMITED: 'com_ui_plugins_market_limited',
    MARKET_NOT_FOUND: 'com_ui_plugins_market_not_found',
    MARKET_UNAVAILABLE: 'com_ui_plugins_market_unavailable',
    MARKET_CANCELLED_OR_TIMEOUT: 'com_ui_plugins_market_timeout',
    VERSION_CONTENT_CHANGED: 'com_ui_plugins_version_changed',
    VERSION_MISMATCH: 'com_ui_plugins_version_mismatch',
    FILE_DIGEST_MISMATCH: 'com_ui_plugins_integrity_failed',
    INSTALLATION_CONFLICT: 'com_ui_plugins_conflict',
    PLUGIN_DISABLED: 'com_ui_plugins_disabled_reason',
    PLUGIN_NOT_FOUND: 'com_ui_plugins_not_found',
    PLUGIN_NOT_IN_CURRENT_CATALOG: 'com_ui_plugins_not_in_catalog',
    PLUGIN_NOT_ACTIVATED: 'com_ui_plugins_not_activated',
    PLUGIN_CANCELLED: 'com_ui_plugins_cancelled',
    PLUGIN_CONTEXT_BUDGET_EXCEEDED: 'com_ui_plugins_budget',
    INSTRUCTIONS_LOADED_NO_EXECUTION: 'com_ui_plugins_instructions_loaded',
    ALREADY_LOADED: 'com_ui_plugins_already_loaded',
    MODEL_TOOL_REQUEST: 'com_ui_plugins_model_request',
  };
  if (
    code.startsWith('PACKAGE_') ||
    code.startsWith('MANIFEST_') ||
    code.startsWith('SKILL_FILE_') ||
    code === 'SKILL_FRONTMATTER_INVALID'
  )
    return 'com_ui_plugins_package_invalid';
  return known[code] ?? 'com_ui_plugins_operation_failed';
}

export function pluginStageKey(stage: PluginAudit['stage']): TranslationKeys {
  const keys: Record<PluginAudit['stage'], TranslationKeys> = {
    CANDIDATE: 'com_ui_plugins_stage_candidate',
    SELECTION: 'com_ui_plugins_stage_selection',
    ACTIVATION: 'com_ui_plugins_stage_activation',
    RESOURCE: 'com_ui_plugins_stage_resource',
    EXECUTION: 'com_ui_plugins_stage_execution',
    ARTIFACT: 'com_ui_plugins_stage_artifact',
    DELIVERY: 'com_ui_plugins_stage_delivery',
  };
  return keys[stage];
}
