import { Router } from 'express';
import { getTenantId } from '@lorehelm/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { CloudOwner } from './connection';
import type { CloudService } from './service';
import { CloudError, cloudError } from './errors';

export function cloudOwner(req: Request): CloudOwner {
  const user = req.user as { id?: string; tenantId?: string } | undefined;
  if (!user?.id || !user.tenantId || getTenantId() !== user.tenantId)
    throw new CloudError('CLOUD_IDENTITY_REQUIRED', 401);
  return { tenantId: user.tenantId, userId: user.id };
}

/** Read-only migration records. Native MCP Center owns new connections and authorization. */
export function createCloudRouter(service: CloudService, authenticate: RequestHandler): Router {
  const router = Router();
  router.use(authenticate);
  router.get('/connections', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const records = await service.list(cloudOwner(req));
      res.json(
        records.map((record) => ({
          ...record,
          repairRequired: true,
          reason: 'CLOUD_CONNECTION_MIGRATION_REQUIRED',
        })),
      );
    } catch (error) {
      const safe = cloudError(error);
      res.status(safe.statusCode).json({ error: safe.code });
    }
  });
  router.use((_req, res) => {
    res.status(410).json({
      error: 'CLOUD_MARKET_RETIRED',
      message: '公网 MCP 市场已下线。请使用 MCP 中心接入远程服务；历史连接保留并需确认迁移。',
    });
  });
  return router;
}
