const fs = require('fs').promises;
const express = require('express');
const mongoose = require('mongoose');
const { FileContext } = require('@lorehelm/data-provider');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const {
  createKnowledgeBaseHandlers,
  createKnowledgeBaseRagClient,
  createKnowledgeBaseService,
  restoreTenantContextFromReq,
} = require('@lorehelm/api');
const {
  checkBan,
  configMiddleware,
  createFileLimiters,
  requireJwtAuth,
  uaParser,
} = require('~/server/middleware');
const { persistFileUpload, processDeleteRequest } = require('~/server/services/Files/process');
const { requireFileTenantContext } = require('~/server/services/Files/tenantScope');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const { createMulterInstance } = require('./files/multer');
const { nanoid } = require('nanoid');
const {
  hasCapability,
  hasPlatformCapability,
  requireCapability,
  requirePlatformCapability,
} = require('~/server/middleware/roles/capabilities');
const db = require('~/models');
const {
  refreshPlatformKnowledgeCatalog,
} = require('~/server/services/PlatformKnowledgeProvisioning');

const initialize = async () => {
  const router = express.Router();
  const rag = createKnowledgeBaseRagClient();
  const publishPlatformKnowledgeChange = async (knowledgeBaseId, actorId) => {
    const catalog = await mongoose.models.KnowledgeCatalog.findOneAndUpdate(
      { platformKnowledgeBaseId: knowledgeBaseId },
      { $inc: { version: 1 }, $set: { updatedBy: actorId } },
      { new: true },
    ).lean();
    if (!catalog) return;
    void refreshPlatformKnowledgeCatalog({ catalogId: catalog._id }).catch(() => undefined);
  };
  const service = createKnowledgeBaseService({
    ...db,
    rag,
    processing: require('~/server/services/KnowledgeProcessing'),
    persistUploadedFile: (req) =>
      persistFileUpload({
        req,
        metadata: { file_id: req.file_id },
        context: FileContext.knowledge_base,
      }),
    deleteStoredFile: async (req, file) => {
      const fileRecord = typeof file.toObject === 'function' ? file.toObject() : file;
      const result = await processDeleteRequest({
        req,
        files: [{ ...fileRecord, embedded: false }],
      });
      if (result.failedFileIds.includes(file.file_id)) {
        throw new Error('Knowledge base file deletion failed');
      }
    },
    openStoredFile: async (req, file) => {
      const { getDownloadStream } = getStrategyFunctions(file.source);
      if (!getDownloadStream) {
        throw new Error('Knowledge base file is not readable');
      }
      return getDownloadStream(req, file.storageKey || file.filepath);
    },
    findTenantUser: async (tenantId, userId) => {
      const user = await db.findUser({ _id: userId, tenantId }, '_id name email username tenantId');
      return user
        ? {
            id: user._id.toString(),
            name: user.name,
            email: user.email,
            username: user.username,
          }
        : null;
    },
    onDocumentIndexCommitted: async ({ principal, knowledgeBase }) => {
      if (knowledgeBase.scope !== 'PLATFORM_MANAGED') return;
      await publishPlatformKnowledgeChange(knowledgeBase.id, principal.ownerUserId);
    },
  });
  const handlers = createKnowledgeBaseHandlers(service, {});
  const sharedHandlers = createKnowledgeBaseHandlers(service, {
    scope: 'TENANT_SHARED',
  });
  const platformHandlers = createKnowledgeBaseHandlers(service, {
    scope: 'PLATFORM_MANAGED',
    onCreated: async (knowledgeBase, req) => {
      await db.createKnowledgeCatalog({
        key: `rate-knowledge-${nanoid(12).toLowerCase()}`,
        name: knowledgeBase.name,
        description: knowledgeBase.description,
        platformKnowledgeBaseId: knowledgeBase.id,
        actorId: req.user.id ?? req.user._id.toString(),
      });
    },
    onChanged: async (knowledgeBaseId, req, reason) => {
      const actorId = req.user.id ?? req.user._id.toString();
      if (reason === 'DOCUMENT_REMOVED') {
        await publishPlatformKnowledgeChange(knowledgeBaseId, actorId);
        return;
      }
      const knowledgeBase = await db.getKnowledgeBase(
        {
          tenantId: req.user.tenantId,
          ownerUserId: actorId,
          scope: 'PLATFORM_MANAGED',
        },
        knowledgeBaseId,
      );
      await mongoose.models.KnowledgeCatalog.findOneAndUpdate(
        { platformKnowledgeBaseId: knowledgeBaseId },
        {
          $set: {
            updatedBy: actorId,
            ...(knowledgeBase && {
              name: knowledgeBase.name,
              description: knowledgeBase.description,
            }),
          },
        },
        { new: true },
      ).lean();
    },
  });

  router.use(requireJwtAuth);
  router.use(configMiddleware);
  router.use(checkBan);
  router.use(uaParser);
  router.use(requireFileTenantContext);

  const upload = await createMulterInstance();
  const { fileUploadIpLimiter, fileUploadUserLimiter } = createFileLimiters();
  const uploadDocument = async (req, res) => {
    try {
      await handlers.uploadDocument(req, res);
    } finally {
      if (req.file?.path) {
        await fs.unlink(req.file.path).catch(() => undefined);
      }
    }
  };

  const resolveSharedManagement = async (req, _res, next) => {
    req.canManageKnowledgeBases = await hasCapability(
      req.user,
      SystemCapabilities.MANAGE_KNOWLEDGE_BASES,
    );
    next();
  };
  const requireKnowledgeManagement = requireCapability(SystemCapabilities.MANAGE_KNOWLEDGE_BASES);
  const uploadSharedDocument = async (req, res) => {
    try {
      await sharedHandlers.uploadDocument(req, res);
    } finally {
      if (req.file?.path) await fs.unlink(req.file.path).catch(() => undefined);
    }
  };
  const resolvePlatformManagement = async (req, _res, next) => {
    req.canManageKnowledgeCatalog = await hasPlatformCapability(
      req.user,
      SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG,
    );
    next();
  };
  const requirePlatformKnowledgeManagement = requirePlatformCapability(
    SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG,
  );
  const uploadPlatformDocument = async (req, res) => {
    try {
      await platformHandlers.uploadDocument(req, res);
    } finally {
      if (req.file?.path) await fs.unlink(req.file.path).catch(() => undefined);
    }
  };

  router.use('/shared', resolveSharedManagement);
  router.get('/management', async (req, res) => {
    res.status(200).json({
      canManage: await hasCapability(req.user, SystemCapabilities.MANAGE_KNOWLEDGE_BASES),
      canManageCatalog: await hasPlatformCapability(
        req.user,
        SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG,
      ),
    });
  });
  router.use('/platform', resolvePlatformManagement, requirePlatformKnowledgeManagement);
  router.get('/platform', platformHandlers.list);
  router.post('/platform', platformHandlers.create);
  router.get('/platform/:id/documents', platformHandlers.listDocuments);
  router.get('/platform/:id/documents/:documentId/preview', platformHandlers.previewDocument);
  router.post(
    '/platform/:id/documents',
    fileUploadIpLimiter,
    fileUploadUserLimiter,
    upload.single('file'),
    restoreTenantContextFromReq,
    uploadPlatformDocument,
  );
  router.delete('/platform/:id/documents/:documentId', platformHandlers.removeDocument);
  router.post('/platform/:id/documents/:documentId/reindex', platformHandlers.reindexDocument);
  router.post(
    '/platform/:id/documents/:documentId/indexing/:runId/cancel',
    platformHandlers.cancelDocumentIndex,
  );
  router.post('/platform/:id/search', platformHandlers.search);
  router.post('/platform/:id/reindex', platformHandlers.reindex);
  router.post(
    '/platform/:id/embedding-profile',
    requirePlatformKnowledgeManagement,
    platformHandlers.changeEmbeddingProfile,
  );
  router.get('/platform/:id', platformHandlers.get);
  router.patch('/platform/:id', platformHandlers.update);
  router.delete('/platform/:id', platformHandlers.remove);
  router.get('/shared', sharedHandlers.list);
  router.post('/shared', requireKnowledgeManagement, sharedHandlers.create);
  router.get('/shared/:id/documents', sharedHandlers.listDocuments);
  router.get(
    '/shared/:id/documents/:documentId/preview',
    requireKnowledgeManagement,
    sharedHandlers.previewDocument,
  );
  router.post(
    '/shared/:id/documents',
    requireKnowledgeManagement,
    fileUploadIpLimiter,
    fileUploadUserLimiter,
    upload.single('file'),
    restoreTenantContextFromReq,
    uploadSharedDocument,
  );
  router.delete(
    '/shared/:id/documents/:documentId',
    requireKnowledgeManagement,
    sharedHandlers.removeDocument,
  );
  router.post(
    '/shared/:id/documents/:documentId/reindex',
    requireKnowledgeManagement,
    sharedHandlers.reindexDocument,
  );
  router.post(
    '/shared/:id/documents/:documentId/indexing/:runId/cancel',
    requireKnowledgeManagement,
    sharedHandlers.cancelDocumentIndex,
  );
  router.post('/shared/:id/search', sharedHandlers.search);
  router.post('/shared/:id/reindex', requireKnowledgeManagement, sharedHandlers.reindex);
  router.post(
    '/shared/:id/embedding-profile',
    requireKnowledgeManagement,
    sharedHandlers.changeEmbeddingProfile,
  );
  router.get('/shared/:id/access', requireKnowledgeManagement, sharedHandlers.listAccessGrants);
  router.post('/shared/:id/access', requireKnowledgeManagement, sharedHandlers.grantAccess);
  router.delete(
    '/shared/:id/access/:userId',
    requireKnowledgeManagement,
    sharedHandlers.revokeAccess,
  );
  router.get('/shared/:id', sharedHandlers.get);
  router.patch('/shared/:id', requireKnowledgeManagement, sharedHandlers.update);
  router.delete('/shared/:id', requireKnowledgeManagement, sharedHandlers.remove);

  router.get('/', handlers.list);
  router.post('/', handlers.create);
  router.get('/:id/documents', handlers.listDocuments);
  router.get('/:id/documents/:documentId/preview', handlers.previewDocument);
  router.post(
    '/:id/documents',
    fileUploadIpLimiter,
    fileUploadUserLimiter,
    upload.single('file'),
    restoreTenantContextFromReq,
    uploadDocument,
  );
  router.delete('/:id/documents/:documentId', handlers.removeDocument);
  router.post('/:id/documents/:documentId/reindex', handlers.reindexDocument);
  router.post('/:id/documents/:documentId/indexing/:runId/cancel', handlers.cancelDocumentIndex);
  router.post('/:id/search', handlers.search);
  router.post('/:id/reindex', handlers.reindex);
  router.post('/:id/embedding-profile', handlers.changeEmbeddingProfile);
  router.get('/:id', handlers.get);
  router.patch('/:id', handlers.update);
  router.delete('/:id', handlers.remove);

  return router;
};

module.exports = { initialize };
