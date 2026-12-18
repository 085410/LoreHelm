import React, { useMemo, useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Button, useToastContext } from '@lorehelm/client';
import { useWatch, FormProvider } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Tools, SystemRoles, ArtifactModes, WORKFLOW_MAINTENANCE } from '@lorehelm/data-provider';
import type { FieldNamesMarkedBoolean } from 'react-hook-form';
import type { Agent } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import type { AgentForm, StringOption } from '~/common';
import {
  useCreateAgentMutation,
  useUpdateAgentMutation,
  useUploadAgentAvatarMutation,
} from '~/data-provider';
import { canonicalizeAgentSkillBindings, getDefaultAgentFormValues } from '~/utils';
import useAgentEditor from '~/hooks/Agents/useAgentEditor';
import useAgentForm from '~/hooks/Agents/useAgentForm';
import { useSelectAgent, useLocalize, useAuthContext, useAgentModelOptions } from '~/hooks';
import { useAgentPanelContext } from '~/Providers/AgentPanelContext';
import AgentPanelSkeleton from './AgentPanelSkeleton';
import AdvancedPanel from './Advanced/AdvancedPanel';
import { Panel, isEphemeralAgent } from '~/common';
import AgentConfig from './AgentConfig';
import AgentSelect from './AgentSelect';
import AgentFooter from './AgentFooter';
import ModelPanel from './ModelPanel';
import { businessSkillBindingErrorKey } from '~/components/BusinessSkills/copy';

export function getAgentMutationErrorMessage(
  error: unknown,
  fallbackKey: 'com_agents_update_error' | 'com_agents_create_error',
  localize: (key: TranslationKeys, vars?: Record<string, unknown>) => string,
): string {
  const response = (
    error as {
      response?: { data?: { error?: unknown; message?: unknown } };
    }
  )?.response?.data;
  const bindingErrorKey = businessSkillBindingErrorKey(response?.error);
  if (bindingErrorKey) return localize(bindingErrorKey);
  if (response?.error === 'CONFIGURATION_CONFLICT')
    return localize('com_ui_configuration_conflict', {
      defaultValue: '配置已被其他管理员更新，当前草稿已保留。请重新载入最新配置并合并修改后保存。',
      fallbackLng: [],
    });
  if (response?.error === 'AGENT_MODEL_SERVICE_UNAVAILABLE') {
    return localize('com_ui_agent_model_service_unavailable');
  }
  if (typeof response?.message === 'string' && response.message.trim()) {
    return response.message;
  }
  const fallback = localize(fallbackKey);
  const message = error instanceof Error ? error.message : undefined;
  return message ? `${fallback} ${localize('com_ui_error')}: ${message}` : fallback;
}

/**
 * Normalizes the payload sent to the agent update/create endpoints.
 * Handles avatar reset requests for persistent agents independently of avatar uploads.
 * @param {AgentForm} data - Form data from the agent configuration form.
 * @param {string | null} [agent_id] - Agent identifier, if the agent already exists.
 * @returns {{ payload: Partial<AgentForm>; provider: string; model: string }} Payload metadata.
 */
export function composeAgentUpdatePayload(data: AgentForm, agent_id?: string | null) {
  const {
    name,
    artifacts,
    description,
    instructions,
    ontologySourceIds,
    greeting,
    conversation_starters,
    model: _model,
    model_parameters,
    provider: _provider,
    agent_ids,
    edges,
    subagents,
    end_after_tools,
    hide_sequential_outputs,
    recursion_limit,
    category,
    support_contact,
    tool_options,
    skills,
    skills_enabled,
    skillBindings,
    avatar_action: avatarActionState,
  } = data;

  const shouldResetAvatar =
    avatarActionState === 'reset' && Boolean(agent_id) && !isEphemeralAgent(agent_id);
  const model = _model ?? '';
  const provider =
    (typeof _provider === 'string' ? _provider : (_provider as StringOption).value) ?? '';

  return {
    payload: {
      name,
      artifacts:
        artifacts === undefined
          ? undefined
          : (Object.values(ArtifactModes).find((mode) => mode === artifacts) ?? ''),
      description,
      instructions,
      ontologySourceIds,
      greeting,
      conversation_starters,
      model,
      provider,
      model_parameters,
      agent_ids,
      edges,
      subagents,
      end_after_tools,
      hide_sequential_outputs,
      recursion_limit,
      category,
      support_contact,
      tool_options,
      skills,
      skills_enabled,
      toolExecutionMode: data.toolExecutionMode ?? (agent_id ? 'DIRECT_MCP' : 'SKILL_DERIVED'),
      skillBindings: canonicalizeAgentSkillBindings(skillBindings),
      ...(shouldResetAvatar ? { avatar: null } : {}),
    },
    provider,
    model,
  } as const;
}

