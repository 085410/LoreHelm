import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type {
  TAgentServiceCatalogInput,
  TAgentServiceCatalogUpdate,
  TUpdateAgentProductEntitlementRequest,
} from '@lorehelm/data-provider';

export const useCreateAgentProductCatalogMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.createAgentProductCatalog], {
    mutationFn: (payload: TAgentServiceCatalogInput) =>
      dataService.createAgentProductCatalog(payload),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.agentProductCatalogs]),
  });
};

export const useUpdateAgentProductCatalogMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateAgentProductCatalog], {
    mutationFn: ({
      catalogId,
      payload,
    }: {
      catalogId: string;
      payload: TAgentServiceCatalogUpdate;
    }) => dataService.updateAgentProductCatalog(catalogId, payload),
    onSuccess: async (_data, payload) => {
      await Promise.all([
        queryClient.invalidateQueries([QueryKeys.agentProductCatalogs]),
        queryClient.invalidateQueries([QueryKeys.agentProductDistribution, payload.catalogId]),
        queryClient.invalidateQueries([QueryKeys.agentInventory]),
        queryClient.invalidateQueries([QueryKeys.agents]),
        queryClient.invalidateQueries([QueryKeys.agent]),
      ]);
    },
  });
};

export const useDeleteAgentProductCatalogMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.deleteAgentProductCatalog], {
    mutationFn: (catalogId: string) => dataService.deleteAgentProductCatalog(catalogId),
    onSuccess: (_data, catalogId) => {
      queryClient.invalidateQueries([QueryKeys.agentProductCatalogs]);
      queryClient.removeQueries([QueryKeys.agentProductDistribution, catalogId]);
    },
  });
};

export const useUpdateAgentProductEntitlementMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateAgentProductEntitlement], {
    mutationFn: (payload: TUpdateAgentProductEntitlementRequest) =>
      dataService.updateAgentProductEntitlement(payload),
    onSuccess: (_data, payload) =>
      queryClient.invalidateQueries([QueryKeys.agentProductDistribution, payload.catalogId]),
  });
};

export const useRevokeAgentProductEntitlementMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.revokeAgentProductEntitlement], {
    mutationFn: ({ catalogId, tenantId }: { catalogId: string; tenantId: string }) =>
      dataService.revokeAgentProductEntitlement(catalogId, tenantId),
    onSuccess: (_data, payload) => {
      queryClient.invalidateQueries([QueryKeys.agentProductDistribution, payload.catalogId]);
      queryClient.invalidateQueries([QueryKeys.agentInventory]);
      queryClient.invalidateQueries([QueryKeys.agents]);
      queryClient.invalidateQueries([QueryKeys.agent]);
    },
  });
};

export const useRepublishAgentProductMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.republishAgentProduct], {
    mutationFn: ({ catalogId, tenantId }: { catalogId: string; tenantId: string }) =>
      dataService.republishAgentProduct(catalogId, tenantId),
    onSuccess: async (_data, payload) => {
      await Promise.all([
        queryClient.invalidateQueries([QueryKeys.agentProductCatalogs]),
        queryClient.invalidateQueries([QueryKeys.agentProductDistribution, payload.catalogId]),
        queryClient.invalidateQueries([QueryKeys.agentInventory]),
        queryClient.invalidateQueries([QueryKeys.agents]),
        queryClient.invalidateQueries([QueryKeys.agent]),
      ]);
    },
  });
};
