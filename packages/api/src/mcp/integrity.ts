import { PermissionBits, PrincipalType, ResourceType } from '@lorehelm/data-provider';
import type { IAclEntry, MCPServerDocument } from '@lorehelm/data-schemas';

const MCP_LIFECYCLE_BITS = PermissionBits.EDIT | PermissionBits.DELETE | PermissionBits.SHARE;

export interface MCPPermissionMutation {
  principalType: PrincipalType;
  principalId?: string | null;
  permBits?: number;
}

export class LastMCPServerOwnerError extends Error {
  constructor() {
    super('A tenant-managed MCP server must retain at least one lifecycle owner');
    this.name = 'LastMCPServerOwnerError';
  }
}

function principalKey(principalType: PrincipalType, principalId?: unknown): string {
  return `${principalType}:${principalId == null ? '' : String(principalId)}`;
}

function isLifecycleOwner(entry: { principalType: PrincipalType; permBits: number }): boolean {
  return (
    entry.principalType !== PrincipalType.PUBLIC &&
    (entry.permBits & MCP_LIFECYCLE_BITS) === MCP_LIFECYCLE_BITS
  );
}

/**
 * Prevents a tenant-managed MCP server from transitioning from one or more
 * lifecycle owners to none. Legacy ownerless resources remain editable so
 * unrelated permission changes do not make them permanently unrepairable.
 */
export function assertMCPServerRetainsLifecycleOwner({
  server,
  currentEntries,
  updatedPrincipals,
  revokedPrincipals,
}: {
  server: MCPServerDocument;
  currentEntries: readonly IAclEntry[];
  updatedPrincipals: readonly MCPPermissionMutation[];
  revokedPrincipals: readonly MCPPermissionMutation[];
}): void {
  if ((server.sourceType ?? 'TENANT_MANAGED') === 'PLATFORM_MANAGED') {
    return;
  }

  const entries = new Map(
    currentEntries.map((entry) => [
      principalKey(entry.principalType, entry.principalId),
      { principalType: entry.principalType, permBits: entry.permBits },
    ]),
  );
  const currentOwnerCount = [...entries.values()].filter(isLifecycleOwner).length;
  if (currentOwnerCount === 0) {
    return;
  }

  for (const principal of updatedPrincipals) {
    if (principal.permBits == null) {
      continue;
    }
    entries.set(principalKey(principal.principalType, principal.principalId), {
      principalType: principal.principalType,
      permBits: principal.permBits,
    });
  }
  for (const principal of revokedPrincipals) {
    entries.delete(principalKey(principal.principalType, principal.principalId));
  }

  if (![...entries.values()].some(isLifecycleOwner)) {
    throw new LastMCPServerOwnerError();
  }
}

export function isMCPServerResource(resourceType: string): boolean {
  return resourceType === ResourceType.MCPSERVER;
}
