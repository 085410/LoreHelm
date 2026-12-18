import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useGetModelsQuery } from '@lorehelm/data-provider/react-query';
import { useRecoilState, useRecoilValue, useSetRecoilState, useRecoilCallback } from 'recoil';
import {
  Constants,
  QueryKeys,
  ConversationMode,
  FileSources,
  Permissions,
  EModelEndpoint,
  isParamEndpoint,
  PermissionTypes,
  getEndpointField,
  isAgentsEndpoint,
  LocalStorageKeys,
  isEphemeralAgentId,
  isAssistantsEndpoint,
  getDefaultParamsEndpoint,
  getConversationMode,
} from '@lorehelm/data-provider';
import type {
  TPreset,
  TSubmission,
  TModelsConfig,
  TConversation,
  TEndpointsConfig,
} from '@lorehelm/data-provider';
import type { AssistantListItem } from '~/common';
import {
  updateLastSelectedModel,
  getLocalStorageItems,
  getDefaultModelSpec,
  getDefaultEndpoint,
  getModelSpecPreset,
  hasModelSelection,
  buildDefaultConvo,
  logger,
  clearAllDrafts,
} from '~/utils';
import { useDeleteFilesMutation, useGetEndpointsQuery, useGetStartupConfig } from '~/data-provider';
import { resolveRequestedConversationMode } from './Conversations/conversationMode';
import useGetConversation from './Conversations/useGetConversation';
import useAssistantListMap from './Assistants/useAssistantListMap';
import { beginConversationLaunch } from './SSE/conversationLaunch';
import { useResetChatBadges } from './useChatBadges';
import { useApplyModelSpecEffects } from './Agents';
import { usePauseGlobalAudio } from './Audio';
import { useHasAccess } from '~/hooks';
import store from '~/store';

