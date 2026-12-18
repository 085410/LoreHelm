const multer = require('multer');
const express = require('express');
const { sleep } = require('@librechat/agents');
const {
  isEnabled,
  historyLimitResponse,
  assertHistoryCapacity,
  createConversationPdfHandler,
  conversationImageBytes,
  GenerationJobManager,
  resolveNormalChatKnowledgeBaseAccess,
  resolveImportMaxFileSize,
  restoreTenantContextFromReq,
} = require('@lorehelm/api');
const { isConversationDeleted, logger } = require('@lorehelm/data-schemas');
const mongoose = require('mongoose');
const {
  CacheKeys,
  EModelEndpoint,
  ConversationMode,
  getConversationMode,
} = require('@lorehelm/data-provider');
const {
  createImportLimiters,
  validateConvoAccess,
  createForkLimiters,
  configMiddleware,
} = require('~/server/middleware');
const { forkConversation, duplicateConversation } = require('~/server/utils/import/fork');
const { storage, importFileFilter } = require('~/server/routes/files/multer');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');
const { importConversations } = require('~/server/utils/import');
const getLogStores = require('~/cache/getLogStores');
const db = require('~/models');

function stopDeletedGenerations(user, ids) {
  for (const id of ids) {
    void GenerationJobManager.getJob(id)
      .then((job) => {
        if (
          job?.status === 'running' &&
          job.metadata?.userId === user.id &&
          (job.metadata?.tenantId == null || job.metadata.tenantId === user.tenantId)
        ) {
          return GenerationJobManager.abortJob(id);
        }
      })
      .catch((error) => logger.warn('[DeleteConversation] Stop generation failed', error));
  }
}

const assistantClients = {
  [EModelEndpoint.azureAssistants]: require('~/server/services/Endpoints/azureAssistants'),
  [EModelEndpoint.assistants]: require('~/server/services/Endpoints/assistants'),
};

const router = express.Router();
router.use(requireJwtAuth);

const isValidProjectFilter = (projectId) =>
  !projectId || projectId === 'unassigned' || /^[a-f\d]{24}$/i.test(projectId);

router.get('/', async (req, res) => {
  const limit = parseInt(req.query.limit, 10) || 25;
  const cursor = req.query.cursor;
  const isArchived = isEnabled(req.query.isArchived);
  const search = req.query.search ? decodeURIComponent(req.query.search) : undefined;
  const sortBy = req.query.sortBy || 'updatedAt';
  const sortDirection = req.query.sortDirection || 'desc';
  const projectId = Array.isArray(req.query.projectId)
    ? req.query.projectId[0]
    : req.query.projectId;

  if (!isValidProjectFilter(projectId)) {
    return res.status(400).json({ error: 'projectId must be a valid project id or unassigned' });
  }

  let tags;
  if (req.query.tags) {
    tags = Array.isArray(req.query.tags) ? req.query.tags : [req.query.tags];
  }

  try {
    const result = await db.getConvosByCursor(req.user.id, {
      cursor,
      limit,
      isArchived,
      tags,
      search,
      sortBy,
      sortDirection,
      projectId,
    });
    res.status(200).json(result);
  } catch (error) {
    if (historyLimitResponse(error, res)) return;
    logger.error('Error fetching conversations', error);
    res.status(500).json({ error: 'Error fetching conversations' });
  }
});

router.get('/history/usage', async (req, res) => {
  try {
    res.json(await db.getConversationHistoryUsage(req.user.id));
  } catch {
    res
      .status(500)
      .json({ code: 'HISTORY_USAGE_UNAVAILABLE', message: '暂时无法读取会话额度，请稍后重试。' });
  }
});

