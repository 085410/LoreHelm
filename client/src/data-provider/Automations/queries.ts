import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { AutomationInput } from '@lorehelm/data-provider';

export function useAutomationTasks(tenantId?: string, userId?: string) {
  const client = useQueryClient();
  const key = [QueryKeys.automationTasks, tenantId, userId];
  const query = useQuery(key, dataService.listAutomationTasks, {
    enabled: Boolean(tenantId && userId),
    refetchInterval: 15_000,
  });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const create = useMutation((input: AutomationInput) => dataService.createAutomationTask(input), {
    onSuccess: refresh,
  });
  const enable = useMutation(
    ({ id, enabled }: { id: string; enabled: boolean }) =>
      dataService.setAutomationEnabled(id, enabled),
    { onSuccess: refresh },
  );
  const remove = useMutation(dataService.deleteAutomationTask, { onSuccess: refresh });
  return { query, create, enable, remove };
}
