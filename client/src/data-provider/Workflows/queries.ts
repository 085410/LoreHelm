import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

function useWorkflowScope() {
  const { user } = useAuthContext();
  return [user?.tenantId, user?.id];
}

export function useWorkflowsQuery() {
  const scope = useWorkflowScope();
  return useQuery([QueryKeys.workflows, ...scope], dataService.listWorkflows, { retry: false });
}

export function useWorkflowToolsQuery(enabled = true) {
  const scope = useWorkflowScope();
  return useQuery([QueryKeys.workflowTools, ...scope], dataService.listWorkflowTools, {
    enabled,
    retry: false,
  });
}

export function useWorkflowDomainsQuery(scope: 'TENANT' | 'PLATFORM') {
  const identity = useWorkflowScope();
  return useQuery(
    [QueryKeys.workflowDomains, ...identity, scope],
    () => dataService.listWorkflowDomains(scope),
    { retry: false },
  );
}

export function useWorkflowDomainQuery(skillId: string, scope: 'TENANT' | 'PLATFORM') {
  const identity = useWorkflowScope();
  return useQuery(
    [QueryKeys.workflowDomain, ...identity, scope, skillId],
    () => dataService.getWorkflowDomain(skillId, scope),
    { retry: false, enabled: Boolean(skillId) },
  );
}

