import { Constants } from '@lorehelm/data-provider';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';

/** An incomplete listing must never become an authoritative empty/deleted catalog. */
export async function listCompleteMCPTools(
  client: Pick<Client, 'listTools'>,
  timeout = 30_000,
): Promise<Tool[]> {
  const deadline = Date.now() + Math.min(Math.max(timeout, 1000), 60_000);
  const tools = new Map<string, Tool>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  for (let page = 0; page < 128; page++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('MCP_INVENTORY_TIMEOUT');
    const result = await client.listTools(cursor ? { cursor } : undefined, {
      timeout: remaining,
      maxTotalTimeout: remaining,
    });
    bytes += Buffer.byteLength(JSON.stringify(result));
    if (bytes > 8 * 1024 * 1024) throw new Error('MCP_INVENTORY_TOO_LARGE');
    for (const tool of result.tools) {
      if (!tool.name || tool.name.includes(Constants.mcp_delimiter) || tools.has(tool.name))
        throw new Error('MCP_INVENTORY_INVALID_TOOL');
      tools.set(tool.name, tool);
      if (tools.size > 8000) throw new Error('MCP_INVENTORY_TOO_MANY_TOOLS');
    }
    if (!result.nextCursor) return [...tools.values()];
    if (cursors.has(result.nextCursor)) throw new Error('MCP_INVENTORY_REPEATED_CURSOR');
    cursor = result.nextCursor;
    cursors.add(cursor);
  }
  throw new Error('MCP_INVENTORY_TOO_MANY_PAGES');
}
