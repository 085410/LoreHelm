const express = require('express');
const mongoose = require('mongoose');
const { SystemCapabilities, runAsSystem } = require('@lorehelm/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { requirePlatformCapability } = require('~/server/middleware/roles/capabilities');
const db = require('~/models');
const {
  derivePlatformMaterializationStatus,
  refreshPlatformKnowledgeCatalog,
} = require('~/server/services/PlatformKnowledgeProvisioning');

const router = express.Router();

router.use(requireJwtAuth, requirePlatformCapability(SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG));

function actor(req) {
  return (req.user?.id ?? req.user?._id?.toString())?.trim();
}

function validInput(body) {
  return (
    typeof body?.key === 'string' &&
    /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/.test(body.key) &&
    typeof body?.name === 'string' &&
    body.name.trim().length > 0 &&
    mongoose.isObjectIdOrHexString(body?.platformKnowledgeBaseId)
  );
}

router.get('/', async (req, res) => {
  const catalogs = (await db.listKnowledgeCatalogs()).filter(({ status }) => status === 'ACTIVE');
  const catalogIds = catalogs.map(({ _id }) => _id);
  const [readyKnowledgeBases, entitlements] = await Promise.all([
    mongoose.models.KnowledgeBase.find({
      _id: { $in: catalogs.map(({ platformKnowledgeBaseId }) => platformKnowledgeBaseId) },
      tenantId: req.user.tenantId,
      scope: 'PLATFORM_MANAGED',
      status: 'READY',
    })
      .select('_id')
      .lean(),
    runAsSystem(async () =>
      mongoose.models.TenantPlatformKnowledgeEntitlement.find({
        catalogId: { $in: catalogIds },
        status: 'ACTIVE',
      }).lean(),
    ),
  ]);
  const tenantIds = [...new Set(entitlements.map(({ tenantId }) => tenantId.toString()))];
  const tenants = tenantIds.length
    ? await runAsSystem(async () =>
        mongoose.models.Tenant.find({ _id: { $in: tenantIds } })
          .select('_id name')
          .lean(),
      )
    : [];
  const tenantNames = new Map(tenants.map(({ _id, name }) => [_id.toString(), name]));
  const readyIds = new Set(readyKnowledgeBases.map(({ _id }) => _id.toString()));
  return res.status(200).json(
    catalogs
      .filter(({ platformKnowledgeBaseId }) => readyIds.has(platformKnowledgeBaseId.toString()))
      .map((catalog) => ({
        id: catalog._id.toString(),
        key: catalog.key,
        name: catalog.name,
        description: catalog.description ?? '',
        platformKnowledgeBaseId: catalog.platformKnowledgeBaseId.toString(),
        status: catalog.status,
        version: catalog.version,
        materializations: entitlements
          .filter(({ catalogId }) => catalogId.toString() === catalog._id.toString())
          .map((entitlement) => ({
            tenantId: entitlement.tenantId.toString(),
            tenantName:
              tenantNames.get(entitlement.tenantId.toString()) ?? entitlement.tenantId.toString(),
            currentVersion: entitlement.catalogVersion,
            targetVersion: Math.max(entitlement.materializationTargetVersion ?? 0, catalog.version),
            status: derivePlatformMaterializationStatus(entitlement, catalog.version),
            errorCode: entitlement.materializationErrorCode ?? null,
            failedStage: entitlement.materializationFailedStage ?? null,
            updatedAt: entitlement.updatedAt,
          })),
        createdAt: catalog.createdAt,
        updatedAt: catalog.updatedAt,
      })),
  );
});

router.post('/:id/tenants/:tenantId/sync', async (req, res) => {
  if (
    !mongoose.isObjectIdOrHexString(req.params.id) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(req.params.tenantId)
  ) {
    return res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_MATERIALIZATION_NOT_FOUND' });
  }
  const catalog = await db.findKnowledgeCatalogById(req.params.id);
  if (!catalog || catalog.status !== 'ACTIVE') {
    return res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_NOT_FOUND' });
  }
  const entitlement = await runAsSystem(async () =>
    mongoose.models.TenantPlatformKnowledgeEntitlement.findOne({
      tenantId: req.params.tenantId,
      catalogId: catalog._id,
      status: 'ACTIVE',
    }).lean(),
  );
  if (!entitlement) {
    return res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_MATERIALIZATION_NOT_FOUND' });
  }
  if (derivePlatformMaterializationStatus(entitlement, catalog.version) === 'SYNCED') {
    return res.status(200).json({
      status: 'ALREADY_SYNCED',
      catalogId: catalog._id.toString(),
      tenantId: entitlement.tenantId.toString(),
    });
  }
  const accepted = await db.requestTenantPlatformKnowledgeMaterialization({
    tenantId: entitlement.tenantId.toString(),
    catalogId: catalog._id,
    catalogVersion: catalog.version,
  });
  if (!accepted) {
    return res.status(409).json({ code: 'PLATFORM_KNOWLEDGE_MATERIALIZATION_STALE' });
  }
  void refreshPlatformKnowledgeCatalog({
    catalogId: catalog._id,
    targetTenantId: entitlement.tenantId.toString(),
    force: true,
  }).catch(() => undefined);
  return res.status(202).json({
    status: 'SYNCING',
    catalogId: catalog._id.toString(),
    tenantId: entitlement.tenantId.toString(),
  });
});

router.post('/:id/retry', async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) {
    return res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_NOT_FOUND' });
  }
  const catalog = await db.findKnowledgeCatalogById(req.params.id);
  if (!catalog || catalog.status !== 'ACTIVE') {
    return res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_NOT_FOUND' });
  }
  void refreshPlatformKnowledgeCatalog({ catalogId: catalog._id, force: true }).catch(
    () => undefined,
  );
  return res.status(202).json({ status: 'SYNCING', catalogId: catalog._id.toString() });
});

