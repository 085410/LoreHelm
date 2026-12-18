import type { TMCPToolInputSchema, TMCPPermissionServer } from './mcpPermissions';

export interface TMCPEnablementTool {
  name: string;
  description?: string;
  inputSchema?: TMCPToolInputSchema;
  enabled: boolean;
}

export interface TMCPEnablementServer {
  serverId: string;
  serverName: string;
  /** Read-only service label resolved from the authoritative configured name. */
  displayName?: string;
  title?: string;
  description?: string;
  icon?: string;
  sourceType: 'PLATFORM_MANAGED' | 'TENANT_MANAGED' | 'PERSONAL';
  connectionEditable?: boolean;
  deletable?: boolean;
  serverEnabled: boolean;
  discoveryStatus: 'ready' | 'unavailable';
  healthStatus?: TMCPPermissionServer['healthStatus'];
  healthCheckedAt?: string;
  tools: TMCPEnablementTool[];
}

export interface TMCPEnablementManagement {
  organization: boolean;
  catalog: boolean;
  networkPolicy: boolean;
}

export interface TMCPEnablementResponse {
  servers: TMCPEnablementServer[];
  ownedServers?: Pick<TMCPEnablementServer, 'serverId' | 'serverName' | 'title'>[];
  management?: TMCPEnablementManagement;
}

export interface TUpdateMCPEnablementRequest {
  serverEnabled?: boolean;
  tools?: Array<{
    name: string;
    enabled: boolean;
  }>;
}

export interface TUpdateMCPEnablementResponse {
  serverId: string;
  serverEnabled: boolean;
  disabledTools: string[];
}
