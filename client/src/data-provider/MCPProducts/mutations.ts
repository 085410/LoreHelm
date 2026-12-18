import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type {
  TMCPServiceCatalogInput,
  TMCPServiceCatalogUpdate,
  TRevokeMCPProductEntitlementRequest,
  TUpdateMCPProductEntitlementRequest,
} from '@lorehelm/data-provider';
import { invalidateMCPStateQueries } from '~/hooks/MCP/mcpStateQueries';

export const useCreateMCPProductCatalogMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.createMCPProductCatalog], {
    mutationFn: (payload: TMCPServiceCatalogInput) => dataService.createMCPProductCatalog(payload),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.mcpProductCatalogs]),
  });
};

export const useUpdateMCPProductCatalogMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateMCPProductCatalog], {
    mutationFn: ({
      catalogId,
      payload,
    }: {
      catalogId: string;
      payload: TMCPServiceCatalogUpdate;
    }) => dataService.updateMCPProductCatalog(catalogId, payload),
    onSuccess: () => invalidateMCPStateQueries(queryClient, 'catalog'),
  });
};

export const useDeleteMCPProductCatalogMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.deleteMCPProductCatalog], {
    mutationFn: (catalogId: string) => dataService.deleteMCPProductCatalog(catalogId),
    onSuccess: (_data, catalogId) => {
      queryClient.invalidateQueries([QueryKeys.mcpProductCatalogs]);
      queryClient.removeQueries([QueryKeys.mcpProductDistribution, catalogId]);
    },
  });
};

export const useUpdateMCPProductEntitlementMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateMCPProductEntitlement], {
    mutationFn: (payload: TUpdateMCPProductEntitlementRequest) =>
      dataService.updateMCPProductEntitlement(payload),
    onSuccess: () => invalidateMCPStateQueries(queryClient, 'entitlement'),
  });
};

export const useRevokeMCPProductEntitlementMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.revokeMCPProductEntitlement], {
    mutationFn: (payload: TRevokeMCPProductEntitlementRequest) =>
      dataService.revokeMCPProductEntitlement(payload),
    onSuccess: (_data, payload) => {
      queryClient.invalidateQueries([QueryKeys.mcpProductDistribution, payload.catalogId]);
      queryClient.invalidateQueries([QueryKeys.mcpServers]);
      queryClient.invalidateQueries([QueryKeys.mcpTools]);
      queryClient.invalidateQueries([QueryKeys.mcpEnablement]);
      queryClient.invalidateQueries([QueryKeys.mcpPermissionServers]);
      queryClient.invalidateQueries([QueryKeys.agentProductDistribution]);
    },
  });
};
