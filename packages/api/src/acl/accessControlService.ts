import { Types } from 'mongoose';
import { createMethods, logger } from '@lorehelm/data-schemas';
import {
  AccessRoleIds,
  PermissionBits,
  PrincipalType,
  ResourceType,
} from '@lorehelm/data-provider';
import type { AllMethods, IAclEntry } from '@lorehelm/data-schemas';
import type { ClientSession, DeleteResult } from 'mongoose';

import type { ResolvedPrincipal } from '~/types/principal';
import { filterVisibleAgentIds, listOwnOfficialAgentIds } from '~/authorization/administrator';

export class AccessControlService {
  private _dbMethods: AllMethods;

  constructor(private readonly mongoose: typeof import('mongoose')) {
    this._dbMethods = createMethods(mongoose);
  }

  /**
   * Grant a permission to a principal for a resource using a role
   * @param {Object} params - Parameters for granting role-based permission
   * @param {string} params.principalType - PrincipalType.USER, PrincipalType.GROUP, or PrincipalType.PUBLIC
   * @param {string|mongoose.Types.ObjectId|null} params.principalId - The ID of the principal (null for PrincipalType.PUBLIC)
   * @param {string} params.resourceType - Type of resource (e.g., 'agent')
   * @param {string|mongoose.Types.ObjectId} params.resourceId - The ID of the resource
   * @param {string} params.accessRoleId - The ID of the role (e.g., AccessRoleIds.AGENT_VIEWER, AccessRoleIds.AGENT_EDITOR)
   * @param {Types.ObjectId} params.grantedBy - User ID granting the permission
   * @param {ClientSession} [params.session] - Optional MongoDB session for transactions
   * @param {Date} [params.expiredAt] - Optional expiration for resource-tied permissions
   * @returns {Promise<IAclEntry>} The created or updated ACL entry
   */
  public async grantPermission(args: {
    principalType: PrincipalType;
    principalId: string | Types.ObjectId | null;
    resourceType: string;
    resourceId: string | Types.ObjectId;
    accessRoleId: AccessRoleIds;

    grantedBy?: string | Types.ObjectId;
    session?: ClientSession;
    roleId?: string | Types.ObjectId;
    expiredAt?: Date;
    mcpServerId?: string | Types.ObjectId;
  }): Promise<IAclEntry | null> {
    const {
      principalType,
      principalId,
      resourceType,
      resourceId,
      accessRoleId,
      grantedBy,
      session,
      expiredAt,
      mcpServerId,
    } = args;
    try {
      if (!Object.values(PrincipalType).includes(principalType)) {
        throw new Error(`Invalid principal type: ${principalType}`);
      }

      if (principalType !== PrincipalType.PUBLIC && !principalId) {
        throw new Error('Principal ID is required for user, group, and role principals');
      }

      // Validate principalId based on type
      if (principalId && principalType === PrincipalType.ROLE) {
        // Role IDs are strings (role names)
        if (typeof principalId !== 'string' || principalId.trim().length === 0) {
          throw new Error(`Invalid role ID: ${principalId}`);
        }
      } else if (
        principalType &&
        principalType !== PrincipalType.PUBLIC &&
        (!principalId || !Types.ObjectId.isValid(principalId))
      ) {
        // User and Group IDs must be valid ObjectIds
        throw new Error(`Invalid principal ID: ${principalId}`);
      }

      if (!resourceId || !Types.ObjectId.isValid(resourceId)) {
        throw new Error(`Invalid resource ID: ${resourceId}`);
      }

      this.validateResourceType(resourceType as ResourceType);
      await this.assertMCPShareable(resourceType, resourceId, mcpServerId);

      // Get the role to determine permission bits
      let role = await this._dbMethods.findRoleByIdentifier(accessRoleId);
      if (!role) {
        /**
         * AccessRole is tenant-isolated. Existing tenants can predate newly
         * introduced resource roles (for example MCP_TOOL_CALLER), so seed the
         * idempotent defaults inside the caller's current tenant context and
         * retry. This is not a cross-tenant/system fallback.
         */
        await this._dbMethods.seedDefaultRoles();
        role = await this._dbMethods.findRoleByIdentifier(accessRoleId);
      }
      if (!role) {
        throw new Error(`Role ${accessRoleId} not found`);
      }

      // Ensure the role is for the correct resource type
      if (role.resourceType !== resourceType) {
        throw new Error(
          `Role ${accessRoleId} is for ${role.resourceType} resources, not ${resourceType}`,
        );
      }
      return await this._dbMethods.grantPermission(
        principalType,
        principalId,
        resourceType,
        resourceId,
        role.permBits,
        grantedBy,
        session,
        role._id,
        expiredAt,
        mcpServerId,
      );
    } catch (error) {
      logger.error(
        `[PermissionService.grantPermission] Error: ${error instanceof Error ? error.message : ''}`,
        error,
      );
      throw error;
    }
  }

