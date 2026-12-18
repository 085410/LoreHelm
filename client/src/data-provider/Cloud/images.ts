import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService } from '@lorehelm/data-provider';
import type { QueryClient } from '@tanstack/react-query';

const imageKey = 'cloud-market-image';

function trimImages(client: QueryClient): void {
  const queries = client.getQueryCache().findAll([imageKey]);
  let bytes = queries.reduce(
    (total, query) => total + (query.state.data instanceof Blob ? query.state.data.size : 0),
    0,
  );
  let count = queries.length;
  for (const query of queries.sort((a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt)) {
    if (count <= 128 && bytes <= 16 * 1024 * 1024) break;
    if (query.getObserversCount() || query.state.fetchStatus === 'fetching') continue;
    if (query.state.data instanceof Blob) bytes -= query.state.data.size;
    count--;
    client.removeQueries({ queryKey: query.queryKey, exact: true });
  }
}

export function useCloudImage(path?: string) {
  const client = useQueryClient();
  const match = path?.match(
    /^\/api\/cloud-mcp\/market\/([a-f0-9]{32})\/images\/(icon|[a-f0-9]{24})$/,
  );
  const query = useQuery(
    [imageKey, path],
    async ({ signal }) => {
      const blob = await dataService.cloudImage(match![1], match![2], signal);
      if (blob.type !== 'image/png' || blob.size > 8 * 1024 * 1024)
        throw new Error('CLOUD_IMAGE_BLOCKED');
      return blob;
    },
    {
      enabled: !!match,
      staleTime: 10 * 60_000,
      cacheTime: 10 * 60_000,
      retry: false,
      refetchOnWindowFocus: false,
      onSettled: () => trimImages(client),
    },
  );
  useEffect(() => () => trimImages(client), [client]);
  return query.data;
}