export function useWorkflowQuery(id?: string) {
  const scope = useWorkflowScope();
  return useQuery([QueryKeys.workflow, ...scope, id], () => dataService.getWorkflow(id!), {
    enabled: Boolean(id),
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useWorkflowVersionsQuery(id?: string) {
  const scope = useWorkflowScope();
  return useQuery(
    [QueryKeys.workflowVersions, ...scope, id],
    () => dataService.listWorkflowVersions(id!),
    { enabled: Boolean(id), retry: false },
  );
}

export function useWorkflowMutations() {
  const client = useQueryClient();
  const scope = useWorkflowScope();
  const save = useMutation([MutationKeys.saveWorkflow], dataService.saveWorkflow, {
    onSuccess: async ({ workflow }) => {
      client.setQueryData([QueryKeys.workflow, ...scope, workflow.workflowId], { workflow });
      await client.invalidateQueries([QueryKeys.workflows, ...scope]);
    },
  });
  const validate = useMutation([MutationKeys.validateWorkflow], dataService.validateWorkflow);
  const publish = useMutation([MutationKeys.publishWorkflow], dataService.publishWorkflow, {
    onSuccess: async ({ version }) => {
      await Promise.all([
        client.invalidateQueries([QueryKeys.workflows, ...scope]),
        client.invalidateQueries([QueryKeys.workflowVersions, ...scope, version.workflowId]),
        client.invalidateQueries([QueryKeys.workflow, ...scope, version.workflowId]),
      ]);
    },
  });
  return { save, validate, publish };
}

export function useWorkflowBindingQuery(assistantId?: string) {
  const scope = useWorkflowScope();
  return useQuery(
    [QueryKeys.workflowBinding, ...scope, assistantId],
    () => dataService.getWorkflowBinding(assistantId!),
    { enabled: Boolean(assistantId), retry: false, refetchOnWindowFocus: false },
  );
}

export function useWorkflowBindingMutation(assistantId: string) {
  const scope = useWorkflowScope();
  const client = useQueryClient();
  return useMutation(
    [MutationKeys.bindWorkflow, assistantId],
    (input: Parameters<typeof dataService.bindWorkflow>[1]) =>
      dataService.bindWorkflow(assistantId, input),
    {
      onSuccess: async (response) => {
        client.setQueryData([QueryKeys.workflowBinding, ...scope, assistantId], response);
        await client.invalidateQueries([QueryKeys.agentInventory]);
      },
    },
  );
}

export function useWorkflowRunsQuery(id?: string) {
  const scope = useWorkflowScope();
  return useQuery([QueryKeys.workflowRuns, ...scope, id], () => dataService.listWorkflowRuns(id!), {
    enabled: Boolean(id),
    retry: false,
    refetchInterval: (data) =>
      data?.runs.some((run) => ['PENDING', 'RUNNING'].includes(run.status)) ? 2000 : false,
  });
}

export function useWorkflowChatWaitQuery(assistantId?: string, conversationId?: string | null) {
  const scope = useWorkflowScope();
  return useQuery(
    [QueryKeys.workflowChatWait, ...scope, assistantId, conversationId],
    () => dataService.getWorkflowChatWait(assistantId!, conversationId!),
    { enabled: Boolean(assistantId && conversationId && conversationId !== 'new'), retry: false },
  );
}

export function useWorkflowRunQuery(runId?: string) {
  const scope = useWorkflowScope();
  return useQuery(
    [QueryKeys.workflowRun, ...scope, runId],
    () => dataService.getWorkflowRun(runId!),
    {
      enabled: Boolean(runId),
      retry: false,
      refetchInterval: (data) =>
        data && ['PENDING', 'RUNNING'].includes(data.run.status) ? 2000 : false,
    },
  );
}

export function useWorkflowEventsQuery(runId?: string, running = false) {
  const scope = useWorkflowScope();
  return useInfiniteQuery(
    [QueryKeys.workflowEvents, ...scope, runId],
    ({ pageParam = 0 }: { pageParam?: number }) =>
      dataService.getWorkflowEvents(runId!, pageParam, 50),
    {
      enabled: Boolean(runId),
      retry: false,
      getNextPageParam: (page) => page.nextCursor,
      refetchInterval: running ? 2000 : false,
    },
  );
}

export function useWorkflowToolCatalogQuery() {
  const identity = useWorkflowScope();
  return useQuery(['workflowToolCatalog', ...identity], dataService.listWorkflowToolCatalog, {
    retry: false,
  });
}

export function useAgentWorkbenchQuery(assistantId?: string) {
  const identity = useWorkflowScope();
  return useQuery(
    ['agentWorkbench', ...identity, assistantId],
    () => dataService.getAgentWorkbench(assistantId!),
    { enabled: Boolean(assistantId), retry: false, refetchOnWindowFocus: false },
  );
}

export function useAgentWorkbenchMutations(assistantId: string) {
  const identity = useWorkflowScope();
  const client = useQueryClient();
  const key = ['agentWorkbench', ...identity, assistantId];
  const save = useMutation(
    (input: Parameters<typeof dataService.saveAgentWorkbench>[1]) =>
      dataService.saveAgentWorkbench(assistantId, input),
    {
      onSuccess: async (response) => {
        client.setQueryData(key, response);
        await client.invalidateQueries([QueryKeys.agents]);
      },
    },
  );
  const publish = useMutation(
    (input: Parameters<typeof dataService.publishAgentWorkbench>[1]) =>
      dataService.publishAgentWorkbench(assistantId, input),
    {
      onSuccess: async (response) => {
        client.setQueryData(key, response);
        await client.invalidateQueries([QueryKeys.agents]);
      },
    },
  );
  const debug = useMutation((input: Parameters<typeof dataService.debugAgentWorkbench>[1]) =>
    dataService.debugAgentWorkbench(assistantId, input),
  );
  return { save, publish, debug };
}

export function useWorkflowMigrationQuery() {
  const identity = useWorkflowScope();
  return useQuery(['workflowMigration', ...identity], dataService.getWorkflowMigration, {
    retry: false,
  });
}

export function useReusableWorkflowsQuery() {
  const identity = useWorkflowScope();
  return useQuery(['reusableWorkflows', ...identity], dataService.listReusableWorkflows, {
    retry: false,
  });
}

export function useWorkflowNodeDetailsQuery(runId?: string) {
  const scope = useWorkflowScope();
  return useInfiniteQuery(
    ['workflowNodeDetails', ...scope, runId],
    ({ pageParam }) => dataService.getWorkflowNodeDetails(runId!, pageParam),
    { enabled: Boolean(runId), getNextPageParam: (page) => page.nextCursor, retry: false },
  );
}

export function useSharedWorkflowsQuery() {
  const scope = useWorkflowScope();
  return useQuery(['sharedWorkflows', ...scope], dataService.listSharedWorkflows, { retry: false });
}
