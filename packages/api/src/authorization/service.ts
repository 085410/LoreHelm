import type { Types } from 'mongoose';
import { tenantStorage } from '@lorehelm/data-schemas';
import { AccessControlService } from '~/acl/accessControlService';
import type { ResourceType } from '@lorehelm/data-provider';

export interface AuthorizationUser {
  id: string;
  tenantId?: string | null;
  role?: string;
}

export interface TenantAuthorizationResource {
  resourceType: ResourceType;
  resourceId: string | Types.ObjectId;
  tenantId?: string | null;
}

export interface AuthorizationCheck {
  user: AuthorizationUser;
  resource: TenantAuthorizationResource;
  requiredPermission: number;
}

export interface ResourcePermissionEvaluator {
  checkPermission(args: {
    userId: string;
    role?: string;
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
    requiredPermission: number;
  }): Promise<boolean>;
}

export class AuthorizationDeniedError extends Error {
  public readonly code = 'AUTHORIZATION_DENIED';
  public readonly statusCode = 403;

  constructor() {
    super('Access denied');
    this.name = 'AuthorizationDeniedError';
  }
}

/**
 * Tenant-first resource authorization facade.
 *
 * This class deliberately does not implement a second policy engine. Once the
 * tenant boundary is proven, it delegates principal expansion and ACL bitmask
 * evaluation to the existing AccessControlService. Missing tenant identity,
 * cross-tenant resources, and ACL failures all deny access.
 */
export class AuthorizationService {
  constructor(private readonly permissionEvaluator: ResourcePermissionEvaluator) {}

  public async can({ user, resource, requiredPermission }: AuthorizationCheck): Promise<boolean> {
    if (
      !user.id ||
      !user.tenantId ||
      !resource.tenantId ||
      user.tenantId !== resource.tenantId ||
      !Number.isInteger(requiredPermission) ||
      requiredPermission < 1
    ) {
      return false;
    }

    try {
      const current = tenantStorage.getStore();
      return await tenantStorage.run(
        { ...(current?.tenantId === user.tenantId && current), tenantId: user.tenantId },
        async () =>
          this.permissionEvaluator.checkPermission({
            userId: user.id,
            role: user.role,
            resourceType: resource.resourceType,
            resourceId: resource.resourceId,
            requiredPermission,
          }),
      );
    } catch {
      return false;
    }
  }

  public async require(check: AuthorizationCheck): Promise<void> {
    if (!(await this.can(check))) {
      throw new AuthorizationDeniedError();
    }
  }
}

export function createAuthorizationService(
  mongoose: typeof import('mongoose'),
): AuthorizationService {
  return new AuthorizationService(new AccessControlService(mongoose));
}
