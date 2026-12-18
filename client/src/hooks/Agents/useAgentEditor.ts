import { useGetAgentByIdQuery, useGetExpandedAgentByIdQuery } from '~/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { isEphemeralAgent } from '~/common';
import { getResponseStatus, hasBlockingReadError, recoverableRead } from '~/utils/errors';

export default function useAgentEditor(agentId?: string | null) {
  const { user } = useAuthContext();
  const persistent = Boolean(user?.id && agentId) && !isEphemeralAgent(agentId);
  const basic = useGetAgentByIdQuery(agentId, {
    ...recoverableRead,
    enabled: persistent,
  });
  const canRequestEditor =
    persistent &&
    !hasBlockingReadError(basic) &&
    Boolean(
      basic.data && basic.data.author === user?.id && basic.data.sourceType !== 'PLATFORM_MANAGED',
    );
  const expanded = useGetExpandedAgentByIdQuery(agentId ?? '', {
    ...recoverableRead,
    enabled: canRequestEditor,
    refetchOnMount: 'always',
  });
  const editorDenied = getResponseStatus(expanded.error) === 403;
  const agentQuery = canRequestEditor && !editorDenied ? expanded : basic;

  return {
    agentQuery,
    canEdit: agentQuery === expanded && Boolean(expanded.data) && !hasBlockingReadError(expanded),
    isLoading: persistent && (basic.isInitialLoading || agentQuery.isInitialLoading),
    loadFailed: persistent && (hasBlockingReadError(agentQuery) || !agentQuery.data),
  };
}