  /**
   * Find all resources of a specific type that a user has access to with specific permission bits
   * @param {Object} params - Parameters for finding accessible resources
   * @param {string | Types.ObjectId} params.userId - The ID of the user
   * @param {string} [params.role] - Optional user role (if not provided, will query from DB)
   * @param {string} params.resourceType - Type of resource (e.g., 'agent')
   * @param {number} params.requiredPermissions - The minimum permission bits required (e.g., 1 for VIEW, 3 for VIEW+EDIT)
   * @returns {Promise<Array>} Array of resource IDs
   */
  public async findAccessibleResources({
    userId,
    role,
    resourceType,
    requiredPermissions,
  }: {
    userId: string | Types.ObjectId;
    role?: string;
    resourceType: string;
    requiredPermissions: number;
  }): Promise<Types.ObjectId[]> {
    try {
      const principalsList = await this.getUserPrincipals({ userId, role, resourceType });
      const ids = await this.findAccessibleResourcesForPrincipals({
        principalsList,
        resourceType,
        requiredPermissions,
      });
      return resourceType === ResourceType.AGENT || resourceType === ResourceType.REMOTE_AGENT
        ? await filterVisibleAgentIds(this.mongoose, String(userId), ids)
        : ids;
    } catch (error) {
      if (error instanceof Error) {
        logger.error(`[PermissionService.findAccessibleResources] Error: ${error.message}`);
        // Re-throw validation errors
        if (error.message.includes('requiredPermissions must be')) {
          throw error;
        }
      }
      return [];
    }
  }

  public async getUserPrincipals({
    userId,
    role,
    resourceType,
  }: {
    userId: string | Types.ObjectId;
    role?: string;
    resourceType?: string;
  }): Promise<ResolvedPrincipal[]> {
    return await this._dbMethods.getUserPrincipals({ userId, role, resourceType });
  }

  public async findAccessibleResourcesForPrincipals({
    principalsList,
    resourceType,
    requiredPermissions,
  }: {
    principalsList: ResolvedPrincipal[];
    resourceType: string;
    requiredPermissions: number;
  }): Promise<Types.ObjectId[]> {
    try {
      if (typeof requiredPermissions !== 'number' || requiredPermissions < 1) {
        throw new Error('requiredPermissions must be a positive number');
      }

      this.validateResourceType(resourceType as ResourceType);

      if (principalsList.length === 0) {
        return [];
      }

      return await this._dbMethods.findAccessibleResources(
        principalsList,
        resourceType,
        requiredPermissions,
      );
    } catch (error) {
      if (error instanceof Error) {
        logger.error(
          `[PermissionService.findAccessibleResourcesForPrincipals] Error: ${error.message}`,
        );
        if (error.message.includes('requiredPermissions must be')) {
          throw error;
        }
      }
      return [];
    }
  }

