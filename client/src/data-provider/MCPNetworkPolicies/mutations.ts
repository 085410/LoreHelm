import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type {
  TMCPNetworkAccessScope,
  TMCPNetworkPolicyInput,
  TMCPNetworkPolicyStatus,
} from '@lorehelm/data-provider';

export function useCreateMCPNetworkPolicyMutation() {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.createMCPNetworkPolicy], {
    mutationFn: (payload: TMCPNetworkPolicyInput) => dataService.createMCPNetworkPolicy(payload),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.mcpNetworkPolicies]),
  });
}

export function useUpdateMCPNetworkPolicyMutation() {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateMCPNetworkPolicy], {
    mutationFn: (variables: {
      policyId: string;
      status?: TMCPNetworkPolicyStatus;
      description?: string;
    }) => {
      const { policyId, ...payload } = variables;
      return dataService.updateMCPNetworkPolicy(policyId, payload);
    },
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.mcpNetworkPolicies]),
  });
}

export function useDeleteMCPNetworkPolicyMutation() {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.deleteMCPNetworkPolicy], {
    mutationFn: (policyId: string) => dataService.deleteMCPNetworkPolicy(policyId),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.mcpNetworkPolicies]),
  });
}

export function useCheckMCPNetworkAccessMutation(scope: TMCPNetworkAccessScope = 'TENANT') {
  return useMutation([MutationKeys.checkMCPNetworkAccess, scope], {
    mutationFn: (url: string) => dataService.checkMCPNetworkAccess(url, scope),
  });
}
