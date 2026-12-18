import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRecoilCallback, useRecoilValue } from 'recoil';
import { Button, Spinner } from '@lorehelm/client';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useGetModelsQuery } from '@lorehelm/data-provider/react-query';
import {
  Constants,
  ConversationMode,
  EModelEndpoint,
  getDefaultParamsEndpoint,
  getEndpointField,
} from '@lorehelm/data-provider';
import {
  buildDefaultConvo,
  clearModelForNonEphemeralAgent,
  getDefaultEndpoint,
  mergeQuerySettingsWithSpec,
  processValidSettings,
  getDefaultModelSpec,
  getModelSpecPreset,
  isNotFoundError,
  isTemporaryConversation,
  clearMessagesCache,
} from '~/utils';
import {
  useAssistantListMap,
  useIdChangeEffect,
  useAppStartup,
  useNewConvo,
  useLocalize,
} from '~/hooks';
import { useGetConvoIdQuery, useGetStartupConfig, useGetEndpointsQuery } from '~/data-provider';
import { useApplyModelSpecEffects } from '~/hooks/Agents';
import { beginConversationLaunch } from '~/hooks/SSE/conversationLaunch';
import { ToolCallsMapProvider } from '~/Providers';
import ChatView from '~/components/Chat/ChatView';
import useAuthRedirect from './useAuthRedirect';
import temporaryStore from '~/store/temporary';
import store from '~/store';