  /**
   * Find all publicly accessible resources of a specific type
   * @param {Object} params - Parameters for finding publicly accessible resources
   * @param {ResourceType} params.resourceType - Type of resource (e.g., 'agent')
   * @param {number} params.requiredPermissions - The minimum permission bits required (e.g., 1 for VIEW, 3 for VIEW+EDIT)
   * @returns {Promise<Types.ObjectId[]>} Array of resource IDs
   */
  public async findPubliclyAccessibleResources({
    resourceType,
    requiredPermissions,
  }: {
    resourceType: ResourceType;
    requiredPermissions: number;
  }): Promise<Types.ObjectId[]> {
    try {
      if (typeof requiredPermissions !== 'number' || requiredPermissions < 1) {
        throw new Error('requiredPermissions must be a positive number');
      }

      this.validateResourceType(resourceType);

      return await this._dbMethods.findPublicResourceIds(resourceType, requiredPermissions);
    } catch (error) {
      if (error instanceof Error) {
        logger.error(`[PermissionService.findPubliclyAccessibleResources] Error: ${error.message}`);
        // Re-throw validation errors
        if (error.message.includes('requiredPermissions must be')) {
          throw error;
        }
      }
      return [];
    }
  }

  /**
   * Get effective permissions for multiple resources in a batch operation
   * Returns map of resourceId → effectivePermissionBits
   *
   * @param {Object} params - Parameters
   * @param {string|mongoose.Types.ObjectId} params.userId - User ID
   * @param {string} [params.role] - User role (for group membership)
   * @param {string} params.resourceType - Resource type (must be valid ResourceType)
   * @param {Array<mongoose.Types.ObjectId>} params.resourceIds - Array of resource IDs
   * @returns {Promise<Map<string, number>>} Map of resourceId string → permission bits
   * @throws {Error} If resourceType is invalid
   */
  public async getResourcePermissionsMap({
    userId,
    role,
    resourceType,
    resourceIds,
  }: {
    userId: string | Types.ObjectId;
    role: string;
    resourceType: ResourceType;
    resourceIds: (string | Types.ObjectId)[];
  }): Promise<Map<string, number>> {
    // Validate resource type - throw on invalid type
    this.validateResourceType(resourceType);

    // Handle empty input
    if (!Array.isArray(resourceIds) || resourceIds.length === 0) {
      return new Map();
    }

    try {
      // Get user principals (user + groups + public)
      const principals = await this._dbMethods.getUserPrincipals({ userId, role, resourceType });

      // Use batch method from aclEntry
      const permissionsMap = await this._dbMethods.getEffectivePermissionsForResources(
        principals,
        resourceType,
        resourceIds,
      );

      logger.debug(
        `[PermissionService.getResourcePermissionsMap] Computed permissions for ${resourceIds.length} resources, ${permissionsMap.size} have permissions`,
      );

      return permissionsMap;
    } catch (error) {
      if (error instanceof Error) {
        logger.error(
          `[PermissionService.getResourcePermissionsMap] Error: ${error.message}`,
          error,
        );
      }
      throw error;
    }
  }

  /**
   * Remove all permissions for a resource (cleanup when resource is deleted)
   * @param {Object} params - Parameters for removing all permissions
   * @param {string} params.resourceType - Type of resource (e.g., 'agent', 'prompt')
   * @param {string|mongoose.Types.ObjectId} params.resourceId - The ID of the resource
   * @returns {Promise<DeleteResult>} Result of the deletion operation
   */
  public async removeAllPermissions({
    resourceType,
    resourceId,
  }: {
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
  }): Promise<DeleteResult> {
    try {
      this.validateResourceType(resourceType);

      if (!resourceId || !Types.ObjectId.isValid(resourceId)) {
        throw new Error(`Invalid resource ID: ${resourceId}`);
      }

      const result = await this._dbMethods.deleteAclEntries({
        resourceType,
        resourceId,
      });

      return result;
    } catch (error) {
      if (error instanceof Error) {
        logger.error(`[PermissionService.removeAllPermissions] Error: ${error.message}`);
      }
      throw error;
    }
  }

