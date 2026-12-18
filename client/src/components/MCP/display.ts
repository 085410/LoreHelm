import { resolveMCPDisplayName } from '@lorehelm/data-provider';
import type { MCPDisplayNameMetadata } from '@lorehelm/data-provider';

export function getMCPDisplayName(
  metadata: MCPDisplayNameMetadata,
  unavailableLabel: string,
  historicalName?: string | null,
): string {
  return resolveMCPDisplayName(metadata, historicalName) ?? unavailableLabel;
}
