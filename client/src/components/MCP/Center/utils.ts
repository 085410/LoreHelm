import type { TMCPEnablementServer } from '@lorehelm/data-provider';
import { getMCPDisplayName } from '~/components/MCP/display';

type MCPServerSource = {
  sourceType?: TMCPEnablementServer['sourceType'];
};

const MCP_SOURCE_PRIORITY: Record<TMCPEnablementServer['sourceType'], number> = {
  PLATFORM_MANAGED: 0,
  TENANT_MANAGED: 1,
  PERSONAL: 2,
};

export function sortMCPServersForDisplay<
  T extends MCPServerSource & { displayName?: string; title?: string },
>(servers: readonly T[], unavailableLabel: string): T[] {
  return servers
    .map((server, index) => ({ server, index }))
    .sort(
      (left, right) =>
        (left.server.sourceType ? MCP_SOURCE_PRIORITY[left.server.sourceType] : 3) -
          (right.server.sourceType ? MCP_SOURCE_PRIORITY[right.server.sourceType] : 3) ||
        getMCPDisplayName(left.server, unavailableLabel).localeCompare(
          getMCPDisplayName(right.server, unavailableLabel),
          undefined,
          { sensitivity: 'base' },
        ) ||
        left.index - right.index,
    )
    .map(({ server }) => server);
}

export function getMCPServerName(
  server: Pick<TMCPEnablementServer, 'displayName' | 'title'>,
  unavailableLabel: string,
): string {
  return getMCPDisplayName(server, unavailableLabel);
}
