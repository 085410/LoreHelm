import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { PermissionBits, ResourceType } from '@lorehelm/data-provider';
import { createMethods, tenantStorage } from '@lorehelm/data-schemas';
import {
  AuthorizationService,
  createAuthorizationService,
  isOfficialResourceAuthor,
  tenantAdministratorScope,
  type AuthorizationUser,
} from '~/authorization';
import {
  canSeePersonalMCPServer,
  effectiveMCPServerScope,
  isTenantManagedMCPServer,
  ownsMCPServer,
} from './ownership';
import type { MCPOwnership } from './ownership';

export const MCPAuthorizationPermissions: Readonly<{
  USE_SERVER: PermissionBits;
  CALL_TOOL: PermissionBits;
}> = Object.freeze({
  USE_SERVER: PermissionBits.VIEW,
  CALL_TOOL: PermissionBits.VIEW,
});

export interface AuthorizableMCPServer extends MCPOwnership {
  _id: string | Types.ObjectId;
  tenantId?: string | null;
}

/**
 * Produces a stable ObjectId-compatible ACL resource ID for a virtual MCP tool.
 * The resource type provides the namespace; JSON encoding preserves exact server
 * and tool-name boundaries before the 96-bit digest is derived.
 */
export function createMCPToolResourceId(
  serverId: string | Types.ObjectId,
  toolName: string,
): string {
  const canonicalServerId = serverId.toString();
  if (!canonicalServerId || !toolName) {
    throw new Error('MCP server ID and tool name are required');
  }

  return createHash('sha256')
    .update(JSON.stringify(['mcpTool', canonicalServerId, toolName]), 'utf8')
    .digest('hex')
    .slice(0, 24);
}

/**
 * MCP-specific facade over the tenant-first AuthorizationService.
 * Server USE is mandatory before a tool CALL grant can take effect.
 */
export class MCPAuthorizationService {
  constructor(
    private readonly authorizationService: AuthorizationService,
    private readonly findToolResourceIds?: (
      serverId: string | Types.ObjectId,
    ) => Promise<Types.ObjectId[]>,
    private readonly resolveAdministratorScope?: (
      user: AuthorizationUser,
    ) => Promise<string | undefined>,
    private readonly resolveScope?: (
      server: AuthorizableMCPServer,
    ) => Promise<AuthorizableMCPServer>,
    private readonly isOfficial?: (user: AuthorizationUser) => Promise<boolean>,
  ) {}

  /** Retains unavailable services for their owner and explicitly authorized callers. */
  public async hasToolGrant(
    user: AuthorizationUser,
    server: AuthorizableMCPServer,
  ): Promise<boolean> {
    server = (await this.resolveScope?.(server)) ?? server;
    if (await this.hasTenantManagementAccess(user, server)) return true;
    const findToolResourceIds = this.findToolResourceIds;
    if (!findToolResourceIds || !user.tenantId || !(await this.canUseServer(user, server)))
      return false;
    try {
      const ids = await tenantStorage.run({ tenantId: user.tenantId }, () =>
        findToolResourceIds(server._id),
      );
      const decisions = await Promise.all(
        ids.map((resourceId) =>
          this.authorizationService.can({
            user,
            resource: {
              resourceType: ResourceType.MCP_TOOL,
              resourceId,
              tenantId: server.tenantId,
            },
            requiredPermission: MCPAuthorizationPermissions.CALL_TOOL,
          }),
        ),
      );
      return decisions.some(Boolean);
    } catch {
      return false;
    }
  }

  public async canUseServer(
    user: AuthorizationUser,
    server: AuthorizableMCPServer,
  ): Promise<boolean> {
    server = (await this.resolveScope?.(server)) ?? server;
    if (!canSeePersonalMCPServer(user, server)) return false;
    if (await this.hasTenantManagementAccess(user, server)) return true;
    return await this.authorizationService.can({
      user,
      resource: {
        resourceType: ResourceType.MCPSERVER,
        resourceId: server._id,
        tenantId: server.tenantId,
      },
      requiredPermission: MCPAuthorizationPermissions.USE_SERVER,
    });
  }

  public async canCallTool(
    user: AuthorizationUser,
    server: AuthorizableMCPServer,
    toolName: string,
  ): Promise<boolean> {
    server = (await this.resolveScope?.(server)) ?? server;
    if (!(await this.canUseServer(user, server))) {
      return false;
    }

    return await this.canCallToolWithServerAccess(user, server, toolName);
  }

  public async getAllowedTools(
    user: AuthorizationUser,
    server: AuthorizableMCPServer,
    toolNames: readonly string[],
  ): Promise<string[]> {
    server = (await this.resolveScope?.(server)) ?? server;
    if (!(await this.canUseServer(user, server))) {
      return [];
    }

    const uniqueToolNames = [...new Set(toolNames.filter((toolName) => toolName.length > 0))];
    const decisions = await Promise.all(
      uniqueToolNames.map(async (toolName) => ({
        toolName,
        allowed: await this.canCallToolWithServerAccess(user, server, toolName),
      })),
    );

    return decisions.filter(({ allowed }) => allowed).map(({ toolName }) => toolName);
  }

  private async canCallToolWithServerAccess(
    user: AuthorizationUser,
    server: AuthorizableMCPServer,
    toolName: string,
  ): Promise<boolean> {
    if (await this.hasTenantManagementAccess(user, server)) return true;
    try {
      return await this.authorizationService.can({
        user,
        resource: {
          resourceType: ResourceType.MCP_TOOL,
          resourceId: createMCPToolResourceId(server._id, toolName),
          tenantId: server.tenantId,
        },
        requiredPermission: MCPAuthorizationPermissions.CALL_TOOL,
      });
    } catch {
      return false;
    }
  }

  private async hasTenantManagementAccess(
    user: AuthorizationUser,
    server: AuthorizableMCPServer,
  ): Promise<boolean> {
    if (ownsMCPServer(user, server)) return true;
    if (server.sourceType === 'PLATFORM_MANAGED' && user.tenantId === server.tenantId)
      return (await this.isOfficial?.(user)) === true;
    if (!user.tenantId || user.tenantId !== server.tenantId || !isTenantManagedMCPServer(server))
      return false;
    try {
      return (await this.resolveAdministratorScope?.(user)) === server.tenantId;
    } catch {
      return false;
    }
  }
}

export function createMCPAuthorizationService(
  mongoose: typeof import('mongoose'),
): MCPAuthorizationService {
  return new MCPAuthorizationService(
    createAuthorizationService(mongoose),
    createMethods(mongoose).findMCPToolResourceIds,
    (user) => tenantAdministratorScope(mongoose, user.id, user.role),
    (server) => effectiveMCPServerScope(mongoose, server),
    (user) => isOfficialResourceAuthor(mongoose, user.id, user.tenantId ?? undefined),
  );
}
