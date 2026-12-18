import type { RemoteKnowledgeSource } from '@lorehelm/data-provider';

export function filterKnowledgeSources(sources: RemoteKnowledgeSource[], search: string) {
  const query = search.trim().toLocaleLowerCase();
  if (!query) return sources;
  return sources.filter((source) =>
    `${source.name} ${source.description || ''}`.toLocaleLowerCase().includes(query),
  );
}

export function knowledgeSourceParams(sourceId: string): URLSearchParams {
  return new URLSearchParams({ source: sourceId });
}
