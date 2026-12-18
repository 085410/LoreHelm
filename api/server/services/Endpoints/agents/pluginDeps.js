const {
  checkAccess,
  pluginOwner,
  loadSkillInputFiles,
  skillConversationInputs,
  skillConversationData,
  skillPresentation,
  personalSkillExecutionEnabled,
} = require('@lorehelm/api');
const { PermissionTypes, Permissions, FileSources } = require('@lorehelm/data-provider');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const { getRetentionExpiry } = require('~/server/services/Files/retention');
const db = require('~/models');

async function canExecutePersonalSkill(req) {
  return (
    personalSkillExecutionEnabled() &&
    (await checkAccess({
      req,
      user: req.user,
      permissionType: PermissionTypes.RUN_CODE,
      permissions: [Permissions.USE],
      getRoleByName: db.getRoleByName,
    }))
  );
}
function pluginExecutionDependencies(req) {
  const owner = pluginOwner(req);
  const local = getStrategyFunctions(FileSources.local);
  return {
    attachmentScope: req,
    allowed: () => canExecutePersonalSkill(req),
    inputs: async () => [
      ...(await loadSkillInputFiles({
        owner,
        ...skillConversationInputs({
          scope: req,
          owner,
          conversationId: req.body.conversationId,
          parentMessageId: req.body.parentMessageId,
          currentFileIds: Array.isArray(req.body.files)
            ? req.body.files.map((file) => file.file_id).filter((id) => typeof id === 'string')
            : [],
        }),
        find: (ids) =>
          db.getFilesForTenant(owner.tenantId, { file_id: { $in: ids }, user: owner.userId }),
        read: (file) => local.getDownloadStream(req, file.filepath),
      })),
      ...skillConversationData({
        scope: req,
        owner,
        conversationId: req.body.conversationId,
        parentMessageId: req.body.parentMessageId,
      }),
      ...skillPresentation({
        scope: req,
        owner,
        conversationId: req.body.conversationId,
        parentMessageId: req.body.parentMessageId,
      }),
    ],
    storage: {
      find: async (id) =>
        (await db.getFilesForTenant(owner.tenantId, { file_id: id, user: owner.userId }))[0],
      save: (buffer, fileName) =>
        local.saveBuffer({
          buffer,
          fileName,
          userId: owner.userId,
          tenantId: owner.tenantId,
          basePath: 'uploads',
        }),
      create: async (file) =>
        db.createTenantFile({ ...file, ...(await getRetentionExpiry(req)) }, true, {
          insertOnly: true,
        }),
      removeStored: (file) => local.deleteFile(req, file),
      removeRecord: (file) =>
        db.deleteFileByFilter({
          file_id: file.file_id,
          tenantId: owner.tenantId,
          user: owner.userId,
        }),
    },
  };
}
module.exports = { canExecutePersonalSkill, pluginExecutionDependencies };
