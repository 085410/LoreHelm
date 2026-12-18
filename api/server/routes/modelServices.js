const express = require('express');
const { createModelService, createModelServiceHandlers, fetchModels } = require('@lorehelm/api');
const { requireJwtAuth } = require('~/server/middleware');
const { getAppConfig } = require('~/server/services/Config');
const db = require('~/models');

const router = express.Router();

function getOwnerScope(req) {
  const userId = req.user?.id ?? req.user?._id?.toString();
  const tenantId = req.user?.tenantId?.toString();
  if (!userId || !tenantId) {
    return null;
  }
  return { userId, tenantId };
}

async function getService(req) {
  const scope = getOwnerScope(req);
  if (!scope) {
    return null;
  }
  const appConfig = await getAppConfig({ baseOnly: true });
  return createModelService({
    repository: db,
    scope,
    fetchModels,
    allowedAddresses: appConfig?.endpoints?.allowedAddresses,
  });
}

const withService = (handler) => async (req, res, next) => {
  try {
    const service = await getService(req);
    if (!service) {
      return res.status(400).json({ message: '当前账户缺少有效租户信息' });
    }
    const handlers = createModelServiceHandlers(service);
    return await handlers[handler](req, res);
  } catch (error) {
    next(error);
  }
};

router.use(requireJwtAuth);
router.get('/', withService('list'));
router.get('/:providerId/api-key', withService('revealApiKey'));
router.put('/:providerId', withService('update'));
router.delete('/:providerId', withService('remove'));
router.post('/:providerId/test', withService('test'));
router.post('/:providerId/models', withService('discover'));
router.post('/:providerId/manual-models', withService('addManualModel'));

module.exports = router;