  /** Removes all MCP tool grants associated with a deleted MCP server. */
  public async removeMCPToolPermissions({
    serverId,
  }: {
    serverId: string | Types.ObjectId;
  }): Promise<DeleteResult> {
    if (!serverId || !Types.ObjectId.isValid(serverId)) {
      throw new Error(`Invalid MCP server ID: ${serverId}`);
    }
    return await this._dbMethods.deleteAclEntries({
      resourceType: ResourceType.MCP_TOOL,
      mcpServerId: new Types.ObjectId(serverId),
    });
  }

  /**
   * Check if a user has specific permission bits on a resource
   * @param {Object} params - Parameters for checking permissions
   * @param {string|mongoose.Types.ObjectId} params.userId - The ID of the user
   * @param {string} [params.role] - Optional user role (if not provided, will query from DB)
   * @param {string} params.resourceType - Type of resource (e.g., 'agent')
   * @param {string|mongoose.Types.ObjectId} params.resourceId - The ID of the resource
   * @param {number} params.requiredPermissions - The permission bits required (e.g., 1 for VIEW, 3 for VIEW+EDIT)
   * @returns {Promise<boolean>} Whether the user has the required permission bits
   */
  public async checkPermission({
    userId,
    role,
    resourceType,
    resourceId,
    requiredPermission,
  }: {
    userId: string;
    role?: string;
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
    requiredPermission: number;
  }): Promise<boolean> {
    try {
      if (typeof requiredPermission !== 'number' || requiredPermission < 1) {
        throw new Error('requiredPermission must be a positive number');
      }

      this.validateResourceType(resourceType);

      if (resourceType === ResourceType.AGENT || resourceType === ResourceType.REMOTE_AGENT) {
        if (!(await filterVisibleAgentIds(this.mongoose, userId, [resourceId])).length)
          return false;
        if (
          resourceType === ResourceType.AGENT &&
          requiredPermission === PermissionBits.VIEW &&
          (await listOwnOfficialAgentIds(this.mongoose, userId, [resourceId])).length
        )
          return true;
      }

      // Get all principals for the user (user + groups + public)
      const principals = await this._dbMethods.getUserPrincipals({ userId, role, resourceType });

      if (principals.length === 0) {
        return false;
      }

      return await this._dbMethods.hasPermission(
        principals,
        resourceType,
        resourceId,
        requiredPermission,
      );
    } catch (error) {
      if (error instanceof Error) {
        logger.error(`[PermissionService.checkPermission] Error: ${error.message}`);
        // Re-throw validation errors
        if (error.message.includes('requiredPermission must be')) {
          throw error;
        }
      }
      return false;
    }
  }

  /** Checks a permission for exactly the supplied principal(s), without user
   * principal expansion. Used by management surfaces to show configured ACL
   * state separately from effective user permissions. */
  public async checkPermissionForPrincipals({
    principalsList,
    resourceType,
    resourceId,
    requiredPermission,
  }: {
    principalsList: ResolvedPrincipal[];
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
    requiredPermission: number;
  }): Promise<boolean> {
    if (typeof requiredPermission !== 'number' || requiredPermission < 1) {
      return false;
    }
    try {
      this.validateResourceType(resourceType);
      return await this._dbMethods.hasPermission(
        principalsList,
        resourceType,
        resourceId,
        requiredPermission,
      );
    } catch {
      return false;
    }
  }

  /** Revokes one principal's ACL entry for a resource. */
  public async revokePermission({
    principalType,
    principalId,
    resourceType,
    resourceId,
    session,
  }: {
    principalType: PrincipalType;
    principalId: string | Types.ObjectId | null;
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
    session?: ClientSession;
  }): Promise<DeleteResult> {
    this.validateResourceType(resourceType);
    return await this._dbMethods.revokePermission(
      principalType,
      principalId,
      resourceType,
      resourceId,
      session,
    );
  }

  private async assertMCPShareable(
    resourceType: string,
    resourceId: string | Types.ObjectId,
    mcpServerId?: string | Types.ObjectId,
  ): Promise<void> {
    let serverId: string | Types.ObjectId | undefined;
    if (resourceType === ResourceType.MCPSERVER) serverId = resourceId;
    if (resourceType === ResourceType.MCP_TOOL) serverId = mcpServerId;
    if (!serverId) return;
    const server = await this._dbMethods.findMCPServerByObjectId(serverId);
    if (server?.sourceType === 'PERSONAL')
      throw Object.assign(new Error('Personal MCP services cannot be shared'), {
        statusCode: 403,
        code: 'PERSONAL_MCP_NOT_SHAREABLE',
      });
  }

