import { useQuery } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

export function useResultTablePage(
  conversationId: string,
  messageId: string,
  id: string,
  offset: number,
  pageSize: number,
) {
  const { user } = useAuthContext();
  return useQuery(
    [
      QueryKeys.resultTables,
      user?.tenantId,
      user?.id,
      conversationId,
      messageId,
      id,
      offset,
      pageSize,
    ],
    () => dataService.getResultTablePage(conversationId, messageId, id, offset, pageSize),
    {
      enabled: Boolean(user && conversationId && messageId),
      keepPreviousData: false,
      staleTime: Infinity,
      retry: false,
    },
  );
}
