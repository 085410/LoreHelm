export const MCP_STATE_CHANGED = 'MCP_STATE_CHANGED' as const;

export type TMCPStateScope =
  | 'enablement'
  | 'authorization'
  | 'server'
  | 'catalog'
  | 'entitlement'
  | 'network_policy'
  | 'feature_permission';

export type TMCPStateChangedEvent = {
  type: typeof MCP_STATE_CHANGED;
  scope: TMCPStateScope;
};

export function parseMCPStateChangedEvent(payload: unknown): TMCPStateChangedEvent | null {
  const data =
    typeof payload === 'string'
      ? (() => {
          try {
            return JSON.parse(payload) as unknown;
          } catch {
            return null;
          }
        })()
      : payload;
  if (data == null || typeof data !== 'object') {
    return null;
  }
  const record = data as Record<string, unknown>;
  if (record.type !== MCP_STATE_CHANGED || typeof record.scope !== 'string') {
    return null;
  }
  const scopes: TMCPStateScope[] = [
    'enablement',
    'authorization',
    'server',
    'catalog',
    'entitlement',
    'network_policy',
    'feature_permission',
  ];
  if (!scopes.includes(record.scope as TMCPStateScope)) {
    return null;
  }
  return { type: MCP_STATE_CHANGED, scope: record.scope as TMCPStateScope };
}
