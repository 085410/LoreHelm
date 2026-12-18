import { logger, SYSTEM_TENANT_ID } from '@lorehelm/data-schemas';
import type { Request, Response, NextFunction } from 'express';
import { buildTenantContext, runWithTenantContext } from './tenant';
import type { TenantAuthBootstrap } from '~/tenants/authBootstrap';

/**
 * Pre-authentication tenant context middleware for unauthenticated routes.
 *
 * Reads the tenant identifier from the `X-Tenant-Id` request header and wraps
 * downstream handlers in `tenantStorage.run()` so that Mongoose queries and
 * config resolution run within the correct tenant scope.
 *
 * **Where to use**: Mount on routes that must be tenant-aware before
 * authentication has occurred:
 * - `GET /api/config` — login page needs tenant-specific config (social logins, registration)
 * - Legacy password-reset routes that have not yet migrated to validated selectors
 * - `/oauth/*` — OAuth callback flows
 * - `GET /api/share/:shareId` — public shared conversation links
 *
 * **How the header gets set**: The deployment's reverse proxy, auth gateway,
 * or OpenID strategy sets `X-Tenant-Id` based on subdomain, path, or OIDC claim.
 * This middleware does NOT resolve tenants from subdomains or tokens — that is
 * the responsibility of the deployment layer.
 *
 * **Design**: Intentionally minimal. No subdomain parsing, no OIDC claim
 * extraction, no YAML-driven strategy. Multi-tenant deployments can:
 * 1. Set the header in the reverse proxy / ingress (simplest),
 * 2. Replace this middleware's resolver logic entirely, or
 * 3. Layer additional resolution on top (e.g., OpenID `tenant` claim → header).
 *
 * This legacy middleware must not be used for local login, registration, refresh,
 * or protected JWT bootstrap. Those paths use TenantAuthBootstrap and the
 * validated middleware below. If no header is present, downstream runs without tenant ALS context (same as
 * single-tenant mode), while request logging context can still propagate.
 */
const MAX_TENANT_ID_LENGTH = 128;
const VALID_TENANT_ID = /^[-a-zA-Z0-9_.]+$/;

export function preAuthTenantMiddleware(req: Request, res: Response, next: NextFunction): void {
  const raw = req.headers['x-tenant-id'];
  const requestContext = buildTenantContext({ headers: req.headers });

  if (!raw || typeof raw !== 'string') {
    runWithTenantContext(requestContext, next);
    return;
  }

  const tenantId = raw.trim();

  if (!tenantId) {
    runWithTenantContext(requestContext, next);
    return;
  }

  if (tenantId === SYSTEM_TENANT_ID) {
    runWithTenantContext(requestContext, () => {
      logger.warn('[preAuthTenant] Rejected __SYSTEM__ sentinel in X-Tenant-Id header', {
        ip: req.ip,
        path: req.path,
      });
      next();
    });
    return;
  }

  if (tenantId.length > MAX_TENANT_ID_LENGTH || !VALID_TENANT_ID.test(tenantId)) {
    runWithTenantContext(requestContext, () => {
      logger.warn('[preAuthTenant] Rejected malformed X-Tenant-Id header', {
        ip: req.ip,
        length: tenantId.length,
        path: req.path,
      });
      next();
    });
    return;
  }

  runWithTenantContext(buildTenantContext({ headers: req.headers }, tenantId), next);
}

/**
 * Resolves untrusted local-login/register selectors through the global Tenant control plane
 * before entering tenant ALS. Raw selector values are never used as request tenant identity.
 */
export function createValidatedPreAuthTenantMiddleware(deps: {
  tenantAuthBootstrap: TenantAuthBootstrap;
}): (req: Request, res: Response, next: NextFunction) => Promise<void> {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestContext = buildTenantContext({ headers: req.headers });
    try {
      const resolved = await deps.tenantAuthBootstrap.resolvePreAuthSelectors({
        slug: req.headers['x-tenant-slug'],
        canonicalId: req.headers['x-tenant-id'],
      });
      if (resolved.mode === 'legacy') {
        runWithTenantContext(requestContext, next);
        return;
      }

      const tenantId = resolved.tenant._id;
      (req as Request & { tenantId?: string }).tenantId = tenantId;
      runWithTenantContext(buildTenantContext({ headers: req.headers, tenantId }, tenantId), next);
    } catch (error) {
      logger.warn('[validatedPreAuthTenant] Local auth tenant resolution rejected', {
        path: req.path,
        code:
          error && typeof error === 'object' && 'code' in error
            ? String(error.code)
            : 'TENANT_INVALID',
      });
      res.status(401).json({ message: 'Invalid credentials' });
    }
  };
}