type UploadAvatarFn = (variables: { agent_id: string; formData: FormData }) => Promise<Agent>;

export interface PersistAvatarChangesParams {
  agentId?: string | null;
  avatarActionState: AgentForm['avatar_action'];
  avatarFile?: File | null;
  uploadAvatar: UploadAvatarFn;
}

/**
 * Uploads a new avatar when the form indicates an avatar upload is pending.
 * The helper ensures we only attempt uploads for persisted agents and when
 * the avatar action is explicitly set to "upload".
 * @returns {Promise<boolean>} Resolves true if an upload occurred, false otherwise.
 */
export async function persistAvatarChanges({
  agentId,
  avatarActionState,
  avatarFile,
  uploadAvatar,
}: PersistAvatarChangesParams): Promise<boolean> {
  if (!agentId || isEphemeralAgent(agentId)) {
    return false;
  }

  if (avatarActionState !== 'upload' || !avatarFile) {
    return false;
  }

  const formData = new FormData();
  formData.append('file', avatarFile, avatarFile.name);

  await uploadAvatar({
    agent_id: agentId,
    formData,
  });

  return true;
}

const AVATAR_ONLY_DIRTY_FIELDS = new Set(['avatar_action', 'avatar_file', 'avatar_preview']);
const IGNORED_DIRTY_FIELDS = new Set(['agent']);

const isNestedDirtyField = (
  value: FieldNamesMarkedBoolean<AgentForm>[keyof AgentForm],
): value is FieldNamesMarkedBoolean<AgentForm> => typeof value === 'object' && value !== null;

const evaluateDirtyFields = (
  fields: FieldNamesMarkedBoolean<AgentForm>,
): { sawDirty: boolean; onlyAvatarDirty: boolean } => {
  let sawDirty = false;

  for (const [key, value] of Object.entries(fields)) {
    if (!value) {
      continue;
    }

    if (IGNORED_DIRTY_FIELDS.has(key)) {
      continue;
    }

    if (isNestedDirtyField(value)) {
      const nested = evaluateDirtyFields(value);
      if (!nested.onlyAvatarDirty) {
        return { sawDirty: true, onlyAvatarDirty: false };
      }
      sawDirty = sawDirty || nested.sawDirty;
      continue;
    }

    sawDirty = true;

    if (AVATAR_ONLY_DIRTY_FIELDS.has(key)) {
      continue;
    }

    return { sawDirty: true, onlyAvatarDirty: false };
  }

  return { sawDirty, onlyAvatarDirty: true };
};

/**
 * Determines whether the dirty form state only contains avatar uploads/resets.
 * This enables short-circuiting the general agent update flow when only the avatar
 * needs to be uploaded.
 */
export const isAvatarUploadOnlyDirty = (
  dirtyFields?: FieldNamesMarkedBoolean<AgentForm>,
): boolean => {
  if (!dirtyFields) {
    return false;
  }

  const result = evaluateDirtyFields(dirtyFields);
  return result.sawDirty && result.onlyAvatarDirty;
};

