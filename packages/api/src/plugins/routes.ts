import { Router } from 'express';
import { z } from 'zod';
import type { Request } from 'express';
import type { PersonalPluginService } from './service';
import { pluginOwner } from './service';
import { pluginError } from './errors';

/** Historical installation records stay readable; public market and all mutations are retired. */
export function createPluginRouter(
  service: PersonalPluginService,
  _executionAllowed: (req: Request) => Promise<boolean> = async () => false,
): Router {
  const router = Router();
  router.get('/installed', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const owner = pluginOwner(req);
      const page = z.coerce.number().int().min(1).max(10000).default(1).parse(req.query.page);
      res.json({
        ...(await service.list(owner, false, page)),
        retired: true,
        repairRequired: true,
      });
    } catch (error) {
      const safe = pluginError(error);
      res.status(safe.status).json({ error: safe.code });
    }
  });
  router.use((_req, res) => {
    res.status(410).json({
      error: 'PLUGIN_MARKET_RETIRED',
      message: '公共插件市场已下线，请在智能体工作流中选择内置工具。历史安装记录保留。',
    });
  });
  return router;
}
