import { Document, Types } from 'mongoose';
import type { MCPServerDB } from '@lorehelm/data-provider';
import type { MCPHealthSnapshot, MCPServerSourceType, MCPInspectionState } from './mcpProduct';
import type { MCPSemanticMetadata } from './businessSkill';

/**
 * Mongoose document interface for MCP Server
 * Extends API interface with Mongoose-specific database fields
 */
export interface MCPServerDocument
  extends Omit<MCPServerDB, 'author' | '_id' | 'catalogId' | 'entitlementId'>,
    Document<Types.ObjectId> {
  author?: Types.ObjectId; // Absent only for PLATFORM_MANAGED servers.
  tenantId?: string;
  sourceType?: MCPServerSourceType;
  /** Internal tenant-scoped display-name comparison key. */
  displayNameKey?: string;
  catalogId?: Types.ObjectId;
  entitlementId?: Types.ObjectId;
  status?: 'ACTIVE' | 'DISABLED';
  health?: MCPHealthSnapshot;
  inspection?: MCPInspectionState;
  semanticMetadata?: MCPSemanticMetadata;
}