router.post(
  '/:conversationId/pdf',
  configMiddleware,
  createConversationPdfHandler({
    db,
    isGenerating: async (id, userId) => {
      const job = await GenerationJobManager.getJob(id);
      if (job && !['complete', 'error', 'aborted'].includes(job.status)) return true;
      return Boolean(await getLogStores(CacheKeys.ABORT_KEYS).get(`${userId}:${id}`));
    },
    readImage: async (req, file) => {
      const { getStrategyFunctions } = require('~/server/services/Files/strategies');
      const { getDownloadStream } = getStrategyFunctions(file.source);
      if (!getDownloadStream) throw new Error('EXPORT_IMAGE_UNAVAILABLE');
      if (file.source === 'execute_code') {
        const ref = file.metadata?.codeEnvRef;
        if (!ref || ref.kind !== 'user' || ref.id !== req.user.id)
          throw new Error('EXPORT_IMAGE_UNAVAILABLE');
        if (!ref.storage_session_id || !ref.file_id) throw new Error('EXPORT_IMAGE_UNAVAILABLE');
        const response = await getDownloadStream(
          `${encodeURIComponent(ref.storage_session_id)}/${encodeURIComponent(ref.file_id)}`,
          { kind: 'user', id: req.user.id },
          req,
        );
        return conversationImageBytes(response.data);
      }
      return conversationImageBytes(await getDownloadStream(req, file.storageKey || file.filepath));
    },
  }),
);

router.get('/:conversationId', async (req, res) => {
  const { conversationId } = req.params;
  const convo = await db.getConvo(req.user.id, conversationId);

  if (convo) {
    res.status(200).json(convo);
  } else {
    res.status(404).end();
  }
});

router.get('/gen_title/:conversationId', async (req, res) => {
  const { conversationId } = req.params;
  const wasDeleted = () => isConversationDeleted(mongoose, req.user.id, conversationId);
  if (await wasDeleted()) return res.sendStatus(404);
  const titleCache = getLogStores(CacheKeys.GEN_TITLE);
  const key = `${req.user.id}-${conversationId}`;
  let title = await titleCache.get(key);

  if (!title) {
    // Exponential backoff: 500ms, 1s, 2s, 4s, 8s (total ~15.5s max wait)
    const delays = [500, 1000, 2000, 4000, 8000];
    for (const delay of delays) {
      await sleep(delay);
      title = await titleCache.get(key);
      if (title) {
        break;
      }
    }
  }

  if (title && !(await wasDeleted())) {
    await titleCache.delete(key);
    res.status(200).json({ title });
  } else {
    res.status(404).json({
      message: "Title not found or method not implemented for the conversation's endpoint",
    });
  }
});

router.delete('/', async (req, res) => {
  const { conversationId, source, thread_id, endpoint } = req.body?.arg ?? {};

  // Prevent deletion of all conversations
  if (!conversationId && !source && !thread_id && !endpoint) {
    return res.status(400).json({
      error: 'no parameters provided',
    });
  }

  if (!conversationId && source === 'button') {
    return res.status(200).send('No conversationId provided');
  }
  if (typeof conversationId !== 'string' || !conversationId) {
    return res.status(400).json({ error: 'No conversationId provided' });
  }

  try {
    const assistant = Object.hasOwn(assistantClients, endpoint) ? assistantClients[endpoint] : null;
    let ownedThread = false;
    if (assistant && typeof thread_id === 'string' && thread_id) {
      const convo = await db.getConvo(req.user.id, conversationId);
      if (convo?.endpoint === endpoint && !convo.integrationId) {
        const messages = await db.getMessages(
          { user: req.user.id, conversationId, thread_id },
          'thread_id',
          { limit: 1, sort: false },
        );
        ownedThread = messages.length > 0;
      }
    }
    const { conversationIds, ...dbResponse } = await db.deleteConvos(req.user.id, {
      conversationId,
      integrationId: { $exists: false },
    });
    stopDeletedGenerations(req.user, conversationIds);
    res.status(201).json(dbResponse);
    if (ownedThread && conversationIds.length) {
      void assistant
        .initializeClient({ req, res })
        .then(({ openai }) => openai.beta.threads.delete(thread_id))
        .catch((error) => logger.warn('[DeleteConversation] OpenAI thread cleanup failed', error));
    }
  } catch (error) {
    if (historyLimitResponse(error, res)) return;
    logger.error('Error clearing conversations', error);
    res.status(500).send('Error clearing conversations');
  }
});

