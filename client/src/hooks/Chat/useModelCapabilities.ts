import { getConversationModelCapabilities } from '~/utils/modelCapabilities';
import { useEffect, useState } from 'react';
import { useRecoilState, useRecoilValue } from 'recoil';
import { Constants, ConversationMode, getConversationMode } from '@lorehelm/data-provider';
import { useGetAgentByIdQuery, useGetEndpointsQuery } from '~/data-provider';
import { getChatCapabilityScope } from '~/utils/chatCapabilities';
import store, { ephemeralAgentByConvoId } from '~/store';

export default function useModelCapabilities() {
  const conversation = useRecoilValue(store.conversationByIndex(0));
  const user = useRecoilValue(store.user);
  const assistant = getConversationMode(conversation) === ConversationMode.ASSISTANT_CHAT;
  const { data: endpoints } = useGetEndpointsQuery();
  const { data: agent } = useGetAgentByIdQuery(conversation?.agent_id, {
    enabled: assistant,
    staleTime: 5000,
    refetchOnMount: true,
  });
  const capabilities = getConversationModelCapabilities(conversation, endpoints, agent);
  const key = [
    getChatCapabilityScope(user),
    conversation?.conversationId ?? Constants.NEW_CONVO,
    assistant ? conversation?.agent_id : conversation?.endpoint,
    assistant ? agent?.model : conversation?.model,
  ].join(':');
  const storageKey = `native_search:${key}`;
  const [override, setOverride] = useState<{ key: string; value: boolean } | null>(null);
  const [, setEphemeralAgent] = useRecoilState(
    ephemeralAgentByConvoId(conversation?.conversationId ?? Constants.NEW_CONVO),
  );
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(storageKey);
  } catch {
    /* Storage is optional. */
  }
  let explicit: boolean | undefined;
  if (saved === 'true' || saved === 'false') explicit = saved === 'true';
  if (override?.key === key) explicit = override.value;
  const nativeSearchEnabled = Boolean(
    capabilities?.nativeSearch && (explicit ?? capabilities.defaultWebSearch),
  );

  const requestOverride = capabilities?.nativeSearch ? explicit : false;

  useEffect(() => {
    if (!capabilities) return;
    setEphemeralAgent((previous) =>
      previous?.native_web_search === requestOverride
        ? previous
        : { ...previous, native_web_search: requestOverride },
    );
  }, [capabilities, requestOverride, setEphemeralAgent]);

  return {
    capabilities,
    nativeSearchEnabled,
    toggleNativeSearch: () => {
      const value = !nativeSearchEnabled;
      setOverride({ key, value });
      try {
        localStorage.setItem(storageKey, String(value));
      } catch {
        /* Keep the request-local choice. */
      }
    },
  };
}
