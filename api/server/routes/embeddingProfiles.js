const express = require('express');
const mongoose = require('mongoose');
const {
  createEmbeddingProfileHandlers,
  createEmbeddingModelDiscoveryService,
  createEmbeddingProfileTestService,
} = require('@lorehelm/api');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const {
  requireCapability,
  requirePlatformCapability,
} = require('~/server/middleware/roles/capabilities');
const { getMCPServersRegistry } = require('~/config');
const db = require('~/models');

const router = express.Router();
const isEmbeddingProfileReferenced = async (_tenantId, profileId) => {
  if (!mongoose.isObjectIdOrHexString(profileId)) {
    return false;
  }
  return Boolean(
    await mongoose.models.KnowledgeBase.exists({
      embeddingProfileId: new mongoose.Types.ObjectId(profileId),
    }),
  );
};
const resolveOutboundPolicy = async ({ ownerUserId, role }) => {
  const { allowedDomains, allowedAddresses } = await getMCPServersRegistry().resolveAllowlists({
    userId: ownerUserId.toString(),
    role,
  });
  return { allowedDomains, allowedAddresses };
};
const testService = createEmbeddingProfileTestService({
  getEmbeddingProfileForTest: db.getEmbeddingProfileForTest,
  completeEmbeddingProfileTest: db.completeEmbeddingProfileTest,
  resolveOutboundPolicy,
});
const discoveryService = createEmbeddingModelDiscoveryService({
  getEmbeddingProfileForTest: db.getEmbeddingProfileForTest,
  resolveOutboundPolicy,
});
const handlers = createEmbeddingProfileHandlers({
  createEmbeddingProfile: db.createEmbeddingProfile,
  listEmbeddingProfiles: db.listEmbeddingProfiles,
  getEmbeddingProfile: db.getEmbeddingProfile,
  updateEmbeddingProfile: db.updateEmbeddingProfile,
  deleteEmbeddingProfile: db.deleteEmbeddingProfile,
  testEmbeddingProfileConnection: testService.testConnection,
  discoverEmbeddingModels: discoveryService.discoverModels,
  isEmbeddingProfileReferenced,
});

const sharedHandlers = createEmbeddingProfileHandlers(
  {
    createEmbeddingProfile: db.createEmbeddingProfile,
    listEmbeddingProfiles: db.listEmbeddingProfiles,
    getEmbeddingProfile: db.getEmbeddingProfile,
    updateEmbeddingProfile: db.updateEmbeddingProfile,
    deleteEmbeddingProfile: db.deleteEmbeddingProfile,
    testEmbeddingProfileConnection: testService.testConnection,
    discoverEmbeddingModels: discoveryService.discoverModels,
    isEmbeddingProfileReferenced,
  },
  { scope: 'TENANT_SHARED' },
);
const platformHandlers = createEmbeddingProfileHandlers(
  {
    createEmbeddingProfile: db.createEmbeddingProfile,
    listEmbeddingProfiles: db.listEmbeddingProfiles,
    getEmbeddingProfile: db.getEmbeddingProfile,
    updateEmbeddingProfile: db.updateEmbeddingProfile,
    deleteEmbeddingProfile: db.deleteEmbeddingProfile,
    testEmbeddingProfileConnection: testService.testConnection,
    discoverEmbeddingModels: discoveryService.discoverModels,
    isEmbeddingProfileReferenced,
  },
  { scope: 'PLATFORM_MANAGED' },
);

router.use(requireJwtAuth);
router.use('/shared', requireCapability(SystemCapabilities.MANAGE_KNOWLEDGE_BASES));
router.use('/platform', requirePlatformCapability(SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG));
router.get('/platform', platformHandlers.listProfiles);
router.post('/platform', platformHandlers.createProfile);
router.post('/platform/discover-models', platformHandlers.discoverModels);
router.post('/platform/:id/test', platformHandlers.testProfile);
router.get('/platform/:id', platformHandlers.getProfile);
router.patch('/platform/:id', platformHandlers.updateProfile);
router.delete('/platform/:id', platformHandlers.deleteProfile);
router.get('/shared', sharedHandlers.listProfiles);
router.post('/shared', sharedHandlers.createProfile);
router.post('/shared/discover-models', sharedHandlers.discoverModels);
router.post('/shared/:id/test', sharedHandlers.testProfile);
router.get('/shared/:id', sharedHandlers.getProfile);
router.patch('/shared/:id', sharedHandlers.updateProfile);
router.delete('/shared/:id', sharedHandlers.deleteProfile);
router.get('/', handlers.listProfiles);
router.post('/', handlers.createProfile);
router.post('/discover-models', handlers.discoverModels);
router.post('/:id/test', handlers.testProfile);
router.get('/:id', handlers.getProfile);
router.patch('/:id', handlers.updateProfile);
router.delete('/:id', handlers.deleteProfile);

module.exports = router;
