import { logger, SYSTEM_TENANT_ID } from '@lorehelm/data-schemas';
import type { ITenant } from '@lorehelm/data-schemas';
import type { Response } from 'express';
import type { ServerRequest, RequestBody } from '~/types/http';
import type { createLorePierTenantHandlers } from './lorepierProvisioning';
import { TenantRepository } from './repository';
import { openInitialTenantAdmin } from './initialAdmin';
import {
  TenantProvisioningConflictError,
  TenantProvisioningError,
  TenantProvisioningService,
  isTenantAvatarUrl,
} from './provisioning';

interface TenantCreateBody {
  slug?: unknown;
  avatar?: unknown;
  name?: unknown;
}

interface TenantStatusBody {
  status?: unknown;
}

function getCallerId(req: Pick<ServerRequest, 'user'>): string | null {
  return req.user?._id?.toString() ?? req.user?.id ?? null;
}

export interface TenantAdminHandlersDeps {
  repository: TenantRepository;
  provisioning: TenantProvisioningService;
  findInitialAdminEnvelope: (tenantId: string) => Promise<string | undefined>;
  deleteDisabledTenant: (tenantId: string) => Promise<boolean>;
  updateTenantProfile: (
    tenantId: string,
    profile: { name: string; avatar?: string },
  ) => Promise<ITenant | null>;
  listLorePierState?: ReturnType<typeof createLorePierTenantHandlers>['listState'];
}