const useNewConvo = (index = 0) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const { data: startupConfig } = useGetStartupConfig();
  const getConversation = useGetConversation(index);
  const applyModelSpecEffects = useApplyModelSpecEffects();
  const clearAllConversations = store.useClearConvoState();
  const defaultPreset = useRecoilValue(store.defaultPreset);
  const { setConversation } = store.useSetConversationAtom(index);
  const [files, setFiles] = useRecoilState(store.filesByIndex(index));
  const saveBadgesState = useRecoilValue<boolean>(store.saveBadgesState);
  const setSubmission = useSetRecoilState<TSubmission | null>(store.submissionByIndex(index));
  const setIsSubmitting = useSetRecoilState(store.isSubmittingFamily(index));
  const setShowStopButton = useSetRecoilState(store.showStopButtonByIndex(index));
  const setActiveRun = useSetRecoilState(store.activeRunFamily(index));
  const setAbortScroll = useSetRecoilState(store.abortScrollFamily(index));
  const { data: endpointsConfig = {} as TEndpointsConfig } = useGetEndpointsQuery();

  const hasAgentAccess = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.USE,
  });

  const modelsQuery = useGetModelsQuery();
  const assistantsListMap = useAssistantListMap();
  const { pauseGlobalAudio } = usePauseGlobalAudio(index);
  const saveDrafts = useRecoilValue<boolean>(store.saveDrafts);
  const resetBadges = useResetChatBadges();

  const { mutateAsync } = useDeleteFilesMutation({
    onSuccess: () => {
      console.log('Files deleted');
    },
    onError: (error) => {
      console.log('Error deleting files:', error);
    },
  });

  const switchToConversation = useRecoilCallback(
    () =>
      async (
        conversation: TConversation,
        preset: Partial<TPreset> | null = null,
        modelsData?: TModelsConfig,
        buildDefault?: boolean,
        keepAddedConvos?: boolean,
        disableFocus?: boolean,
        _disableParams?: boolean,
        requestedMode?: ConversationMode,
      ) => {
        const modelsConfig = modelsData ?? modelsQuery.data;
        const { endpoint = null } = conversation;
        const buildDefaultConversation = (endpoint === null || buildDefault) ?? false;
        const activePreset =
          // use default preset only when it's defined,
          // preset is not provided,
          // endpoint matches or is null (to allow endpoint change),
          // and buildDefaultConversation is true
          defaultPreset &&
          !preset &&
          (defaultPreset.endpoint === endpoint || !endpoint) &&
          buildDefaultConversation
            ? defaultPreset
            : preset;

        const disableParams =
          _disableParams ??
          (activePreset?.presetId != null &&
            activePreset.presetId &&
            activePreset.presetId === defaultPreset?.presetId);

        if (buildDefaultConversation) {
          let defaultEndpoint = getDefaultEndpoint({
            convoSetup: activePreset ?? conversation,
            endpointsConfig,
          });
          if (
            requestedMode === ConversationMode.NORMAL_CHAT &&
            (isAgentsEndpoint(defaultEndpoint) || isAssistantsEndpoint(defaultEndpoint))
          ) {
            defaultEndpoint = undefined;
          }

          // If the selected endpoint is agents but user doesn't have access, find an alternative
          // Skip this check for existing agent conversations (they have agent_id set)
          // Also check localStorage for new conversations restored after refresh
          const { lastConversationSetup } = getLocalStorageItems();
          const storedAgentId =
            isAgentsEndpoint(lastConversationSetup?.endpoint) && lastConversationSetup?.agent_id;
          const isExistingAgentConvo =
            isAgentsEndpoint(defaultEndpoint) &&
            ((conversation.agent_id && !isEphemeralAgentId(conversation.agent_id)) ||
              (storedAgentId && !isEphemeralAgentId(storedAgentId)));
          if (
            defaultEndpoint &&
            isAgentsEndpoint(defaultEndpoint) &&
            !hasAgentAccess &&
            !isExistingAgentConvo
          ) {
            defaultEndpoint = Object.keys(endpointsConfig ?? {}).find(
              (ep) => !isAgentsEndpoint(ep as EModelEndpoint) && endpointsConfig?.[ep],
            ) as EModelEndpoint | undefined;
          }

          if (!defaultEndpoint) {
            // Find the first endpoint allowed by the requested conversation mode.
            defaultEndpoint = Object.keys(endpointsConfig ?? {}).find((ep) => {
              if (
                requestedMode === ConversationMode.NORMAL_CHAT &&
                (isAgentsEndpoint(ep) || isAssistantsEndpoint(ep))
              ) {
                return false;
              }
              if (
                isAgentsEndpoint(ep as EModelEndpoint) &&
                !hasAgentAccess &&
                !isExistingAgentConvo
              ) {
                return false;
              }
              return !!endpointsConfig?.[ep];
            }) as EModelEndpoint;
          }

          const endpointType = getEndpointField(endpointsConfig, defaultEndpoint, 'type');
          if (!conversation.endpointType && endpointType) {
            conversation.endpointType = endpointType;
          } else if (conversation.endpointType && !endpointType) {
            conversation.endpointType = undefined;
          }

          const isAssistantEndpoint = isAssistantsEndpoint(defaultEndpoint);
          const assistants: AssistantListItem[] = assistantsListMap[defaultEndpoint] ?? [];
          const currentAssistantId = conversation.assistant_id ?? '';
          const currentAssistant = assistantsListMap[defaultEndpoint]?.[currentAssistantId] as
            | AssistantListItem
            | undefined;

          if (currentAssistantId && !currentAssistant) {
            conversation.assistant_id = undefined;
          }

          if (!currentAssistantId && isAssistantEndpoint) {
            conversation.assistant_id =
              localStorage.getItem(
                `${LocalStorageKeys.ASST_ID_PREFIX}${index}${defaultEndpoint}`,
              ) ?? assistants[0]?.id;
          }

          if (
            currentAssistantId &&
            isAssistantEndpoint &&
            conversation.conversationId === Constants.NEW_CONVO
          ) {
            const assistant = assistants.find((asst) => asst.id === currentAssistantId);
            conversation.model = assistant?.model;
            updateLastSelectedModel({
              endpoint: defaultEndpoint,
              model: conversation.model,
            });
          }

          if (currentAssistantId && !isAssistantEndpoint) {
            conversation.assistant_id = undefined;
          }

          const models = modelsConfig?.[defaultEndpoint] ?? [];
          const defaultParamsEndpoint = getDefaultParamsEndpoint(endpointsConfig, defaultEndpoint);
          conversation = buildDefaultConvo({
            conversation,
            lastConversationSetup: activePreset as TConversation,
            endpoint: defaultEndpoint,
            models,
            defaultParamsEndpoint,
          });
        }

        if (disableParams === true) {
          conversation.disableParams = true;
        }

        if (!(keepAddedConvos ?? false)) {
          clearAllConversations(true);
        }
        const isCancelled = conversation.conversationId?.startsWith('_');
        if (isCancelled) {
          logger.log(
            'conversation',
            'Cancelled conversation, setting to `new` in `useNewConvo`',
            conversation,
          );
          setConversation({
            ...conversation,
            conversationId: Constants.NEW_CONVO as string,
          });
        } else {
          logger.log('conversation', 'Setting conversation from `useNewConvo`', conversation);
          setConversation(conversation);
        }
        setSubmission({} as TSubmission);
        if (isCancelled) {
          return;
        }

        const getParams = () => {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.delete('projectId');

          const searchParamsString = nextParams.toString();
          return searchParamsString ? `?${searchParamsString}` : '';
        };

        const path = `/c/${conversation.conversationId}${getParams()}`;
        logger.debug('conversation_navigation', {
          stage: 'NAVIGATE',
          index,
          conversationId: conversation.conversationId,
          agentId: conversation.agent_id,
          path: `/c/${conversation.conversationId}`,
        });
        if (conversation.conversationId === Constants.NEW_CONVO && !modelsData) {
          const appTitle = localStorage.getItem(LocalStorageKeys.APP_TITLE) ?? '';
          if (appTitle) {
            document.title = appTitle;
          }
          navigate(path, { state: { focusChat: true } });
          return;
        }

        navigate(path, {
          replace: true,
          state: disableFocus ? {} : { focusChat: true },
        });
      },
    [
      endpointsConfig,
      defaultPreset,
      assistantsListMap,
      modelsQuery.data,
      hasAgentAccess,
      searchParams,
      index,
    ],
  );

  const newConversation = useCallback(
    function createNewConvo({
      template: _template = {},
      preset: _preset,
      modelsData,
      disableFocus,
      buildDefault = true,
      keepAddedConvos = false,
      disableParams,
      mode,
      freshStart = false,
    }: {
      template?: Partial<TConversation>;
      preset?: Partial<TPreset>;
      modelsData?: TModelsConfig;
      buildDefault?: boolean;
      disableFocus?: boolean;
      keepAddedConvos?: boolean;
      disableParams?: boolean;
      mode?: ConversationMode;
      /** Directory-level "start chat": isolate this draft from every prior /c/new launch. */
      freshStart?: boolean;
    } = {}) {
      if (freshStart) {
        const launch = beginConversationLaunch(index);
        logger.debug('conversation_navigation', {
          stage: 'FRESH_START',
          index,
          launch,
          previousConversationId: getConversation()?.conversationId,
          agentId: _template.agent_id,
          mode,
        });
        queryClient.setQueryData([QueryKeys.messages, Constants.NEW_CONVO], []);
        clearAllDrafts(Constants.NEW_CONVO);
        setSubmission(null);
        setActiveRun(null);
        setIsSubmitting(false);
        setShowStopButton(false);
        setAbortScroll(false);
      }
      pauseGlobalAudio();
      if (!saveBadgesState) {
        resetBadges();
      }

      const resolvedMode = resolveRequestedConversationMode({
        mode,
        template: {
          ..._template,
          conversationId: _template.conversationId ?? null,
          endpoint: _template.endpoint ?? null,
        },
      });
      let requestedTemplate = {
        ..._template,
        conversationMode: resolvedMode,
      };
      let requestedPreset = _preset;
      if (resolvedMode === ConversationMode.NORMAL_CHAT) {
        const availableModels = modelsData ?? modelsQuery.data ?? {};
        const currentConversation = getConversation();
        const { lastConversationSetup } = getLocalStorageItems();
        const validSelection = (candidate?: Partial<TConversation> | null) => {
          const candidateEndpoint = candidate?.endpoint ?? '';
          const candidateModel = candidate?.model ?? '';
          return (
            getConversationMode(candidate as TConversation) === ConversationMode.NORMAL_CHAT &&
            !isAgentsEndpoint(candidateEndpoint) &&
            !isAssistantsEndpoint(candidateEndpoint) &&
            candidateModel &&
            availableModels[candidateEndpoint]?.includes(candidateModel)
          );
        };
        const remembered = [requestedTemplate, currentConversation, lastConversationSetup].find(
          validSelection,
        );
        const fallback = Object.entries(availableModels).find(
          ([candidateEndpoint, models]) =>
            !isAgentsEndpoint(candidateEndpoint) &&
            !isAssistantsEndpoint(candidateEndpoint) &&
            models.length > 0 &&
            endpointsConfig?.[candidateEndpoint] != null,
        );
        const endpoint = (remembered?.endpoint ?? fallback?.[0] ?? null) as EModelEndpoint | null;
        const model = remembered?.model ?? fallback?.[1]?.[0] ?? null;
        requestedTemplate = {
          ...requestedTemplate,
          endpoint,
          model,
          agent_id: undefined,
          assistant_id: undefined,
          spec: undefined,
          knowledgeBaseId: null,
        };
        requestedPreset = endpoint ? { endpoint, model, spec: null } : undefined;
      }

      const templateConvoId = requestedTemplate.conversationId ?? '';
      const paramEndpoint =
        isParamEndpoint(requestedTemplate.endpoint ?? '', requestedTemplate.endpointType ?? '') ===
          true ||
        isParamEndpoint(requestedPreset?.endpoint ?? '', requestedPreset?.endpointType ?? '');
      const template =
        paramEndpoint === true && templateConvoId && templateConvoId === Constants.NEW_CONVO
          ? {
              endpoint: requestedTemplate.endpoint,
              conversationMode: resolvedMode,
              ...(isAgentsEndpoint(requestedTemplate.endpoint) && {
                agent_id: requestedTemplate.agent_id,
              }),
            }
          : requestedTemplate;

      const conversation = {
        conversationId: Constants.NEW_CONVO as string,
        title: 'New Chat',
        ...template,
        endpoint: template.endpoint ?? null,
        createdAt: '',
        updatedAt: '',
      };

      let preset = requestedPreset;
      const result = getDefaultModelSpec(startupConfig, endpointsConfig);
      const defaultModelSpec = result?.default ?? result?.last ?? result?.softDefault;
      const shouldApplyModelSpec =
        result?.softDefault != null
          ? !hasModelSelection(_template)
          : startupConfig?.modelSpecs?.prioritize === true ||
            (startupConfig?.interface?.modelSelect ?? true) !== true ||
            (result?.last != null && Object.keys(_template).length === 0);
      if (
        resolvedMode !== ConversationMode.NORMAL_CHAT &&
        !preset &&
        startupConfig &&
        shouldApplyModelSpec &&
        defaultModelSpec
      ) {
        preset = getModelSpecPreset(defaultModelSpec);
      }

      const prevConversation = getConversation();
      applyModelSpecEffects({
        startupConfig,
        specName: preset?.spec,
        convoId: conversation.conversationId,
        prevConvoId: prevConversation?.conversationId,
        prevSpecName: prevConversation?.spec,
      });

      if (conversation.conversationId === Constants.NEW_CONVO && !modelsData) {
        const filesToDelete = Array.from(files.values())
          .filter(
            (file) =>
              file.filepath != null &&
              file.filepath !== '' &&
              file.source &&
              !(file.embedded ?? false) &&
              file.temp_file_id,
          )
          .map((file) => ({
            file_id: file.file_id,
            embedded: !!(file.embedded ?? false),
            filepath: file.filepath as string,
            source: file.source as FileSources, // Ensure that the source is of type FileSources
          }));

        setFiles(new Map());
        localStorage.setItem(LocalStorageKeys.FILES_TO_DELETE, JSON.stringify({}));

        if (!saveDrafts && filesToDelete.length > 0) {
          mutateAsync({ files: filesToDelete });
        }
      }

      return switchToConversation(
        conversation,
        preset,
        modelsData,
        buildDefault,
        keepAddedConvos,
        disableFocus,
        disableParams,
        resolvedMode,
      );
    },
    [
      files,
      setFiles,
      saveDrafts,
      mutateAsync,
      resetBadges,
      startupConfig,
      saveBadgesState,
      endpointsConfig,
      modelsQuery.data,
      getConversation,
      pauseGlobalAudio,
      switchToConversation,
      applyModelSpecEffects,
      index,
      queryClient,
      setAbortScroll,
      setActiveRun,
      setIsSubmitting,
      setShowStopButton,
      setSubmission,
    ],
  );

  return {
    switchToConversation,
    newConversation,
  };
};

export default useNewConvo;