router.delete('/all', async (req, res) => {
  try {
    const { conversationIds, ...dbResponse } = await db.deleteConvos(req.user.id, {
      integrationId: { $exists: false },
    });
    stopDeletedGenerations(req.user, conversationIds);
    res.status(201).json(dbResponse);
  } catch (error) {
    if (historyLimitResponse(error, res)) return;
    logger.error('Error clearing conversations', error);
    res.status(500).send('Error clearing conversations');
  }
});

/**
 * Archives or unarchives a conversation.
 * @route POST /archive
 * @param {string} req.body.arg.conversationId - The conversation ID to archive/unarchive.
 * @param {boolean} req.body.arg.isArchived - Whether to archive (true) or unarchive (false).
 * @returns {object} 200 - The updated conversation object.
 */
router.post('/archive', validateConvoAccess, async (req, res) => {
  const { conversationId, isArchived } = req.body?.arg ?? {};

  if (!conversationId) {
    return res.status(400).json({ error: 'conversationId is required' });
  }

  if (typeof isArchived !== 'boolean') {
    return res.status(400).json({ error: 'isArchived must be a boolean' });
  }

  try {
    const dbResponse = await db.saveConvo(
      {
        userId: req?.user?.id,
        isTemporary: req?.body?.isTemporary,
        interfaceConfig: req?.config?.interfaceConfig,
      },
      { conversationId, isArchived },
      { context: `POST /api/convos/archive ${conversationId}`, noUpsert: true },
    );
    res.status(200).json(dbResponse);
  } catch (error) {
    if (historyLimitResponse(error, res)) return;
    logger.error('Error archiving conversation', error);
    res.status(500).send('Error archiving conversation');
  }
});

router.post('/pin', validateConvoAccess, async (req, res) => {
  const { conversationId, pinned } = req.body?.arg ?? {};

  if (!conversationId) {
    return res.status(400).json({ error: 'conversationId is required' });
  }

  if (pinned === undefined) {
    return res.status(400).json({ error: 'pinned is required' });
  }

  if (typeof pinned !== 'boolean') {
    return res.status(400).json({ error: 'pinned must be a boolean' });
  }

  try {
    const dbResponse = await db.saveConvo(
      { userId: req.user.id },
      { conversationId, pinned },
      { context: `POST /api/convos/pin ${conversationId}`, noUpsert: true },
    );
    res.status(200).json(dbResponse);
  } catch (error) {
    if (historyLimitResponse(error, res)) return;
    logger.error('Error pinning conversation', error);
    res.status(500).send('Error pinning conversation');
  }
});

/** Maximum allowed length for conversation titles */
const MAX_CONVO_TITLE_LENGTH = 1024;

/**
 * Updates mutable NORMAL_CHAT conversation context and/or a conversation title.
 * @route POST /update
 * @param {string} req.body.arg.conversationId - The conversation ID to update.
 * @param {string} [req.body.arg.title] - The new title for the conversation.
 * @param {string|null} [req.body.arg.knowledgeBaseId] - NORMAL_CHAT KB selection.
 * @returns {object} 201 - The updated conversation object.
 */
router.post('/update', validateConvoAccess, async (req, res) => {
  const arg = req.body?.arg ?? {};
  const { conversationId, title, knowledgeBaseId } = arg;

  if (!conversationId) {
    return res.status(400).json({ error: 'conversationId is required' });
  }

  const updatesKnowledgeBase = Object.prototype.hasOwnProperty.call(arg, 'knowledgeBaseId');
  if (title === undefined && !updatesKnowledgeBase) {
    return res.status(400).json({ error: 'title or knowledgeBaseId is required' });
  }

  if (title !== undefined && typeof title !== 'string') {
    return res.status(400).json({ error: 'title must be a string' });
  }
  if (updatesKnowledgeBase && knowledgeBaseId !== null && typeof knowledgeBaseId !== 'string') {
    return res.status(400).json({ error: 'knowledgeBaseId must be a string or null' });
  }

  try {
    const update = { conversationId };
    if (title !== undefined) {
      update.title = title.trim().slice(0, MAX_CONVO_TITLE_LENGTH);
    }
    if (updatesKnowledgeBase) {
      const conversation = await db.getConvo(req.user.id, conversationId);
      if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
      if (getConversationMode(conversation) === ConversationMode.ASSISTANT_CHAT) {
        return res
          .status(400)
          .json({ error: 'Assistant conversations manage knowledge in Builder' });
      }
      if (knowledgeBaseId) {
        const access = await resolveNormalChatKnowledgeBaseAccess(db, {
          tenantId: req.user.tenantId,
          userId: req.user.id,
          knowledgeBaseId,
        });
        if (!access) return res.status(404).json({ error: 'Knowledge Base not available' });
      }
      update.knowledgeBaseId = knowledgeBaseId || null;
    }
    const dbResponse = await db.saveConvo(
      {
        userId: req?.user?.id,
        isTemporary: req?.body?.isTemporary,
        interfaceConfig: req?.config?.interfaceConfig,
      },
      update,
      { context: `POST /api/convos/update ${conversationId}`, noUpsert: true },
    );
    res.status(201).json(dbResponse);
  } catch (error) {
    if (historyLimitResponse(error, res)) return;
    logger.error('Error updating conversation', error);
    res.status(500).send('Error updating conversation');
  }
});

