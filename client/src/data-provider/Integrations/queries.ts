import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys, MutationKeys } from '@lorehelm/data-provider';
import type { IntegrationChannelInput, IntegrationOverview } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

async function allChannels(): Promise<IntegrationOverview> {
  const first = await dataService.getIntegrations();
  const channels = [...first.channels];
  let before = first.nextCursor;
  const visited = new Set<string>();
  while (before && !visited.has(before)) {
    visited.add(before);
    const page = await dataService.getIntegrations(before);
    channels.push(...page.channels);
    before = page.nextCursor;
  }
  return { ...first, channels, nextCursor: null };
}
export function useIntegrationsQuery() {
  const { user } = useAuthContext();
  return useQuery([QueryKeys.integrations, user?.tenantId, user?.id], allChannels, {
    enabled: !!user?.id,
    retry: false,
    staleTime: 5000,
    refetchInterval: 15000,
  });
}
export function useIntegrationEligibleAgentsQuery(enabled: boolean) {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.integrationEligibleAgents, user?.tenantId, user?.id],
    dataService.getIntegrationEligibleAgents,
    { enabled: enabled && !!user?.id, retry: false },
  );
}
export function useIntegrationSessionsQuery(id?: string, externalUserId?: string) {
  const { user } = useAuthContext();
  return useInfiniteQuery(
    [QueryKeys.integrationSessions, user?.tenantId, user?.id, id, externalUserId],
    ({ pageParam }) => dataService.getIntegrationSessions(id!, pageParam, externalUserId),
    {
      enabled: !!id && !!user?.id,
      retry: false,
      refetchInterval: 15000,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    },
  );
}
type Change =
  | { create: IntegrationChannelInput }
  | { id: string; settings: IntegrationChannelInput }
  | { id: string; action: 'enable' | 'disable' | 'rotate' | 'publish' }
  | { id: string; sessionId: string };
export function useIntegrationMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationKey: [MutationKeys.integration],
    mutationFn: async (change: Change) => {
      if ('create' in change) return dataService.createIntegration(change.create);
      if ('settings' in change) return dataService.configureIntegration(change.id, change.settings);
      if ('sessionId' in change) {
        await dataService.deleteIntegrationSession(change.id, change.sessionId);
        return null;
      }
      return dataService.changeIntegration(change.id, change.action);
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries([QueryKeys.integrations]),
        client.invalidateQueries([QueryKeys.integrationSessions]),
      ]);
    },
  });
}