export default function ChatRoute() {
  const { data: startupConfig } = useGetStartupConfig();
  const { isAuthenticated, user, roles } = useAuthRedirect();
  const queryClient = useQueryClient();

  const setIsTemporary = useRecoilCallback(
    ({ set }) =>
      (value: boolean) => {
        set(temporaryStore.isTemporary, value);
      },
    [],
  );
  useAppStartup({ startupConfig, user });

  const index = 0;
  const [searchParams] = useSearchParams();
  const { conversationId = '' } = useParams();
  const { key: locationKey } = useLocation();
  useIdChangeEffect(conversationId);
  const { conversation, setConversation } = store.useCreateConversationAtom(index);
  const clearAddedConversations = store.useClearConvoState();
  const applyModelSpecEffects = useApplyModelSpecEffects();
  const isSubmitting = useRecoilValue(store.isSubmittingFamily(index));
  const clearPreviousSubmission = useRecoilCallback(
    ({ set }) =>
      () => {
        beginConversationLaunch(index);
        set(store.submissionByIndex(index), null);
        set(store.isSubmittingFamily(index), false);
        set(store.showStopButtonByIndex(index), false);
      },
    [index],
  );
  const matchesRoute = conversation?.conversationId === conversationId;
  const isNewConvo = conversationId === Constants.NEW_CONVO;
  const lastMatchedLocation = useRef<string>();
  useEffect(() => {
    if (matchesRoute) lastMatchedLocation.current = locationKey;
  }, [matchesRoute, locationKey]);
  // The composer and stream can update the conversation before navigation commits.
  const isLeavingRoute = !matchesRoute && lastMatchedLocation.current === locationKey;
  const isSavingDraft = isNewConvo && isSubmitting && isLeavingRoute;
  const { newConversation } = useNewConvo();
  const localize = useLocalize();
  const modelsQuery = useGetModelsQuery({
    enabled: isAuthenticated,
  });
  const initialConvoQuery = useGetConvoIdQuery(conversationId, {
    enabled:
      isAuthenticated && Boolean(conversationId) && !isNewConvo && !matchesRoute && !isLeavingRoute,
  });
  const endpointsQuery = useGetEndpointsQuery({ enabled: isAuthenticated });
  const assistantListMap = useAssistantListMap();

  const isTemporaryChat = isTemporaryConversation(conversation);

  useEffect(() => {
    if (matchesRoute) setIsTemporary(!isNewConvo && isTemporaryChat);
  }, [matchesRoute, isNewConvo, isTemporaryChat, setIsTemporary]);

  useEffect(() => {
    const saved = initialConvoQuery.data;
    const endpoints = endpointsQuery.data;
    if (
      !isAuthenticated ||
      isNewConvo ||
      matchesRoute ||
      isLeavingRoute ||
      !endpoints ||
      !saved ||
      saved.conversationId !== conversationId
    )
      return;

    let next = { ...saved };
    if (!next.endpoint || !endpoints[next.endpoint]) {
      const endpoint = getDefaultEndpoint({ convoSetup: saved, endpointsConfig: endpoints });
      const endpointType = getEndpointField(endpoints, endpoint, 'type');
      next = buildDefaultConvo({
        models: modelsQuery.data?.[endpoint ?? ''] ?? [],
        conversation: { ...next, endpointType: next.endpointType ?? endpointType },
        endpoint,
        lastConversationSetup: next,
        defaultParamsEndpoint: getDefaultParamsEndpoint(endpoints, endpoint),
      });
    }
    clearModelForNonEphemeralAgent(next);
    clearPreviousSubmission();
    clearAddedConversations(true);
    setConversation(next);
    if (next.spec)
      applyModelSpecEffects({ startupConfig, specName: next.spec, convoId: conversationId });
  }, [
    isAuthenticated,
    isNewConvo,
    matchesRoute,
    isLeavingRoute,
    conversationId,
    initialConvoQuery.data,
    endpointsQuery.data,
    modelsQuery.data,
    startupConfig,
    clearPreviousSubmission,
    clearAddedConversations,
    setConversation,
    applyModelSpecEffects,
  ]);

  useEffect(() => {
    if (
      !startupConfig ||
      !isAuthenticated ||
      !isNewConvo ||
      roles?.USER == null ||
      matchesRoute ||
      isLeavingRoute ||
      modelsQuery.data?.initial
    ) {
      return;
    }

    const hasModelSettings = endpointsQuery.data && modelsQuery.data;
    const hasAssistants =
      assistantListMap[EModelEndpoint.assistants] &&
      assistantListMap[EModelEndpoint.azureAssistants];
    if (!hasModelSettings && !hasAssistants) return;

    if (isSubmitting) clearPreviousSubmission();
    const result = getDefaultModelSpec(startupConfig, endpointsQuery.data);
    const spec = result?.default ?? result?.last ?? result?.softDefault;
    const specPreset = spec ? getModelSpecPreset(spec) : undefined;
    const queryParams: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      if (key !== 'prompt' && key !== 'q' && key !== 'submit' && key !== 'projectId') {
        queryParams[key] = value;
      }
    });
    const querySettings = processValidSettings(queryParams);
    const preset = Object.keys(querySettings).length
      ? mergeQuerySettingsWithSpec(specPreset, querySettings)
      : specPreset;
    clearMessagesCache(queryClient, Constants.NEW_CONVO);
    newConversation({ modelsData: modelsQuery.data, mode: ConversationMode.NORMAL_CHAT, preset });
  }, [
    roles,
    startupConfig,
    endpointsQuery.data,
    modelsQuery.data,
    assistantListMap,
    queryClient,
    searchParams,
    newConversation,
    isNewConvo,
    matchesRoute,
    isLeavingRoute,
    isSubmitting,
    isAuthenticated,
    clearPreviousSubmission,
  ]);

  if (!isAuthenticated || !conversationId || conversationId === Constants.SEARCH) {
    return null;
  }

  if (!isNewConvo && !matchesRoute && !isLeavingRoute && initialConvoQuery.isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3" role="alert">
        <p>
          {localize(
            isNotFoundError(initialConvoQuery.error)
              ? 'com_ui_conversation_not_found'
              : 'com_ui_error_connection',
          )}
        </p>
        <Button variant="outline" onClick={() => void initialConvoQuery.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }

  if (
    endpointsQuery.isLoading ||
    modelsQuery.isLoading ||
    !conversation ||
    (!matchesRoute && !isSavingDraft)
  ) {
    return (
      <div className="flex h-full items-center justify-center" aria-live="polite" role="status">
        <Spinner className="text-text-primary" />
      </div>
    );
  }

  return (
    <ToolCallsMapProvider conversationId={conversation.conversationId ?? ''}>
      <ChatView index={index} />
    </ToolCallsMapProvider>
  );
}
