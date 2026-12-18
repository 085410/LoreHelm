import { logger } from '@lorehelm/data-schemas';
import {
  getMCPStateEventBus,
  MCPStateAudiences,
  MCPStateScopes,
  publishMCPStateChanged,
} from '../mcp/stateEvents';

export const AGENT_STATE_CHANGED = 'AGENT_STATE_CHANGED' as const;

export async function emitTenantAgentInventoryChanged(
  tenantId: string,
  userId?: string,
): Promise<void> {
  try {
    await publishMCPStateChanged({
      scope: MCPStateScopes.AGENT_INVENTORY,
      audience: userId ? MCPStateAudiences.USER : MCPStateAudiences.TENANT,
      tenantId,
      ...(userId && { userId }),
    });
  } catch (error) {
    logger.warn('[Agent State Events] Failed to publish inventory invalidation', {
      tenantId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function subscribeToTenantAgentInventory({
  userId,
  tenantId,
  onEvent,
}: {
  userId: string;
  tenantId: string;
  onEvent: () => void;
}): () => void {
  return getMCPStateEventBus().subscribe({
    userId,
    tenantId,
    onEvent: (event) => {
      if (event.scope === MCPStateScopes.AGENT_INVENTORY) {
        onEvent();
      }
    },
  });
}
