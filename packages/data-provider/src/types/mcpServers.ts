import type { MCPOptions, MCPServerUserInput } from '../mcp';

/**
 * Base MCP Server interface
 * Core structure shared between API and database layers
 */
export interface IMCPServerDB {
  configVersion?: number;
  _id?: string; // MongoDB ObjectId (used for ACL/permissions)
  serverName: string;
  config: MCPOptions;
  author?: string | null;
  sourceType?: 'PLATFORM_MANAGED' | 'TENANT_MANAGED' | 'PERSONAL';
  catalogId?: string;
  entitlementId?: string;
  /** Server-level lifecycle. Missing legacy values are treated as ACTIVE. */
  status?: 'ACTIVE' | 'DISABLED';
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * User-managed MCP Server (standalone, not attached to agent)
 * API type for frontend/backend communication
 * Similar to Agent type - includes populated author fields
 */
export type MCPServerDB = IMCPServerDB;

/**
 * Parameters for creating a new user-managed MCP server
 * Note: Only UI-editable fields are allowed (excludes server-managed fields)
 */
export type MCPServerCreateParams = {
  serverName: string;
  config: MCPServerUserInput; // UI fields only (title, description, url, oauth, iconPath)
};

/**
 * Parameters for updating an existing user-managed MCP server
 * Note: Only UI-editable fields are allowed (excludes server-managed fields)
 */
export type MCPServerUpdateParams = {
  expectedConfigVersion?: number;
  config?: MCPServerUserInput; // UI fields only (title, description, url, oauth, iconPath)
};

export type MCPServerLifecycleStatus = 'ACTIVE' | 'DISABLED';

/**
 * Response for MCP server list endpoint
 */
export type MCPServerDBObjectResponse = {
  author?: string;
  configVersion?: number;
  dbId?: string;
  serverName: string;
  /** Read-only service label; never accepted by create/update payloads. */
  displayName?: string;
  /** Safe status flags; secret values are never returned by the API. */
  apiKeyConfigured?: boolean;
  oauthClientSecretConfigured?: boolean;
  /** True if access is only via agent (not directly shared with user) */
  consumeOnly?: boolean;
  sourceType?: 'PLATFORM_MANAGED' | 'TENANT_MANAGED' | 'PERSONAL';
  catalogId?: string;
  entitlementId?: string;
} & MCPOptions;

export type MCPServersListResponse = Record<string, MCPServerDBObjectResponse>;