  /**
   * Atomically adds/removes individual permission bits without overwriting
   * unrelated lifecycle permissions. A zero-bit result removes the ACL row.
   */
  public async modifyPermissionBits({
    principalType,
    principalId,
    resourceType,
    resourceId,
    addBits,
    removeBits,
    grantedBy,
    session,
    mcpServerId,
  }: {
    principalType: PrincipalType;
    principalId: string | Types.ObjectId | null;
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
    addBits?: number | null;
    removeBits?: number | null;
    grantedBy?: string | Types.ObjectId;
    session?: ClientSession;
    mcpServerId?: string | Types.ObjectId;
  }): Promise<IAclEntry | null> {
    this.validateResourceType(resourceType);
    if (addBits) await this.assertMCPShareable(resourceType, resourceId, mcpServerId);
    if (!Object.values(PrincipalType).includes(principalType)) {
      throw new Error(`Invalid principal type: ${principalType}`);
    }
    if (principalType !== PrincipalType.PUBLIC && !principalId) {
      throw new Error('Principal ID is required for user, group, and role principals');
    }
    if (principalId && principalType === PrincipalType.ROLE) {
      if (typeof principalId !== 'string' || principalId.trim().length === 0) {
        throw new Error(`Invalid role ID: ${principalId}`);
      }
    } else if (
      principalType !== PrincipalType.PUBLIC &&
      (!principalId || !Types.ObjectId.isValid(principalId))
    ) {
      throw new Error(`Invalid principal ID: ${principalId}`);
    }
    if (!resourceId || !Types.ObjectId.isValid(resourceId)) {
      throw new Error(`Invalid resource ID: ${resourceId}`);
    }

    let entry = await this._dbMethods.modifyPermissionBits(
      principalType,
      principalId,
      resourceType,
      resourceId,
      addBits,
      removeBits,
      session,
      mcpServerId,
    );

    if (!entry && addBits) {
      const initialBits = addBits & ~(removeBits ?? 0);
      if (initialBits === 0) {
        return null;
      }
      const exactRole = await this._dbMethods.findRoleByPermissions(resourceType, initialBits);
      entry = await this._dbMethods.grantPermission(
        principalType,
        principalId,
        resourceType,
        resourceId,
        initialBits,
        grantedBy,
        session,
        exactRole?._id,
        undefined,
        mcpServerId,
      );
    }

    if (entry?.permBits === 0) {
      await this._dbMethods.revokePermission(
        principalType,
        principalId,
        resourceType,
        resourceId,
        session,
      );
      return null;
    }
    return entry;
  }

  /**
   * Check if a resource has a PUBLIC AclEntry (accessible to everyone).
   * Unlike checkPermission, this does not require a user context.
   */
  public async hasPublicAccess({
    resourceType,
    resourceId,
  }: {
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
  }): Promise<boolean> {
    try {
      this.validateResourceType(resourceType);
      return await this._dbMethods.hasPermission(
        [{ principalType: PrincipalType.PUBLIC }],
        resourceType,
        resourceId,
        PermissionBits.VIEW,
      );
    } catch (error) {
      if (error instanceof Error) {
        logger.error(`[PermissionService.hasPublicAccess] Error: ${error.message}`);
      }
      return false;
    }
  }

  /**
   * Validates that the resourceType is one of the supported enum values
   * @param {string} resourceType - The resource type to validate
   * @throws {Error} If resourceType is not valid
   */
  private validateResourceType(resourceType: ResourceType): void {
    const validTypes = Object.values(ResourceType);
    if (!validTypes.includes(resourceType)) {
      throw new Error(
        `Invalid resourceType: ${resourceType}. Valid types: ${validTypes.join(', ')}`,
      );
    }
  }
}
