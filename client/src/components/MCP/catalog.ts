import type { MCPDirectoryCategory, MCPDirectoryServer } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { sortMCPServersForDisplay } from './Center/utils';

export const MCP_DIRECTORY_LABELS: Record<MCPDirectoryCategory | 'ALL', TranslationKeys> = {
  ALL: 'com_ui_mcp_directory_all',
  BUSINESS_DATA: 'com_ui_mcp_directory_business',
  RAG_KNOWLEDGE: 'com_ui_mcp_directory_rag',
  KNOWLEDGE_GRAPH: 'com_ui_mcp_directory_graph',
  OTHER: 'com_ui_mcp_directory_other',
};
export function filterMCPDirectory(
  servers: readonly MCPDirectoryServer[],
  search: string,
  category: MCPDirectoryCategory | 'ALL',
  fallback: string,
): MCPDirectoryServer[] {
  const needle = search.trim().toLocaleLowerCase();
  return sortMCPServersForDisplay<MCPDirectoryServer>(servers, fallback).filter(
    (server) =>
      (category === 'ALL' || category === server.category) &&
      [
        server.displayName,
        server.title,
        server.description,
        ...server.tools.map((tool) => tool.name),
      ]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase()
        .includes(needle),
  );
}
