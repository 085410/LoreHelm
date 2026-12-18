const express = require('express');
const mongoose = require('mongoose');
const { createRagEmbeddingHandler } = require('@lorehelm/api');
const { SystemCapabilities, runAsSystem } = require('@lorehelm/data-schemas');
const { getMCPServersRegistry } = require('~/config');
const { hasCapability, hasPlatformCapability } = require('~/server/middleware/roles/capabilities');
const db = require('~/models');

const createDefaultHandler = () =>
  createRagEmbeddingHandler({
    getProfileModel: () => mongoose.models.EmbeddingProfile,
    getKnowledgeBaseModel: () => mongoose.models.KnowledgeBase,
    getAccessGrantModel: () => mongoose.models.KnowledgeBaseAccessGrant,
    getPlatformKnowledgeEntitlementModel: () => mongoose.models.TenantPlatformKnowledgeEntitlement,
    hasKnowledgeBaseManagement: async ({ tenantId, userId }) => {
      const user = await db.findUser({ _id: userId, tenantId }, '_id role tenantId');
      return user
        ? hasCapability(
            { id: userId, role: user.role ?? '', tenantId },
            SystemCapabilities.MANAGE_KNOWLEDGE_BASES,
          )
        : false;
    },
    hasPlatformKnowledgeManagement: async ({ tenantId, userId }) => {
      const user = await runAsSystem(() => db.findUser({ _id: userId }, '_id role tenantId'));
      return user
        ? hasPlatformCapability(
            { id: userId, role: user.role ?? '', tenantId: user.tenantId ?? tenantId },
            SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG,
          )
        : false;
    },
    resolveOutboundPolicy: async ({ ownerUserId }) => {
      const { allowedDomains, allowedAddresses } = await getMCPServersRegistry().resolveAllowlists({
        userId: ownerUserId,
      });
      return { allowedDomains, allowedAddresses };
    },
  });

const createInternalRagRouter = (handler = createDefaultHandler()) => {
  const router = express.Router();
  router.post('/embeddings', handler);
  return router;
};

module.exports = createInternalRagRouter();
module.exports.createInternalRagRouter = createInternalRagRouter;