export function createTenantAdminHandlers(deps: TenantAdminHandlersDeps): {
  createTenant: (req: ServerRequest, res: Response) => Promise<Response>;
  listTenants: (req: ServerRequest, res: Response) => Promise<Response>;
  getInitialAdmin: (
    req: ServerRequest<RequestBody, { tenantId: string }>,
    res: Response,
  ) => Promise<Response>;
  getTenant: (
    req: ServerRequest<RequestBody, { tenantId: string }>,
    res: Response,
  ) => Promise<Response>;
  updateTenantStatus: (
    req: ServerRequest<TenantStatusBody, { tenantId: string }>,
    res: Response,
  ) => Promise<Response>;
  updateTenantProfile: (
    req: ServerRequest<TenantCreateBody, { tenantId: string }>,
    res: Response,
  ) => Promise<Response>;
  deleteTenant: (
    req: ServerRequest<RequestBody, { tenantId: string }>,
    res: Response,
  ) => Promise<Response>;
} {
  async function createTenant(req: ServerRequest, res: Response): Promise<Response> {
    const callerId = getCallerId(req);
    if (!callerId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { slug, name, avatar } = (req.body ?? {}) as TenantCreateBody;
    if (
      typeof slug !== 'string' ||
      typeof name !== 'string' ||
      (avatar != null && typeof avatar !== 'string')
    ) {
      return res.status(400).json({ error: 'Invalid tenant provisioning request' });
    }

    try {
      const result = await deps.provisioning.provision({
        slug,
        name,
        avatar: avatar as string | undefined,
        createdBy: callerId,
      });
      res.set('Cache-Control', 'private, no-store');
      return res.status(201).json({
        tenant: result.tenant,
        initialAdmin: {
          id: result.initialAdmin._id.toString(),
          email: result.initialAdmin.email,
          username: result.initialAdmin.username,
          name: result.initialAdmin.name,
          role: result.initialAdmin.role,
          tenantId: result.initialAdmin.tenantId,
        },
      });
    } catch (error) {
      if (error instanceof TenantProvisioningConflictError) {
        return res.status(409).json({ error: error.message });
      }
      if (error instanceof TenantProvisioningError) {
        return res.status(400).json({ error: error.message });
      }
      logger.error('[tenantAdmin] create tenant failed', error);
      return res.status(500).json({ error: 'Failed to provision tenant' });
    }
  }

  async function getInitialAdmin(
    req: ServerRequest<RequestBody, { tenantId: string }>,
    res: Response,
  ): Promise<Response> {
    res.set('Cache-Control', 'private, no-store');
    try {
      const tenant = await deps.repository.findByCanonicalId(req.params.tenantId);
      if (tenant && tenant.status !== 'PROVISIONING') {
        const envelope = await deps.findInitialAdminEnvelope(tenant._id);
        if (envelope) {
          const { email: account, name, password } = openInitialTenantAdmin(envelope, tenant.slug);
          return res.json({ account, name, password });
        }
      }
      return res.status(404).json({ code: 'INITIAL_ADMIN_CREDENTIALS_UNAVAILABLE' });
    } catch {
      return res.status(503).json({ code: 'INITIAL_ADMIN_CREDENTIALS_UNAVAILABLE' });
    }
  }

  async function listTenants(req: ServerRequest, res: Response): Promise<Response> {
    const limit = Number(req.query.limit) || 50;
    const offset = Number(req.query.offset) || 0;
    try {
      const rows = await deps.repository.listTenantsForPlatformAdmin({
        limit,
        offset,
        includeDeleted: true,
      });
      const tenants = rows.map(({ deletedAt, deletionDueAt, deletionFailed, ...tenant }) => ({
        ...tenant,
        ...(deletedAt && {
          deletionStatus: deletionFailed ? 'FAILED' : deletionDueAt ? 'RUNNING' : 'PENDING',
        }),
      }));
      const LorePier = await deps.listLorePierState?.(
        rows.filter(({ deletedAt }) => !deletedAt).map(({ _id }) => _id),
      );
      res.set('Cache-Control', 'no-store');
      return res.status(200).json({ tenants, limit, offset, ...LorePier });
    } catch (error) {
      logger.error('[tenantAdmin] list tenants failed', error);
      return res.status(500).json({ error: 'Failed to list tenants' });
    }
  }

  async function getTenant(
    req: ServerRequest<RequestBody, { tenantId: string }>,
    res: Response,
  ): Promise<Response> {
    const tenantId = req.params.tenantId;
    const tenant = await deps.repository.findByCanonicalId(tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    return res.status(200).json({ tenant });
  }

  async function deleteTenant(
    req: ServerRequest<RequestBody, { tenantId: string }>,
    res: Response,
  ): Promise<Response> {
    const tenantId = req.params.tenantId.trim();
    if (tenantId === SYSTEM_TENANT_ID || tenantId === req.user?.tenantId) {
      return res.status(403).json({ code: 'TENANT_DELETE_PROTECTED' });
    }
    try {
      if (await deps.deleteDisabledTenant(tenantId)) {
        logger.info('[tenantAdmin] Tenant deletion queued', {
          tenantId,
          actorId: getCallerId(req),
        });
        return res.status(202).json({ status: 'RUNNING' });
      }
      const tenant = await deps.repository.findByCanonicalId(tenantId);
      if (tenant?.slug === 'lorehelm')
        return res.status(403).json({ code: 'TENANT_DELETE_PROTECTED' });
      if (tenant) return res.status(409).json({ code: 'TENANT_DELETE_REQUIRES_DISABLED' });
      return res.status(404).json({ code: 'TENANT_NOT_FOUND' });
    } catch (error) {
      logger.error('[tenantAdmin] delete tenant failed', { tenantId, error });
      return res.status(500).json({ code: 'TENANT_DELETE_FAILED' });
    }
  }

  async function updateTenantStatus(
    req: ServerRequest<TenantStatusBody, { tenantId: string }>,
    res: Response,
  ): Promise<Response> {
    const status = (req.body as TenantStatusBody | undefined)?.status;
    if (status !== 'ACTIVE' && status !== 'DISABLED') {
      return res.status(400).json({ error: 'Status must be ACTIVE or DISABLED' });
    }

    const tenantId = req.params.tenantId;
    const existing = await deps.repository.findByCanonicalId(tenantId);
    if (!existing) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    if (status === 'ACTIVE' && existing.status === 'PROVISIONING') {
      return res
        .status(409)
        .json({ error: 'Provisioning tenants must be activated by provisioning' });
    }
    const tenant =
      status === 'ACTIVE'
        ? await deps.repository.activateTenant(tenantId)
        : await deps.repository.disableTenant(tenantId);
    return tenant
      ? res.status(200).json({ tenant })
      : res.status(404).json({ error: 'Tenant not found' });
  }

  async function updateTenantProfile(
    req: ServerRequest<TenantCreateBody, { tenantId: string }>,
    res: Response,
  ): Promise<Response> {
    const callerId = getCallerId(req);
    if (!callerId) return res.status(401).json({ error: 'Authentication required' });
    const body = req.body;
    if (
      !body ||
      typeof body !== 'object' ||
      Object.keys(body).some((key) => key !== 'name' && key !== 'avatar') ||
      typeof body.name !== 'string' ||
      !body.name.trim() ||
      body.name.trim().length > 120 ||
      (body.avatar !== null && typeof body.avatar !== 'string')
    ) {
      return res.status(400).json({ error: 'Invalid tenant profile' });
    }
    const avatar = typeof body.avatar === 'string' ? body.avatar.trim() : '';
    try {
      const tenantId = req.params.tenantId.trim();
      const existing = await deps.repository.findByCanonicalId(tenantId);
      if (!existing) return res.status(404).json({ error: 'Tenant not found' });
      if (
        avatar &&
        avatar !== existing.avatar &&
        (avatar.length > 2048 || !isTenantAvatarUrl(avatar))
      ) {
        return res.status(400).json({ error: 'Invalid tenant avatar URL' });
      }
      if (avatar.startsWith('/images/') && avatar !== existing.avatar) {
        const path = avatar.split('?')[0];
        const prefix = `/images/${callerId}/avatar-`;
        if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/')) {
          return res.status(400).json({ error: 'Invalid tenant avatar URL' });
        }
      }
      const tenant = await deps.updateTenantProfile(tenantId, {
        name: body.name.trim(),
        avatar: avatar || undefined,
      });
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      res.set('Cache-Control', 'private, no-store');
      return res.status(200).json({ tenant });
    } catch (error) {
      logger.error('[tenantAdmin] update tenant profile failed', error);
      return res.status(500).json({ error: 'Failed to update tenant profile' });
    }
  }

  return {
    createTenant,
    listTenants,
    getInitialAdmin,
    getTenant,
    updateTenantStatus,
    updateTenantProfile,
    deleteTenant,
  };
}
