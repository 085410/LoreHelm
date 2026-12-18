import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { TenantRepository } from './repository';

export interface CurrentTenantHandlerDeps {
  repository: Pick<TenantRepository, 'findActiveByCanonicalId'>;
}

/**
 * Returns metadata for the tenant already established by authenticated JWT bootstrap.
 * The handler intentionally accepts no tenant selector or tenant identifier from the request.
 */
export function createCurrentTenantHandler(deps: CurrentTenantHandlerDeps) {
  return async function getCurrentTenant(req: ServerRequest, res: Response): Promise<Response> {
    const tenantId = req.user?.tenantId;
    if (typeof tenantId !== 'string' || !tenantId.trim()) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const tenant = await deps.repository.findActiveByCanonicalId(tenantId);
    if (!tenant) {
      return res.status(403).json({ error: 'Tenant is unavailable' });
    }

    return res.status(200).json({
      tenant: {
        id: tenant._id,
        slug: tenant.slug,
        name: tenant.name,
        avatar: tenant.avatar,
        status: tenant.status,
        createdAt: tenant.createdAt,
        updatedAt: tenant.updatedAt,
      },
    });
  };
}
