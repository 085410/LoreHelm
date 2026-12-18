import { useRecoilValue } from 'recoil';
import { useQuery } from '@tanstack/react-query';
import type { UseQueryOptions } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type {
  AgentListParams,
  AgentListResponse,
  TAgentInventoryResponse,
  TAgentManagementHints,
} from '@lorehelm/data-provider';
import { myAssistantsListParams } from './params';
import store from '~/store';
import { recoverableRead } from '~/utils/errors';

async function fetchAllAgentPages(params: AgentListParams): Promise<AgentListResponse> {
  const pages: AgentListResponse[] = [];
  let cursor: string | null | undefined = params.cursor;
  do {
    const page = await dataService.listAgents({
      ...params,
      ...(cursor ? { cursor } : {}),
    });
    pages.push(page);
    cursor = page.after;
  } while (cursor);

  const lastPage = pages[pages.length - 1];
  return {
    object: 'list',
    data: pages.flatMap((page) => page.data),
    has_more: false,
    after: undefined,
    first_id: pages[0]?.first_id ?? '',
    last_id: lastPage?.last_id ?? '',
  };
}

export const useAgentManagementQuery = (config?: UseQueryOptions<TAgentManagementHints>) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TAgentManagementHints>(
    [QueryKeys.agentManagement],
    () => dataService.getAgentManagement(),
    {
      ...recoverableRead,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
      ...config,
      enabled: (config?.enabled ?? true) && queriesEnabled,
    },
  );
};

export const useMyAssistantsQuery = (config?: UseQueryOptions<AgentListResponse>) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<AgentListResponse>(
    [QueryKeys.agents, myAssistantsListParams],
    () => fetchAllAgentPages(myAssistantsListParams),
    {
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 5_000,
      ...config,
      enabled: (config?.enabled ?? true) && queriesEnabled,
    },
  );
};

export const useAgentInventoryQuery = (config?: UseQueryOptions<TAgentInventoryResponse>) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TAgentInventoryResponse>(
    [QueryKeys.agentInventory],
    () => dataService.listAgentInventory(),
    {
      ...recoverableRead,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
      ...config,
      enabled: (config?.enabled ?? true) && queriesEnabled,
    },
  );
};