const { importIpLimiter, importUserLimiter } = createImportLimiters();
/** Fork and duplicate share one rate-limit budget (same "clone" operation class) */
const { forkIpLimiter, forkUserLimiter } = createForkLimiters();
const importMaxFileSize = resolveImportMaxFileSize();
const upload = multer({
  storage,
  fileFilter: importFileFilter,
  limits: { fileSize: importMaxFileSize },
});
const uploadSingle = upload.single('file');

function handleUpload(req, res, next) {
  uploadSingle(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: 'File exceeds the maximum allowed size' });
    }
    if (err) {
      return next(err);
    }
    next();
  });
}

/**
 * Imports a conversation from a JSON file and saves it to the database.
 * @route POST /import
 * @param {Express.Multer.File} req.file - The JSON file to import.
 * @returns {object} 201 - success response - application/json
 */
router.post(
  '/import',
  importIpLimiter,
  importUserLimiter,
  configMiddleware,
  handleUpload,
  restoreTenantContextFromReq,
  async (req, res) => {
    try {
      /* TODO: optimize to return imported conversations and add manually */
      await importConversations({
        filepath: req.file.path,
        requestUserId: req.user.id,
        userRole: req.user.role,
        interfaceConfig: req.config?.interfaceConfig,
      });
      res.status(201).json({ message: 'Conversation(s) imported successfully' });
    } catch (error) {
      if (historyLimitResponse(error, res)) return;
      logger.error('Error processing file', error);
      res.status(500).send('Error processing file');
    }
  },
);

/**
 * POST /fork
 * This route handles forking a conversation based on the TForkConvoRequest and responds with TForkConvoResponse.
 * @route POST /fork
 * @param {express.Request<{}, TForkConvoResponse, TForkConvoRequest>} req - Express request object.
 * @param {express.Response<TForkConvoResponse>} res - Express response object.
 * @returns {Promise<void>} - The response after forking the conversation.
 */
router.post('/fork', forkIpLimiter, forkUserLimiter, async (req, res) => {
  try {
    /** @type {TForkConvoRequest} */
    const { conversationId, messageId, option, splitAtTarget, latestMessageId } = req.body;
    await assertHistoryCapacity(db, req.user.id);
    const result = await forkConversation({
      requestUserId: req.user.id,
      originalConvoId: conversationId,
      targetMessageId: messageId,
      latestMessageId,
      records: true,
      splitAtTarget,
      option,
    });

    res.json(result);
  } catch (error) {
    if (historyLimitResponse(error, res)) return;
    logger.error('Error forking conversation:', error);
    res.status(500).send('Error forking conversation');
  }
});

router.post('/duplicate', forkIpLimiter, forkUserLimiter, async (req, res) => {
  const { conversationId, title } = req.body;

  try {
    await assertHistoryCapacity(db, req.user.id);
    const result = await duplicateConversation({
      userId: req.user.id,
      conversationId,
      title,
    });
    res.status(201).json(result);
  } catch (error) {
    if (historyLimitResponse(error, res)) return;
    logger.error('Error duplicating conversation:', error);
    res.status(500).send('Error duplicating conversation');
  }
});

module.exports = router;
