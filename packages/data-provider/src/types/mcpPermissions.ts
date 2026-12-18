import type { PrincipalType } from '../accessPermissions';

export interface TMCPPermissionMembers {
  toolCount: number | null;
  authorizedLabels?: Array<{ id: string; name: string; isDefault: boolean }>;
  members: Array<{
    id: string;
    name: string | null;
    serverAllowed: boolean;
    allowedTools: number | null;
    sources: Array<'DIRECT' | 'INHERITED' | 'OWNER'>;
  }>;
}

export type TMCPPermissionPrincipalType =
  | PrincipalType.USER
  | PrincipalType.GROUP
  | PrincipalType.ROLE;

export interface TMCPPermissionPrincipal {
  principalType: TMCPPermissionPrincipalType;
  principalId: string;
}

export interface TMCPPermissionTool {
  name: string;
  description?: string;
  /** Direct ACL grant for the selected principal. */
  allowed: boolean;
  /** Effective access after expanding all principals and enforcing server access. */
  effectiveAllowed: boolean;
  /** Direct ACL grant held by the selected user's tenant role. USER principals only. */
  roleAllowed?: boolean;
  labelAllowed?: boolean;
}

export type TMCPToolSchemaValue = string | number | boolean | null;

export type TMCPToolSchemaNode =
  | TMCPToolSchemaValue
  | TMCPToolSchemaNode[]
  | { [key: string]: TMCPToolSchemaNode | undefined };

export type TMCPToolContractSchema = { [key: string]: TMCPToolSchemaNode | undefined };

/** Complete schema JSON; management views may project a smaller display subset. */
export interface TMCPToolInputSchema {
  [key: string]: TMCPToolSchemaNode | undefined;
  type?: string | string[];
  description?: string;
  enum?: TMCPToolSchemaValue[];
  items?: TMCPToolInputSchema;
  properties?: Record<string, TMCPToolInputSchema>;
  required?: string[];
  oneOf?: TMCPToolInputSchema[];
  anyOf?: TMCPToolInputSchema[];
}

export interface TMCPPermissionDiscoveredTool {
  name: string;
  description?: string;
  inputSchema?: TMCPToolContractSchema;
  outputSchema?: TMCPToolContractSchema;
}

export interface TMCPPermissionServer {
  id: string;
  serverName: string;
  /** Read-only service label resolved from the authoritative configured name. */
  displayName?: string;
  catalogId?: string;
  title?: string;
  description?: string;
  icon?: string;
  sourceType: 'PLATFORM_MANAGED' | 'TENANT_MANAGED' | 'PERSONAL';
  transport?: string;
  endpointHost?: string;
  connectionEditable: boolean;
  deletable: boolean;
  /** Server-level lifecycle; distinct from user and Assistant enablement. */
  status: 'ACTIVE' | 'DISABLED';
  discoveryStatus: 'ready' | 'unavailable';
  /** Last persisted connection check, separate from manual enable/disable. */
  healthStatus?: 'UNKNOWN' | 'AVAILABLE' | 'UNAVAILABLE';
  healthCheckedAt?: string;
  inspectionStatus?: 'SUCCESS' | 'FAILED' | 'MANUAL_REQUIRED';
  nextInspectionAt?: string;
  /** Current catalog/entitlement/server availability for new Assistant authoring selections. */
  authoringAvailable?: boolean;
  tools: TMCPPermissionDiscoveredTool[];
}

export interface TUpdateMCPServerLifecycleRequest {
  status: 'ACTIVE' | 'DISABLED';
}

export interface TMCPPermissionServersResponse {
  servers: TMCPPermissionServer[];
}

export interface TMCPPermissionStateResponse {
  server: Pick<TMCPPermissionServer, 'id' | 'serverName' | 'displayName' | 'title'>;
  principal: TMCPPermissionPrincipal;
  /** Direct ACL grant for the selected principal. */
  serverAllowed: boolean;
  /** Effective access after expanding all principals. */
  serverEffectiveAllowed: boolean;
  /** Tenant role evaluated for a USER principal. */
  inheritedRole?: string;
  /** Direct server ACL grant held by inheritedRole. USER principals only. */
  serverRoleAllowed?: boolean;
  inheritedLabel?: { id: string; name: string; isDefault: boolean };
  inheritedLabels?: Array<{ id: string; name: string; isDefault: boolean }>;
  serverLabelAllowed?: boolean;
  discoveryStatus: 'ready' | 'unavailable';
  tools: TMCPPermissionTool[];
}

export interface TUpdateMCPPermissionRequest extends TMCPPermissionPrincipal {
  serverAllowed: boolean;
  tools: Array<{ name: string; allowed: boolean }>;
}

export interface TUpdateMCPLabelMembersRequest {
  labelId: string;
  userIds: string[];
  serverAllowed: boolean;
  tools: Array<{ name: string; allowed: boolean }>;
}
