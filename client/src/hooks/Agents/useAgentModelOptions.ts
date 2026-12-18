import { useMemo } from 'react';
import { useGetModelsQuery } from '@lorehelm/data-provider/react-query';
import { EModelEndpoint, isAssistantsEndpoint } from '@lorehelm/data-provider';
import { createProviderOption } from '~/utils';
import useGetAgentsConfig from './useGetAgentsConfig';

/** Uses the same endpoint configuration and `/api/models` data as the
 * upstream Agent Builder, while keeping provider filtering in one place for
 * LoreHelm's tenant and platform assistant forms. */
export default function useAgentModelOptions() {
  const modelsQuery = useGetModelsQuery({ refetchOnMount: 'always' });
  const { agentsConfig, endpointsConfig } = useGetAgentsConfig();
  const availableModels = useMemo(() => modelsQuery.data ?? {}, [modelsQuery.data]);
  const allowedProviders = useMemo(
    () => new Set(agentsConfig?.allowedProviders),
    [agentsConfig?.allowedProviders],
  );
  const providers = useMemo(
    () =>
      Object.keys(endpointsConfig ?? {})
        .filter(
          (key) =>
            !isAssistantsEndpoint(key) &&
            (allowedProviders.size > 0 ? allowedProviders.has(key) : true) &&
            key !== EModelEndpoint.agents &&
            (availableModels[key]?.length ?? 0) > 0,
        )
        .map((provider) => ({
          ...createProviderOption(provider),
          label:
            endpointsConfig?.[provider]?.modelDisplayLabel ?? createProviderOption(provider).label,
        })),
    [allowedProviders, availableModels, endpointsConfig],
  );

  return {
    models: availableModels,
    providers,
    isLoading: modelsQuery.isLoading,
    isError: modelsQuery.isError,
  };
}
