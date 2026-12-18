import { useQuery } from '@tanstack/react-query';
import type { UseQueryOptions } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { TModelService } from '@lorehelm/data-provider';

export function useModelServicesQuery(config?: UseQueryOptions<TModelService[]>) {
  return useQuery<TModelService[]>(
    [QueryKeys.modelServices],
    () => dataService.listModelServices(),
    { retry: false, refetchOnWindowFocus: false, ...config },
  );
}
