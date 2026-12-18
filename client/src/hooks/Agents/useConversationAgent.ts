import { useMemo } from 'react';
import type { Agent } from '@lorehelm/data-provider';
import { useGetAgentByIdQuery } from '~/data-provider';
import { useAgentsMapContext } from '~/Providers';
import { isEphemeralAgent } from '~/common';

export default function useConversationAgent(agentId?: string | null): {
  agent: Agent | undefined;
  isLoading: boolean;
  isError: boolean;
} {
  const agentsMap = useAgentsMapContext();
  const isLookupId = Boolean(agentId) && !isEphemeralAgent(agentId);
  const fromMap = isLookupId && agentId ? agentsMap?.[agentId] : undefined;
  const query = useGetAgentByIdQuery(agentId, {
    enabled: isLookupId && fromMap == null,
  });

  return useMemo(
    () => ({
      agent: fromMap ?? query.data,
      isLoading: fromMap == null && isLookupId && query.isLoading,
      isError: fromMap == null && isLookupId && query.isError,
    }),
    [fromMap, isLookupId, query.data, query.isError, query.isLoading],
  );
}
