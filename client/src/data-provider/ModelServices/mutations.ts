import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type {
  TAddModelServiceManualModelRequest,
  TModelService,
  TModelServiceProviderId,
  TUpdateModelServiceRequest,
} from '@lorehelm/data-provider';

function useRefreshModelServices() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries([QueryKeys.modelServices]);
    queryClient.invalidateQueries([QueryKeys.models]);
    queryClient.invalidateQueries([QueryKeys.endpoints]);
    queryClient.invalidateQueries([QueryKeys.agent]);
  };
}

export function useUpdateModelServiceMutation() {
  const refresh = useRefreshModelServices();
  return useMutation(
    [MutationKeys.updateModelService],
    ({
      providerId,
      data,
    }: {
      providerId: TModelServiceProviderId;
      data: TUpdateModelServiceRequest;
    }) => dataService.updateModelService(providerId, data),
    { onSuccess: refresh },
  );
}

export function useRevealModelServiceApiKeyMutation() {
  return useMutation(
    [MutationKeys.revealModelServiceApiKey],
    (providerId: TModelServiceProviderId) => dataService.revealModelServiceApiKey(providerId),
  );
}

export function useDeleteModelServiceMutation() {
  const refresh = useRefreshModelServices();
  return useMutation(
    [MutationKeys.deleteModelService],
    (providerId: TModelServiceProviderId) => dataService.deleteModelService(providerId),
    { onSuccess: refresh },
  );
}

export function useAddModelServiceManualModelMutation() {
  const queryClient = useQueryClient();
  const refresh = useRefreshModelServices();
  return useMutation(
    [MutationKeys.addModelServiceManualModel],
    ({
      providerId,
      data,
    }: {
      providerId: TModelServiceProviderId;
      data: TAddModelServiceManualModelRequest;
    }) => dataService.addModelServiceManualModel(providerId, data),
    {
      onSuccess: (provider) => {
        queryClient.setQueryData<TModelService[]>([QueryKeys.modelServices], (current) =>
          current?.map((item) => (item.providerId === provider.providerId ? provider : item)),
        );
        refresh();
      },
    },
  );
}

export function useTestModelServiceMutation() {
  const refresh = useRefreshModelServices();
  return useMutation(
    [MutationKeys.testModelService],
    (providerId: TModelServiceProviderId) => dataService.testModelService(providerId),
    { onSuccess: refresh },
  );
}

export function useDiscoverModelServiceMutation() {
  const queryClient = useQueryClient();
  const refresh = useRefreshModelServices();
  return useMutation(
    [MutationKeys.discoverModelService],
    (providerId: TModelServiceProviderId) => dataService.discoverModelServiceModels(providerId),
    {
      onSuccess: ({ provider }) => {
        queryClient.setQueryData<TModelService[]>([QueryKeys.modelServices], (current) =>
          current?.map((item) => (item.providerId === provider.providerId ? provider : item)),
        );
        refresh();
      },
    },
  );
}
