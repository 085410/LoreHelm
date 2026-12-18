import React, { useMemo, useCallback } from 'react';
import { useGetModelsQuery } from '@lorehelm/data-provider/react-query';
import {
  alternateName,
  EModelEndpoint,
  getEndpointField,
  getConfigDefaults,
  isAssistantsEndpoint,
} from '@lorehelm/data-provider';
import type {
  TEndpointsConfig,
  TAssistantsMap,
  TStartupConfig,
  Agent,
} from '@lorehelm/data-provider';
import type { Endpoint } from '~/common';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';
import { useGetEndpointsQuery } from '~/data-provider';
import { mapEndpoints, getIconKey } from '~/utils';
import { icons } from './Icons';

const defaultInterface = getConfigDefaults().interface;
const endpointLabelKeys: Record<string, TranslationKeys> = {
  agents: 'com_endpoint_my_agents',
  'alibaba bailian': 'com_endpoint_alibaba_bailian',
  阿里云百炼: 'com_endpoint_alibaba_bailian',
  'zhipu ai': 'com_endpoint_zhipu_ai',
  '智谱 ai': 'com_endpoint_zhipu_ai',
};

export const useEndpoints = ({
  agents: _agents,
  assistantsMap: _assistantsMap,
  endpointsConfig,
  startupConfig,
}: {
  agents?: Agent[] | null;
  assistantsMap?: TAssistantsMap;
  endpointsConfig: TEndpointsConfig;
  startupConfig: TStartupConfig | undefined;
}) => {
  const localize = useLocalize();
  const modelsQuery = useGetModelsQuery();
  const { data: endpoints = [] } = useGetEndpointsQuery({ select: mapEndpoints });
  const interfaceConfig = startupConfig?.interface ?? defaultInterface;
  const includedEndpoints = useMemo(
    () => new Set(startupConfig?.modelSpecs?.addedEndpoints ?? []),
    [startupConfig?.modelSpecs?.addedEndpoints],
  );
  const includedEndpointOrder = useMemo(
    () =>
      new Map(
        (startupConfig?.modelSpecs?.addedEndpoints ?? []).map((endpoint, index) => [
          endpoint,
          index,
        ]),
      ),
    [startupConfig?.modelSpecs?.addedEndpoints],
  );

  const filteredEndpoints = useMemo(() => {
    if (!interfaceConfig.modelSelect) {
      return [];
    }
    const result: EModelEndpoint[] = [];
    for (let i = 0; i < endpoints.length; i++) {
      if (endpoints[i] === EModelEndpoint.agents || isAssistantsEndpoint(endpoints[i])) {
        continue;
      }
      if (includedEndpoints.size > 0 && !includedEndpoints.has(endpoints[i])) {
        continue;
      }
      result.push(endpoints[i]);
    }

    if (includedEndpointOrder.size > 0) {
      result.sort(
        (a, b) =>
          (includedEndpointOrder.get(a) ?? Number.MAX_SAFE_INTEGER) -
          (includedEndpointOrder.get(b) ?? Number.MAX_SAFE_INTEGER),
      );
    }

    return result;
  }, [endpoints, includedEndpoints, includedEndpointOrder, interfaceConfig.modelSelect]);

  const endpointRequiresUserKey = useCallback(
    (ep: string) => {
      return !!getEndpointField(endpointsConfig, ep, 'userProvide');
    },
    [endpointsConfig],
  );

  const mappedEndpoints: Endpoint[] = useMemo(() => {
    return filteredEndpoints.reduce<Endpoint[]>((acc, ep) => {
      const endpointType = getEndpointField(endpointsConfig, ep, 'type');
      const iconKey = getIconKey({ endpoint: ep, endpointsConfig, endpointType });
      const Icon = icons[iconKey];
      const endpointIconURL = getEndpointField(endpointsConfig, ep, 'iconURL');
      const hasModels = (modelsQuery.data?.[ep]?.length ?? 0) > 0;
      if (!hasModels) {
        return acc;
      }

      // Base result object with formatted default icon
      const endpointLabelKey = endpointLabelKeys[ep.toLowerCase()];
      const result: Endpoint = {
        value: ep,
        label: endpointLabelKey
          ? localize(endpointLabelKey)
          : alternateName[ep] || getEndpointField(endpointsConfig, ep, 'modelDisplayLabel') || ep,
        hasModels,
        icon: Icon
          ? React.createElement(Icon, {
              size: 20,
              className: 'text-text-primary shrink-0 icon-md',
              iconURL: endpointIconURL,
              endpoint: ep,
            })
          : null,
      };

      result.models = modelsQuery.data?.[ep]?.map((model) => ({
        name: model,
        isGlobal: false,
      }));

      acc.push(result);
      return acc;
    }, []);
  }, [endpointsConfig, filteredEndpoints, localize, modelsQuery.data]);

  return {
    mappedEndpoints,
    endpointRequiresUserKey,
  };
};

export default useEndpoints;
