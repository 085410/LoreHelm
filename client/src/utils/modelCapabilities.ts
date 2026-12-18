import { ConversationMode, getConversationMode } from '@lorehelm/data-provider';
import type {
  Agent,
  TConversation,
  TEndpointsConfig,
  TModelRuntimeCapabilities,
} from '@lorehelm/data-provider';

export function getConversationModelCapabilities(
  conversation:
    | Pick<TConversation, 'conversationMode' | 'endpoint' | 'agent_id' | 'model'>
    | null
    | undefined,
  endpoints: TEndpointsConfig,
  agent?: Agent,
): TModelRuntimeCapabilities | undefined {
  if (getConversationMode(conversation) === ConversationMode.ASSISTANT_CHAT)
    return agent?.modelCapabilities;
  return endpoints?.[conversation?.endpoint ?? '']?.modelCapabilities?.[conversation?.model ?? ''];
}
