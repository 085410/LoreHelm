export type MCPDisplayNameMetadata = {
  displayName?: string | null;
  title?: string | null;
  sourceType?: 'PLATFORM_MANAGED' | 'TENANT_MANAGED' | 'PERSONAL' | null;
};

export function normalizeMCPDisplayName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  return name || undefined;
}

export function resolveMCPDisplayName(
  metadata: MCPDisplayNameMetadata,
  historicalName?: string | null,
): string | undefined {
  const projected = normalizeMCPDisplayName(metadata.displayName);
  if (projected) return projected;

  if (metadata.sourceType !== 'PLATFORM_MANAGED') {
    const tenantName = normalizeMCPDisplayName(metadata.title);
    if (tenantName) return tenantName;
  }

  return normalizeMCPDisplayName(historicalName);
}
