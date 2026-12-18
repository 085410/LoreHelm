import { useEffect, useMemo, useCallback, useState, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { normalizeMCPServiceDisplayName } from '@lorehelm/data-provider';
import {
  useCreateMCPServerMutation,
  useUpdateMCPServerMutation,
  useDeleteMCPServerMutation,
} from '~/data-provider/MCP';
import { useToastContext } from '@lorehelm/client';
import { useLocalize } from '~/hooks';
import { encodeBasicCredential, getPersistedMCPHeaderCredential } from '~/utils/mcpCredentials';
import { withMCPIdentity } from '~/utils/mcpIdentity';
import { extractServerNameFromUrl, isValidUrl, normalizeUrl } from '../utils/urlUtils';
import type { MCPServerDefinition } from '~/hooks';

// Auth type enum
export enum AuthTypeEnum {
  None = 'none',
  ServiceHttp = 'service_http',
  BasicAuth = 'basic_auth',
  OAuth = 'oauth',
  OBO = 'obo',
}

// Authorization type enum
export enum AuthorizationTypeEnum {
  Basic = 'basic',
  Bearer = 'bearer',
  Custom = 'custom',
}

export type HeaderTarget = 'x-api-key' | 'authorization' | 'custom';
export type AuthorizationValueFormat = 'bearer' | 'direct';

// Auth configuration interface
export interface AuthConfig {
  auth_type: AuthTypeEnum;
  api_key?: string;
  api_key_operation?: 'KEEP' | 'REPLACE' | 'DELETE';
  api_key_source?: 'admin' | 'user';
  api_key_authorization_type?: AuthorizationTypeEnum;
  api_key_custom_header?: string;
  header_target?: HeaderTarget;
  authorization_value_format?: AuthorizationValueFormat;
  credential_source?: 'STATIC' | 'OAUTH2_CLIENT_CREDENTIALS';
  token_url?: string;
  client_id?: string;
  client_secret?: string;
  token_scope?: string;
  basic_username?: string;
  basic_password?: string;
  oauth_client_id?: string;
  oauth_client_secret?: string;
  oauth_authorization_url?: string;
  oauth_token_url?: string;
  oauth_scope?: string;
  obo_scopes?: string;
  server_id?: string;
}

// Form data interface
export interface MCPServerFormData {
  configVersion?: number;
  serverName: string;
  title: string;
  description?: string;
  icon?: string;
  url: string;
  type: 'streamable-http' | 'sse';
  auth: AuthConfig;
  /** Legacy UI-only acknowledgement; no longer rendered or persisted. */
  trust?: boolean;
}

export function buildMCPServerConfig(formData: MCPServerFormData): Record<string, unknown> {
  const config: Record<string, unknown> = {
    type: formData.type,
    url: formData.url,
    title: normalizeMCPServiceDisplayName(formData.title),
    ...(formData.description && { description: formData.description }),
    ...(formData.icon && { iconPath: formData.icon }),
  };

  if (
    formData.auth.auth_type === AuthTypeEnum.OAuth &&
    (formData.auth.oauth_client_id ||
      formData.auth.oauth_client_secret ||
      formData.auth.oauth_authorization_url ||
      formData.auth.oauth_token_url ||
      formData.auth.oauth_scope)
  ) {
    config.oauth = {
      ...(formData.auth.oauth_client_id && { client_id: formData.auth.oauth_client_id }),
      ...(formData.auth.oauth_client_secret && {
        client_secret: formData.auth.oauth_client_secret,
      }),
      ...(formData.auth.oauth_authorization_url && {
        authorization_url: formData.auth.oauth_authorization_url,
      }),
      ...(formData.auth.oauth_token_url && { token_url: formData.auth.oauth_token_url }),
      ...(formData.auth.oauth_scope && { scope: formData.auth.oauth_scope }),
    };
  }

  if (formData.auth.auth_type === AuthTypeEnum.ServiceHttp) {
    const dynamic = formData.auth.credential_source === 'OAUTH2_CLIENT_CREDENTIALS';
    const hasNewSecret = Boolean(formData.auth.api_key);
    const source = dynamic || hasNewSecret ? 'admin' : formData.auth.api_key_source || 'admin';
    const target = formData.auth.header_target || 'x-api-key';
    const authorizationType =
      target === 'authorization' && formData.auth.authorization_value_format === 'bearer'
        ? AuthorizationTypeEnum.Bearer
        : AuthorizationTypeEnum.Custom;
    let customHeader = formData.auth.api_key_custom_header;
    if (target === 'x-api-key') {
      customHeader = 'x-api-key';
    } else if (target === 'authorization') {
      customHeader = 'Authorization';
    }

    config.apiKey = {
      source,
      authorization_type: authorizationType,
      ...(dynamic && {
        credential_source: 'OAUTH2_CLIENT_CREDENTIALS',
        client_credentials: {
          token_url: formData.auth.token_url?.trim(),
          client_id: formData.auth.client_id?.trim(),
          ...(formData.auth.client_secret && { client_secret: formData.auth.client_secret }),
          ...(formData.auth.token_scope?.trim() && { scope: formData.auth.token_scope.trim() }),
        },
      }),
      ...(!dynamic &&
        formData.auth.api_key_operation !== 'DELETE' &&
        source === 'admin' &&
        formData.auth.api_key && { key: formData.auth.api_key }),
      ...(authorizationType === 'custom' && customHeader && { custom_header: customHeader }),
    };
  }

  if (formData.auth.auth_type === AuthTypeEnum.BasicAuth) {
    const username = formData.auth.basic_username || '';
    const password = formData.auth.basic_password || '';
    config.apiKey = {
      source: 'admin',
      authorization_type: AuthorizationTypeEnum.Basic,
      ...(username && password && { key: encodeBasicCredential(username, password) }),
    };
  }

  if (formData.auth.auth_type === AuthTypeEnum.OBO && formData.auth.obo_scopes) {
    config.obo = { scopes: formData.auth.obo_scopes };
  }

  return config;
}

interface UseMCPServerFormProps {
  server?: MCPServerDefinition | null;
  onSuccess?: (serverName: string, isOAuth: boolean) => void;
  onClose?: () => void;
}

export function useMCPServerForm({ server, onSuccess, onClose }: UseMCPServerFormProps) {
  const localize = useLocalize();
  const { showToast } = useToastContext();

  // Mutations
  const createMutation = useCreateMCPServerMutation();
  const updateMutation = useUpdateMCPServerMutation();
  const deleteMutation = useDeleteMCPServerMutation({ serverId: server?.dbId });

  // State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUploadingIcon, setIsUploadingIcon] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const submitting = useRef(false);

  // Check if editing existing server
  const isEditMode = !!server;

  // Default form values
  const defaultValues = useMemo<MCPServerFormData>(() => {
    if (server) {
      let authType = AuthTypeEnum.None;
      if ('obo' in server.config && server.config.obo) {
        authType = AuthTypeEnum.OBO;
      } else if (server.config.oauth) {
        authType = AuthTypeEnum.OAuth;
      } else if ('apiKey' in server.config && server.config.apiKey) {
        authType =
          server.config.apiKey.authorization_type === AuthorizationTypeEnum.Basic
            ? AuthTypeEnum.BasicAuth
            : AuthTypeEnum.ServiceHttp;
      }

      const apiKeyConfig = 'apiKey' in server.config ? server.config.apiKey : undefined;
      const persistedHeader = getPersistedMCPHeaderCredential(apiKeyConfig);

      return {
        serverName: server.serverName,
        configVersion: server.config.configVersion ?? 0,
        title: server.config.title || '',
        description: server.config.description || '',
        url: 'url' in server.config ? server.config.url : '',
        type: (server.config.type as 'streamable-http' | 'sse') || 'streamable-http',
        icon: server.config.iconPath || '',
        auth: {
          auth_type: authType,
          api_key: '', // Never pre-fill secrets
          api_key_operation: 'KEEP',
          api_key_source: (apiKeyConfig?.source as 'admin' | 'user') || 'admin',
          api_key_authorization_type:
            (apiKeyConfig?.authorization_type as AuthorizationTypeEnum) ||
            AuthorizationTypeEnum.Bearer,
          api_key_custom_header:
            persistedHeader?.mode === 'custom' ? persistedHeader.headerName : '',
          header_target: persistedHeader?.mode ?? 'x-api-key',
          authorization_value_format: persistedHeader?.authorizationFormat ?? 'bearer',
          credential_source: apiKeyConfig?.credential_source ?? 'STATIC',
          token_url: apiKeyConfig?.client_credentials?.token_url ?? '',
          client_id: apiKeyConfig?.client_credentials?.client_id ?? '',
          client_secret: '',
          token_scope: apiKeyConfig?.client_credentials?.scope ?? '',
          basic_username: '',
          basic_password: '',
          oauth_client_id: server.config.oauth?.client_id || '',
          oauth_client_secret: '', // Never pre-fill secrets
          oauth_authorization_url: server.config.oauth?.authorization_url || '',
          oauth_token_url: server.config.oauth?.token_url || '',
          oauth_scope: server.config.oauth?.scope || '',
          obo_scopes: 'obo' in server.config && server.config.obo ? server.config.obo.scopes : '',
          server_id: server.serverName,
        },
      };
    }

    return {
      serverName: '',
      title: '',
      description: '',
      url: '',
      type: 'streamable-http',
      icon: '',
      auth: {
        auth_type: AuthTypeEnum.None,
        api_key: '',
        api_key_operation: 'KEEP',
        api_key_source: 'admin',
        api_key_authorization_type: AuthorizationTypeEnum.Bearer,
        api_key_custom_header: '',
        header_target: 'x-api-key',
        authorization_value_format: 'bearer',
        credential_source: 'STATIC',
        token_url: '',
        client_id: '',
        client_secret: '',
        token_scope: '',
        basic_username: '',
        basic_password: '',
        oauth_client_id: '',
        oauth_client_secret: '',
        oauth_authorization_url: '',
        oauth_token_url: '',
        oauth_scope: '',
        obo_scopes: '',
      },
    };
  }, [server]);

  // Form instance
  const methods = useForm<MCPServerFormData>({
    defaultValues,
    mode: 'onChange',
  });

  const { reset, watch, setValue, getValues, setError } = methods;
  const snapshot = useRef(defaultValues);
  snapshot.current = defaultValues;

  // Watch URL for auto-fill
  const watchedUrl = watch('url');

  // Auto-fill title from URL when title is empty
  const handleUrlChange = useCallback(
    (url: string) => {
      const currentTitle = getValues('title');
      if (!currentTitle && url) {
        const normalizedUrl = normalizeUrl(url);
        if (isValidUrl(normalizedUrl)) {
          const suggestedName = extractServerNameFromUrl(normalizedUrl);
          if (suggestedName) {
            setValue('title', suggestedName, { shouldValidate: true });
          }
        }
      }
    },
    [getValues, setValue],
  );

  // Watch for URL changes
  useEffect(() => {
    handleUrlChange(watchedUrl);
  }, [watchedUrl, handleUrlChange]);

  // Reset form when dialog opens
  const resetForm = useCallback(() => {
    if (submitting.current) return;
    reset(snapshot.current);
  }, [reset]);

  // Handle form submission
  const onSubmit = methods.handleSubmit(async (formData: MCPServerFormData) => {
    if (submitting.current || isUploadingIcon) return;
    if (
      formData.auth.auth_type === AuthTypeEnum.ServiceHttp &&
      formData.auth.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' &&
      formData.auth.api_key_operation === 'DELETE' &&
      !formData.auth.api_key
    ) {
      setError('auth.api_key', {
        type: 'manual',
        message: localize('com_ui_mcp_static_secret_required'),
      });
      return;
    }
    submitting.current = true;
    setIsSubmitting(true);
    try {
      const params = { config: buildMCPServerConfig(formData) };
      const result = server
        ? await updateMutation.mutateAsync({
            serverName: server.serverName,
            data: { ...params, expectedConfigVersion: formData.configVersion ?? 0 },
          })
        : await createMutation.mutateAsync(
            withMCPIdentity(params, 'serverName', formData.serverName),
          );
      reset({ ...formData, configVersion: result.configVersion ?? 0 });

      showToast({
        message: server
          ? localize('com_ui_mcp_server_updated')
          : localize('com_ui_mcp_server_created'),
        status: 'success',
      });

      const isOAuth = formData.auth.auth_type === AuthTypeEnum.OAuth;
      onSuccess?.(result.serverName, isOAuth && !server);
    } catch (error: unknown) {
      let errorMessage = localize('com_ui_error');

      if (error && typeof error === 'object' && 'response' in error) {
        const axiosError = error as { response?: { data?: { error?: string } } };
        if (
          [
            'INVALID_MCP_IDENTIFIER',
            'MCP_IDENTIFIER_CONFLICT',
            'MCP_IDENTIFIER_IMMUTABLE',
          ].includes(axiosError.response?.data?.error ?? '')
        ) {
          setError('serverName', {
            type: 'server',
            message: localize(
              axiosError.response?.data?.error === 'MCP_IDENTIFIER_CONFLICT'
                ? 'com_ui_mcp_service_identifier_conflict'
                : 'com_ui_mcp_service_identifier_invalid',
            ),
          });
          return;
        }
        if (axiosError.response?.data?.error === 'CONFIGURATION_CONFLICT') {
          errorMessage = localize('com_ui_configuration_conflict', {
            defaultValue:
              '配置已被其他管理员更新，当前草稿已保留。请重新载入最新配置并合并修改后保存。',
            fallbackLng: [],
          });
        } else if (axiosError.response?.data?.error === 'TENANT_MCP_NAME_CONFLICT') {
          setError('title', {
            type: 'server',
            message: localize('com_ui_mcp_tenant_name_conflict'),
          });
          return;
        } else if (axiosError.response?.data?.error === 'MCP_INSPECTION_FAILED') {
          errorMessage = localize('com_ui_mcp_server_connection_failed');
        } else if (axiosError.response?.data?.error === 'MCP_DOMAIN_NOT_ALLOWED') {
          errorMessage = localize('com_ui_mcp_domain_not_allowed');
        } else if (axiosError.response?.data?.error === 'MCP_PRIVATE_ENDPOINT_NOT_APPROVED') {
          errorMessage = localize('com_ui_mcp_private_endpoint_not_approved_current');
        } else if (axiosError.response?.data?.error) {
          errorMessage = axiosError.response.data.error;
        }
      } else if (error instanceof Error) {
        errorMessage = error.message;
      }

      showToast({
        message: errorMessage,
        status: 'error',
      });
    } finally {
      submitting.current = false;
      setIsSubmitting(false);
    }
  });

  // Handle delete
  const handleDelete = useCallback(async () => {
    if (!server) {
      return;
    }

    setIsDeleting(true);
    try {
      await deleteMutation.mutateAsync(server.serverName);

      showToast({
        message: localize('com_ui_mcp_server_deleted'),
        status: 'success',
      });

      onClose?.();
    } catch (error: unknown) {
      let errorMessage = localize('com_ui_error');

      if (error && typeof error === 'object' && 'response' in error) {
        const axiosError = error as { response?: { data?: { error?: string } } };
        if (axiosError.response?.data?.error) {
          errorMessage = axiosError.response.data.error;
        }
      } else if (error instanceof Error) {
        errorMessage = error.message;
      }

      showToast({
        message: errorMessage,
        status: 'error',
      });
    } finally {
      setIsDeleting(false);
    }
  }, [server, deleteMutation, showToast, localize, onClose]);

  return {
    methods,
    isEditMode,
    isSubmitting,
    isUploadingIcon,
    setIsUploadingIcon,
    isDeleting,
    onSubmit,
    handleDelete,
    resetForm,
    server,
  };
}