export default function AgentPanel({
  simplified = false,
  mcpAuthoringMode = 'personal',
  configurationAfter,
  onPersisted,
}: {
  simplified?: boolean;
  mcpAuthoringMode?: 'personal' | 'organization';
  configurationAfter?: ReactNode;
  onPersisted?: (agent: Agent, mode: 'create' | 'update') => Promise<void>;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const messageOptions = (defaultValue: string) =>
    /^zh(?:-|$)/i.test(i18n.language) ? { defaultValue, fallbackLng: [] } : {};
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const {
    activePanel,
    setActivePanel,
    setCurrentAgentId,
    agent_id: current_agent_id,
  } = useAgentPanelContext();

  const { onSelect: onSelectAgent } = useSelectAgent();

  const { models, providers } = useAgentModelOptions();
  const {
    agentQuery,
    canEdit,
    isLoading: editorLoading,
    loadFailed,
  } = useAgentEditor(current_agent_id);
  const workflowUnavailable = WORKFLOW_MAINTENANCE && agentQuery.data?.workflowRequired === true;

  const methods = useAgentForm(agentQuery);

  const {
    control,
    handleSubmit,
    reset,
    getValues,
    setValue,
    formState: { dirtyFields },
  } = methods;
  const [isAvatarUploadInFlight, setIsAvatarUploadInFlight] = useState(false);
  const [isPostSaveInFlight, setIsPostSaveInFlight] = useState(false);
  const uploadAvatarMutation = useUploadAgentAvatarMutation({
    onSuccess: (updatedAgent) => {
      showToast({ message: localize('com_ui_upload_agent_avatar') });

      setValue('avatar_preview', updatedAgent.avatar?.filepath ?? '', { shouldDirty: false });
      setValue('configVersion', updatedAgent.configVersion ?? 0, { shouldDirty: false });
      setValue('avatar_file', null, { shouldDirty: false });
      setValue('avatar_action', null, { shouldDirty: false });

      const agentOption = getValues('agent');
      if (agentOption && typeof agentOption !== 'string') {
        setValue('agent', { ...agentOption, ...updatedAgent }, { shouldDirty: false });
      }
    },
    onError: () => {
      showToast({ message: localize('com_ui_upload_error'), status: 'error' });
    },
  });

  const handleAvatarUpload = useCallback(
    async (agentId?: string | null) => {
      const avatarActionState = getValues('avatar_action');
      const avatarFile = getValues('avatar_file');
      if (!agentId || isEphemeralAgent(agentId) || avatarActionState !== 'upload' || !avatarFile) {
        return false;
      }

      setIsAvatarUploadInFlight(true);
      try {
        let updatedAgent: Agent | undefined;
        await persistAvatarChanges({
          agentId,
          avatarActionState,
          avatarFile,
          uploadAvatar: async (variables) => {
            updatedAgent = await uploadAvatarMutation.mutateAsync(variables);
            return updatedAgent;
          },
        });
        return updatedAgent ?? false;
      } catch (error) {
        console.error('[AgentPanel] Avatar upload failed', error);
        throw error;
      } finally {
        setIsAvatarUploadInFlight(false);
      }
    },
    [getValues, uploadAvatarMutation],
  );
  const agent_id = useWatch({ control, name: 'id' });
  /* Mutations */
  const update = useUpdateAgentMutation({
    onSuccess: async (data) => {
      let persistedAgent = data;
      const avatarActionState = getValues('avatar_action');
      const agentOption = getValues('agent');
      if (agentOption && typeof agentOption !== 'string') {
        setValue('agent', { ...agentOption, ...data }, { shouldDirty: false });
      }
      reset({ ...getValues(), configVersion: data.configVersion ?? 0 });

      try {
        const uploadedAgent = await handleAvatarUpload(data.id ?? agent_id);
        if (uploadedAgent) persistedAgent = uploadedAgent;
      } catch (error) {
        console.error('[AgentPanel] Avatar upload failed after update', error);
        showToast({
          message: localize('com_agents_avatar_upload_error'),
          status: 'error',
        });
      }

      if (avatarActionState === 'reset') {
        setValue('avatar_action', null, { shouldDirty: false });
        setValue('avatar_file', null, { shouldDirty: false });
        setValue('avatar_preview', '', { shouldDirty: false });
      }

      if (onPersisted) {
        setIsPostSaveInFlight(true);
        try {
          await onPersisted(persistedAgent, 'update');
        } catch {
          showToast({
            message: localize(
              'com_ui_agent_kb_save_retry',
              messageOptions(
                '助手配置已保存，但知识库绑定未能完成。已保留勾选，请再次点击“保存”重试。',
              ),
            ),
            status: 'error',
          });
          return;
        } finally {
          setIsPostSaveInFlight(false);
        }
      }

      showToast({
        message: localize('com_ui_agent_updated', messageOptions('已更新')),
        status: 'success',
      });
    },
    onError: (err) => {
      showToast({
        message: getAgentMutationErrorMessage(err, 'com_agents_update_error', localize),
        status: 'error',
      });
    },
  });

  const create = useCreateAgentMutation({
    onSuccess: async (data) => {
      let persistedAgent = data;
      try {
        const uploadedAgent = await handleAvatarUpload(data.id);
        if (uploadedAgent) persistedAgent = uploadedAgent;
      } catch (error) {
        console.error('[AgentPanel] Avatar upload failed after create', error);
        showToast({
          message: localize('com_agents_avatar_upload_error'),
          status: 'error',
        });
      }
      if (onPersisted) {
        setIsPostSaveInFlight(true);
        try {
          await onPersisted(persistedAgent, 'create');
        } catch {
          showToast({
            message: localize(
              'com_ui_agent_kb_save_retry',
              messageOptions(
                '助手配置已保存，但知识库绑定未能完成。已保留勾选，请再次点击“保存”重试。',
              ),
            ),
            status: 'error',
          });
          setCurrentAgentId(data.id);
          return;
        } finally {
          setIsPostSaveInFlight(false);
        }
      }
      setCurrentAgentId(data.id);
      showToast({
        message: `${localize('com_assistants_create_success')} ${
          data.name ?? localize('com_ui_agent')
        }`,
      });
    },
    onError: (err) => {
      showToast({
        message: getAgentMutationErrorMessage(err, 'com_agents_create_error', localize),
        status: 'error',
      });
    },
  });

  const onSubmit = useCallback(
    async (data: AgentForm) => {
      if (current_agent_id && !isEphemeralAgent(current_agent_id) && data.id !== current_agent_id) {
        showToast({ message: localize('com_ui_agent_configuration_load_error'), status: 'error' });
        return;
      }
      const derived =
        data.toolExecutionMode === 'SKILL_DERIVED' || (!agent_id && data.toolExecutionMode == null);
      const tools = derived ? [] : [...(data.tools ?? [])];

      if (!derived && data.execute_code === true) {
        tools.push(Tools.execute_code);
      }
      if (!derived && data.file_search === true) {
        tools.push(Tools.file_search);
      }

      const { payload: basePayload, provider, model } = composeAgentUpdatePayload(data, agent_id);

      if (agent_id) {
        if (
          !onPersisted &&
          data.avatar_action === 'upload' &&
          isAvatarUploadOnlyDirty(dirtyFields)
        ) {
          try {
            const uploaded = await handleAvatarUpload(agent_id);
            if (!uploaded) {
              showToast({
                message: localize('com_agents_avatar_upload_error'),
                status: 'error',
              });
            }
          } catch (error) {
            console.error('[AgentPanel] Avatar upload failed for avatar-only submission', error);
            showToast({
              message: localize('com_agents_avatar_upload_error'),
              status: 'error',
            });
          }
          return;
        }
        update.mutate({
          agent_id,
          data: {
            ...basePayload,
            tools,
            mcpAuthoringMode,
            expectedConfigVersion: data.configVersion ?? 0,
          },
        });
        return;
      }

      if (!provider || !model) {
        return showToast({
          message: localize('com_agents_missing_provider_model'),
          status: 'error',
        });
      }
      if (!data.name) {
        return showToast({
          message: localize('com_agents_missing_name'),
          status: 'error',
        });
      }

      create.mutate({ ...basePayload, model, tools, provider, mcpAuthoringMode });
    },
    [
      agent_id,
      current_agent_id,
      create,
      dirtyFields,
      handleAvatarUpload,
      update,
      showToast,
      localize,
      mcpAuthoringMode,
      onPersisted,
    ],
  );

  const handleSelectAgent = useCallback(() => {
    if (agent_id) {
      onSelectAgent(agent_id);
    }
  }, [agent_id, onSelectAgent]);

  const canEditAgent = useMemo(() => {
    if (!agentQuery.data?.id) {
      return true;
    }

    if (agentQuery.data.sourceType === 'PLATFORM_MANAGED') {
      return false;
    }

    return canEdit;
  }, [agentQuery.data?.id, agentQuery.data?.sourceType, canEdit]);

  if (editorLoading) return <AgentPanelSkeleton />;
  if (loadFailed) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p>{localize('com_ui_agent_configuration_load_error')}</p>
        <Button
          type="button"
          variant="outline"
          disabled={agentQuery.isFetching}
          onClick={() => agentQuery.refetch()}
        >
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }

  return (
    <FormProvider {...methods}>
      <form
        onSubmit={handleSubmit(onSubmit)}
        className={`scrollbar-gutter-stable flex min-w-0 flex-1 flex-col pb-3 pt-2 ${
          simplified ? 'w-full overflow-x-hidden px-4 sm:px-5 lg:px-6' : 'px-3'
        }`}
        aria-label="Agent configuration form"
      >
        <div className="min-w-0 flex-1">
          <div className={simplified ? 'hidden' : 'flex w-full flex-wrap gap-2'}>
            <div className="w-full">
              <AgentSelect
                hideControl={simplified}
                createMutation={create}
                setCurrentAgentId={setCurrentAgentId}
              />
            </div>
            {!simplified && agent_id && (
              <div className="flex w-full gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-center"
                  onClick={() => {
                    reset(getDefaultAgentFormValues());
                    setCurrentAgentId(undefined);
                  }}
                  disabled={agentQuery.isInitialLoading}
                  aria-label={localize('com_ui_create_new_agent')}
                >
                  <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
                  {localize('com_ui_create_new_agent')}
                </Button>
                {workflowUnavailable ? (
                  <p className="self-center text-xs text-text-secondary" role="status">
                    {localize('com_ui_workflow_maintenance')}
                  </p>
                ) : (
                  <Button
                    variant="submit"
                    disabled={isEphemeralAgent(agent_id) || agentQuery.isInitialLoading}
                    onClick={(e) => {
                      e.preventDefault();
                      handleSelectAgent();
                    }}
                    aria-label={localize('com_ui_select_agent')}
                  >
                    {localize('com_ui_select')}
                  </Button>
                )}
              </div>
            )}
          </div>
          {agentQuery.isInitialLoading && <AgentPanelSkeleton />}
          {!canEditAgent && !agentQuery.isInitialLoading && (
            <div className="flex h-[30vh] w-full items-center justify-center">
              <div className="text-center">
                <h2 className="text-token-text-primary m-2 text-xl font-semibold">
                  {localize('com_agents_not_available')}
                </h2>
                <p className="text-token-text-secondary">{localize('com_agents_no_access')}</p>
              </div>
            </div>
          )}
          {canEditAgent &&
            !agentQuery.isInitialLoading &&
            !simplified &&
            activePanel === Panel.model && (
              <ModelPanel
                simplified={simplified}
                models={models}
                providers={providers}
                setActivePanel={setActivePanel}
              />
            )}
          {canEditAgent &&
            !agentQuery.isInitialLoading &&
            (simplified || activePanel === Panel.builder) && (
              <AgentConfig
                simplified={simplified}
                mcpAuthoringMode={mcpAuthoringMode}
                modelProviders={providers}
                modelOptions={models}
                canManageBusinessSkills={
                  mcpAuthoringMode === 'organization' || user?.role === SystemRoles.ADMIN
                }
                configurationAfter={configurationAfter}
              />
            )}
          {!simplified &&
            canEditAgent &&
            !agentQuery.isInitialLoading &&
            activePanel === Panel.advanced && <AdvancedPanel />}
        </div>
        {canEditAgent && !agentQuery.isInitialLoading && (
          <AgentFooter
            createMutation={create}
            updateMutation={update}
            isAvatarUploading={
              isAvatarUploadInFlight || uploadAvatarMutation.isLoading || isPostSaveInFlight
            }
            activePanel={activePanel}
            setActivePanel={setActivePanel}
            setCurrentAgentId={setCurrentAgentId}
            simplified={simplified}
          />
        )}
      </form>
    </FormProvider>
  );
}