router.post('/', async (req, res) => {
  const userId = actor(req);
  if (!userId || !validInput(req.body)) {
    return res.status(400).json({ code: 'PLATFORM_KNOWLEDGE_INVALID_REQUEST' });
  }
  const knowledgeBase = await db.getKnowledgeBase(
    { tenantId: req.user.tenantId, ownerUserId: userId, scope: 'PLATFORM_MANAGED' },
    req.body.platformKnowledgeBaseId,
  );
  if (!knowledgeBase || knowledgeBase.status !== 'READY') {
    return res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_BASE_NOT_AUTHORIZED' });
  }
  const catalog = await db.createKnowledgeCatalog({
    key: req.body.key,
    name: req.body.name,
    description: typeof req.body.description === 'string' ? req.body.description : '',
    platformKnowledgeBaseId: knowledgeBase.id,
    actorId: userId,
  });
  return res.status(201).json({ id: catalog._id.toString(), ...catalog.toObject() });
});

router.patch('/:id', async (req, res) => {
  const userId = actor(req);
  if (!userId || !mongoose.isObjectIdOrHexString(req.params.id)) {
    return res.status(400).json({ code: 'PLATFORM_KNOWLEDGE_INVALID_REQUEST' });
  }
  const update = {};
  if (typeof req.body?.name === 'string') update.name = req.body.name.trim();
  if (typeof req.body?.description === 'string') update.description = req.body.description.trim();
  if (req.body?.status === 'ACTIVE' || req.body?.status === 'DISABLED') {
    update.status = req.body.status;
  }
  const catalog = await db.updateKnowledgeCatalog(req.params.id, {
    ...update,
    actorId: userId,
    incrementVersion: req.body?.incrementVersion === true,
  });
  return catalog
    ? res.status(200).json({ id: catalog._id.toString(), ...catalog })
    : res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_NOT_FOUND' });
});

router.delete('/:id', async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) {
    return res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_NOT_FOUND' });
  }
  const usage = await db.getKnowledgeCatalogUsage(req.params.id);
  if (usage.assistantNames.length > 0 || usage.tenantCount > 0) {
    return res.status(409).json({ code: 'PLATFORM_KNOWLEDGE_IN_USE', usage });
  }
  const deleted = await db.deleteKnowledgeCatalog(req.params.id);
  return deleted
    ? res.status(204).send()
    : res.status(404).json({ code: 'PLATFORM_KNOWLEDGE_NOT_FOUND' });
});

module.exports = router;
