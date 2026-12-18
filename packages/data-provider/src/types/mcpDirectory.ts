import type { TMCPEnablementManagement, TMCPEnablementServer } from './mcpEnablement';

export const MCP_DIRECTORY_CATEGORIES = [
  'BUSINESS_DATA',
  'RAG_KNOWLEDGE',
  'KNOWLEDGE_GRAPH',
  'OTHER',
] as const;

export type MCPDirectoryCategory = (typeof MCP_DIRECTORY_CATEGORIES)[number];
export type MCPDirectoryServer = TMCPEnablementServer & {
  category: MCPDirectoryCategory;
  available: boolean;
};
export type MCPDirectoryResponse = {
  servers: MCPDirectoryServer[];
  management?: TMCPEnablementManagement;
};
export type MCPDirectoryUpdate = { category: MCPDirectoryCategory };
