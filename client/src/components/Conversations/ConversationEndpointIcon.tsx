import { memo, useMemo } from 'react';
import { ConversationMode, EModelEndpoint, getConversationMode } from '@lorehelm/data-provider';
import type { TAgentsMap, TConversation, TEndpointsConfig } from '@lorehelm/data-provider';
import { useAgentsMapContext, useAssistantsMapContext } from '~/Providers';
import EndpointIcon from '~/components/Endpoints/EndpointIcon';
import { areConversationIconFieldsEqual } from './utils';
import { useGetEndpointsQuery } from '~/data-provider';

const emptyEndpointsConfig = {} as TEndpointsConfig;

type EndpointIconContext = 'message' | 'nav' | 'landing' | 'menu-item';

type ConversationEndpointIconProps = {
  conversation: TConversation;
  agentsMap?: TAgentsMap;
  className?: string;
  context?: EndpointIconContext;
  size?: number;
};

function ConversationEndpointIcon({
  conversation,
  agentsMap: agentsMapOverride,
  className,
  context = 'menu-item',
  size = 20,
}: ConversationEndpointIconProps) {
  const { data: endpointsConfig = emptyEndpointsConfig } = useGetEndpointsQuery();
  const agentsMapFromContext = useAgentsMapContext();
  const agentsMap = agentsMapOverride ?? agentsMapFromContext;
  const assistantMap = useAssistantsMapContext();
  const iconConversation = useMemo(
    () =>
      conversation.agent_id && getConversationMode(conversation) === ConversationMode.ASSISTANT_CHAT
        ? { ...conversation, endpoint: EModelEndpoint.agents }
        : conversation,
    [conversation],
  );

  return (
    <EndpointIcon
      conversation={iconConversation}
      endpointsConfig={endpointsConfig}
      assistantMap={assistantMap}
      agentsMap={agentsMap}
      className={className}
      size={size}
      context={context}
    />
  );
}

export default memo(ConversationEndpointIcon, (prevProps, nextProps) => {
  return (
    prevProps.className === nextProps.className &&
    prevProps.context === nextProps.context &&
    prevProps.size === nextProps.size &&
    prevProps.agentsMap === nextProps.agentsMap &&
    areConversationIconFieldsEqual(prevProps.conversation, nextProps.conversation)
  );
});
