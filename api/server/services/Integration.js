const mongoose = require('mongoose');
const {
  createIntegrationService,
  createIntegrationAgentPolicy,
  createIntegrationRouter,
  createNativeIntegrationExecutor,
  createIntegrationAttachments,
  cancelIntegrationGeneration,
  IntegrationError,
  TenantAuthBootstrapError,
  getResultTablePage,
  accountAccessCode,
} = require('@lorehelm/api');
const { FileSources } = require('@lorehelm/data-provider');
const { requireJwtAuth, configMiddleware } = require('~/server/middleware');
const { tenantAuthBootstrap } = require('~/server/services/TenantBootstrap');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const AgentController = require('~/server/controllers/agents/request');
const { initializeClient } = require('~/server/services/Endpoints/agents');
const db = require('~/models');
const { prepareOfficialAgentForUser } = require('./AgentProductDistribution');
const agentPolicy = createIntegrationAgentPolicy(mongoose, db, prepareOfficialAgentForUser);

const attachments = createIntegrationAttachments({
  find: async (user, tenantId, ids) =>
    (await db.getFiles({ user, tenantId, file_id: { $in: ids } })) || [],
  open: async (req, file) => {
    const strategy = getStrategyFunctions(file.source || FileSources.local);
    if (!strategy.getDownloadStream)
      throw new IntegrationError(
        'INTEGRATION_FILE_UNSUPPORTED',
        501,
        '该附件存储暂不支持集成下载。',
      );
    if (file.source !== FileSources.execute_code)
      return strategy.getDownloadStream(req, file.storageKey || file.filepath);
    const ref = file.metadata.codeEnvRef;
    const response = await strategy.getDownloadStream(
      `${encodeURIComponent(ref.storage_session_id)}/${encodeURIComponent(ref.file_id)}`,
      { kind: 'user', id: req.user.id },
      req,
    );
    return response.data;
  },
});
const executor = createNativeIntegrationExecutor({
  start: (req, res) => AgentController(req, res, () => {}, initializeClient, null),
  message: async (user, conversationId, messageId) =>
    (await db.getMessages({ user, conversationId, messageId }))[0] || null,
});
const service = createIntegrationService({
  mongoose,
  history: db,
  execute: executor,
  cancel: cancelIntegrationGeneration,
  files: attachments.files,
  table: (user, conversationId, messageId, id, offset) =>
    getResultTablePage({
      user,
      tenantId: require('@lorehelm/data-schemas').getTenantId(),
      conversationId,
      messageId,
      id,
      offset,
    }),
  resolveUser: async (channel) => {
    try {
      await tenantAuthBootstrap.resolveAuthenticatedTenant(channel.tenantId);
    } catch (error) {
      if (!(error instanceof TenantAuthBootstrapError)) throw error;
      throw new IntegrationError('INTEGRATION_EXECUTOR_UNAVAILABLE', 403, '执行租户不可用。');
    }
    const user = await db.getUserById(
      channel.ownerUserId,
      '-password -totpSecret -backupCodes -refreshToken -openidTokens -federatedTokens',
    );
    if (!user || user.tenantId !== channel.tenantId || accountAccessCode(user))
      throw new IntegrationError(
        'INTEGRATION_EXECUTOR_UNAVAILABLE',
        403,
        '执行账号不存在或已停用。',
      );
    user.id = String(user._id);
    return user;
  },
  authorize: agentPolicy.authorize,
  listEligibleAgents: agentPolicy.list,
});
module.exports = {
  router: createIntegrationRouter(service, {
    authenticate: requireJwtAuth,
    config: configMiddleware,
    download: attachments.download,
  }),
};
