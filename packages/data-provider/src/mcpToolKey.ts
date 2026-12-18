import { Constants } from './config';

export type ParsedMCPToolKey = {
  toolName: string;
  serverName: string;
};

/** Canonical serialization used by Agent.tools for one exact MCP tool. */
export function createMCPToolKey(toolName: string, serverName: string): string {
  return `${toolName}${Constants.mcp_delimiter}${serverName}`;
}

/** Parses only the canonical two-segment Agent MCP tool-key format. */
export function parseMCPToolKey(toolKey: unknown): ParsedMCPToolKey | null {
  if (typeof toolKey !== 'string' || !toolKey) {
    return null;
  }
  const parts = toolKey.split(Constants.mcp_delimiter);
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }
  return { toolName: parts[0], serverName: parts[1] };
}
