const { readdir, rm } = require('node:fs/promises');
const path = require('node:path');
const mongoose = require('mongoose');
const { getMCPManager, getMCPServersRegistry } = require('~/config');
const { createKnowledgeBaseRagClient, createKnowledgeBaseService } = require('@lorehelm/api');
const { getAppConfig } = require('~/server/services/Config');
const { invalidateCachedTools } = require('~/server/services/Config/getCachedTools');
const { processDeleteRequest } = require('~/server/services/Files/process');
const db = require('~/models');

function createAccountCleanupDependencies() {
  const knowledge = createKnowledgeBaseService({
    ...db,
    rag: createKnowledgeBaseRagClient(),
    processing: require('~/server/services/KnowledgeProcessing'),
    deleteStoredFile: async (req, file) => {
      const { failedFileIds } = await processDeleteRequest({
        req,
        files: [{ ...file, embedded: false }],
      });
      if (failedFileIds.length) throw new Error('ACCOUNT_KNOWLEDGE_FILE_CLEANUP_INCOMPLETE');
    },
  });
  return {
    db,
    getPlatformAdminUserIds: db.getPlatformAdminUserIds,
    deleteKnowledge: async ({ id, tenantId }) => {
      const scope = { tenantId, ownerUserId: id, scope: 'PERSONAL' };
      const bases = await db.listKnowledgeBases(scope);
      if (!bases.length) return;
      const config = await getAppConfig({ userId: id, tenantId });
      for (const base of bases) {
        await knowledge.deleteKnowledgeBase(scope, base.id, {
          config,
          user: { id, tenantId },
        });
      }
    },
    deleteFiles: async ({ id, tenantId }) => {
      const files = await db.getFilesForTenant(tenantId, { user: id });
      if (!files.length) return;
      const config = await getAppConfig({ userId: id, tenantId });
      const { failedFileIds } = await processDeleteRequest({
        req: { user: { id, tenantId }, config },
        files,
      });
      if (failedFileIds.length) throw new Error('ACCOUNT_FILE_CLEANUP_INCOMPLETE');
    },
    deleteMCP: async ({ id }, serverName) => {
      const manager = getMCPManager();
      await manager?.disconnectUserConnection(id, serverName);
      await manager?.appConnections?.disconnect(serverName);
      await getMCPServersRegistry().removeServer(serverName, 'DB', id);
      await invalidateCachedTools({ userId: id, serverName });
    },
    deleteLocalPortraits: async ({ id, tenantId }) => {
      const directory = path.resolve(__dirname, '../../../client/public/images', id);
      const files = await readdir(directory).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return [];
      });
      const agents = await mongoose.models.Agent.find({
        tenantId,
        'avatar.filepath': new RegExp(`/images/${id}/`),
      })
        .select('avatar')
        .lean();
      const retained = new Set(
        agents.map(({ avatar }) => path.basename(avatar?.filepath?.split('?')[0] ?? '')),
      );
      await Promise.all(
        files
          .filter(
            (file) => /^(?:agent-.+-)?avatar-\d+\.(?:png|gif)$/.test(file) && !retained.has(file),
          )
          .map((file) => rm(path.join(directory, file), { force: true })),
      );
    },
  };
}

module.exports = { createAccountCleanupDependencies };

function createTenantCleanupDependencies() {
  return {
    paths: require('~/config/paths'),
    getPlatformAdminUserIds: db.getPlatformAdminUserIds,
    disconnectMCP: async ({ id }, serverName) => {
      await getMCPManager()?.disconnectUserConnection(id, serverName);
      await invalidateCachedTools({ userId: id, serverName });
    },
    deleteFile: async ({ id, tenantId }, file) => {
      const config = await getAppConfig({ userId: id, tenantId });
      const result = await processDeleteRequest({ req: { user: { id, tenantId }, config }, files: [file] });
      if (result.failedFileIds.length) throw new Error('TENANT_FILE_CLEANUP_FAILED');
    },
  };
}

module.exports.createTenantCleanupDependencies = createTenantCleanupDependencies;
