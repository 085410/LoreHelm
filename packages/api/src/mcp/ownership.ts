import type { Types } from 'mongoose';
import { findTenantResourceOwner, type AuthorizationUser } from '~/authorization';

export type MCPOwnership = {
  tenantId?: string | null;
  sourceType?: 'PLATFORM_MANAGED' | 'TENANT_MANAGED' | 'PERSONAL';
  author?: string | Types.ObjectId | null;
};

export function ownsMCPServer(user: AuthorizationUser, server: MCPOwnership): boolean {
  return Boolean(
    user.id &&
      user.tenantId &&
      user.tenantId === server.tenantId &&
      server.sourceType !== 'PLATFORM_MANAGED' &&
      server.author?.toString() === user.id,
  );
}

export function canSeePersonalMCPServer(user: AuthorizationUser, server: MCPOwnership): boolean {
  return server.sourceType !== 'PERSONAL' || ownsMCPServer(user, server);
}

export function isTenantManagedMCPServer(server: MCPOwnership): boolean {
  return (server.sourceType ?? 'TENANT_MANAGED') === 'TENANT_MANAGED';
}

export async function effectiveMCPServerScope<T extends MCPOwnership>(
  mongoose: typeof import('mongoose'),
  server: T,
): Promise<T> {
  if (!server.tenantId || !isTenantManagedMCPServer(server)) return server;
  const owner = await findTenantResourceOwner(mongoose, server.tenantId);
  return owner && String(server.author) === owner ? server : { ...server, sourceType: 'PERSONAL' };
}

export function canDeleteMCPServer(
  user: AuthorizationUser,
  server: MCPOwnership,
  tenantAdministrator = false,
): boolean {
  return Boolean(
    user.id &&
      user.tenantId &&
      user.tenantId === server.tenantId &&
      server.sourceType !== 'PLATFORM_MANAGED' &&
      ((tenantAdministrator && isTenantManagedMCPServer(server)) || ownsMCPServer(user, server)),
  );
}

export interface MCPConnectionEditAccess {
  organization: boolean;
  tenantAdministrator?: boolean;
}

export function canEditMCPConnection(user: AuthorizationUser, server: MCPOwnership): boolean {
  return ownsMCPServer(user, server);
}
