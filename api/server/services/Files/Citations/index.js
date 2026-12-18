const { nanoid } = require('nanoid');
const { checkAccess } = require('@lorehelm/api');
const { logger } = require('@lorehelm/data-schemas');
const {
  Tools,
  Permissions,
  FileSources,
  EModelEndpoint,
  PermissionTypes,
} = require('@lorehelm/data-provider');
const { getRoleByName, getFilesForTenant } = require('~/models');
const { normalizeTenantId, isFileInTenant } = require('~/server/services/Files/tenantScope');

/**
 * Process file search results from tool calls
 * @param {Object} options
 * @param {IUser} options.user - The user object
 * @param {AppConfig} options.appConfig - The app configuration object
 * @param {GraphRunnableConfig['configurable']} options.metadata - The metadata
 * @param {{ [Tools.file_search]: { sources: Object[]; fileCitations: boolean } }} options.toolArtifact - The tool artifact containing structured data
 * @param {string} options.toolCallId - The tool call ID
 * @returns {Promise<Object|null>} The file search attachment or null
 */
async function processFileCitations({ user, appConfig, toolArtifact, toolCallId, metadata }) {
  try {
    if (!toolArtifact?.[Tools.file_search]?.sources) {
      return null;
    }

    const tenantId = normalizeTenantId(user?.tenantId);
    if (!user?.id || !tenantId) {
      logger.warn('[processFileCitations] Missing user or tenant context; citations denied');
      return null;
    }

    if (user) {
      try {
        const hasFileCitationsAccess =
          toolArtifact?.[Tools.file_search]?.fileCitations ??
          (await checkAccess({
            user,
            permissionType: PermissionTypes.FILE_CITATIONS,
            permissions: [Permissions.USE],
            getRoleByName,
          }));

        if (!hasFileCitationsAccess) {
          logger.debug(
            `[processFileCitations] User ${user.id} does not have FILE_CITATIONS permission`,
          );
          return null;
        }
      } catch (error) {
        logger.error(
          `[processFileCitations] Permission check failed for FILE_CITATIONS: ${error.message}`,
        );
        logger.warn(
          '[processFileCitations] Returning null citations due to permission check error — citations will not be shown for this message',
        );
        return null;
      }
    }

    const maxCitations = appConfig.endpoints?.[EModelEndpoint.agents]?.maxCitations ?? 30;
    const maxCitationsPerFile =
      appConfig.endpoints?.[EModelEndpoint.agents]?.maxCitationsPerFile ?? 5;
    const minRelevanceScore =
      appConfig.endpoints?.[EModelEndpoint.agents]?.minRelevanceScore ?? 0.45;

    const sources = toolArtifact[Tools.file_search].sources || [];
    const filteredSources = sources.filter((source) => source.relevance >= minRelevanceScore);
    if (filteredSources.length === 0) {
      logger.debug(
        `[processFileCitations] No sources above relevance threshold of ${minRelevanceScore}`,
      );
      return null;
    }

    const selectedSources = applyCitationLimits(filteredSources, maxCitations, maxCitationsPerFile);
    const enhancedSources = await enhanceSourcesWithMetadata(selectedSources, appConfig, {
      tenantId,
      userId: user.id,
      role: user.role,
    });

    if (enhancedSources.length > 0) {
      const fileSearchAttachment = {
        type: Tools.file_search,
        [Tools.file_search]: { sources: enhancedSources },
        toolCallId: toolCallId,
        messageId: metadata.run_id,
        conversationId: metadata.thread_id,
        name: `${Tools.file_search}_file_search_results_${nanoid()}`,
      };

      return fileSearchAttachment;
    }

    return null;
  } catch (error) {
    logger.error('[processFileCitations] Error processing file citations:', error);
    return null;
  }
}

/**
 * Apply citation limits to sources
 * @param {Array} sources - All sources
 * @param {number} maxCitations - Maximum total citations
 * @param {number} maxCitationsPerFile - Maximum citations per file
 * @returns {Array} Selected sources
 */
function applyCitationLimits(sources, maxCitations, maxCitationsPerFile) {
  const byFile = {};
  sources.forEach((source) => {
    if (!byFile[source.fileId]) {
      byFile[source.fileId] = [];
    }
    byFile[source.fileId].push(source);
  });

  const representatives = [];
  for (const fileId in byFile) {
    const fileSources = byFile[fileId].sort((a, b) => b.relevance - a.relevance);
    const selectedFromFile = fileSources.slice(0, maxCitationsPerFile);
    representatives.push(...selectedFromFile);
  }

  return representatives.sort((a, b) => b.relevance - a.relevance).slice(0, maxCitations);
}

/**
 * Enhance sources with file metadata from database
 * @param {Array} sources - Selected sources
 * @param {AppConfig} appConfig - Custom configuration
 * @returns {Promise<Array>} Enhanced sources
 */
async function enhanceSourcesWithMetadata(sources, appConfig, accessContext) {
  const tenantId = normalizeTenantId(accessContext?.tenantId);
  const userId = accessContext?.userId?.toString?.();
  if (!tenantId || !userId) {
    return [];
  }
  const fileIds = [...new Set(sources.map((source) => source.fileId))];

  let fileMetadataMap = {};
  try {
    const files = (await getFilesForTenant(tenantId, { file_id: { $in: fileIds } })) ?? [];
    const authorizedFileIds = new Set(
      files
        .filter((file) => isFileInTenant(file, tenantId) && file.user?.toString() === userId)
        .map((file) => file.file_id),
    );

    const filesByAgentId = new Map();
    for (const source of sources) {
      if (!source.accessAgentId || authorizedFileIds.has(source.fileId)) {
        continue;
      }
      const agentFiles = filesByAgentId.get(source.accessAgentId) ?? [];
      agentFiles.push(source.fileId);
      filesByAgentId.set(source.accessAgentId, agentFiles);
    }

    for (const [agentId, agentFileIds] of filesByAgentId) {
      const { hasAccessToFilesViaAgent } = require('~/server/services/Files/permissions');
      const accessMap = await hasAccessToFilesViaAgent({
        userId,
        role: accessContext.role,
        tenantId,
        fileIds: agentFileIds,
        agentId,
        files,
      });
      for (const fileId of agentFileIds) {
        if (accessMap.get(fileId)) {
          authorizedFileIds.add(fileId);
        }
      }
    }

    fileMetadataMap = files.reduce((map, file) => {
      if (authorizedFileIds.has(file.file_id)) {
        map[file.file_id] = file;
      }
      return map;
    }, {});
  } catch (error) {
    logger.error('[enhanceSourcesWithMetadata] Error looking up file metadata:', error);
  }

  return sources.flatMap((source) => {
    const fileRecord = fileMetadataMap[source.fileId];
    if (!fileRecord) {
      return [];
    }
    const { accessAgentId: _accessAgentId, ...publicSource } = source;
    const configuredStorageType = fileRecord.source || appConfig?.fileStrategy || FileSources.local;

    return [
      {
        ...publicSource,
        fileName: fileRecord.filename || source.fileName || 'Unknown File',
        metadata: {
          ...source.metadata,
          storageType: configuredStorageType,
          fileType: fileRecord.type || undefined,
          fileBytes: fileRecord.bytes || undefined,
        },
      },
    ];
  });
}

module.exports = {
  applyCitationLimits,
  processFileCitations,
  enhanceSourcesWithMetadata,
};
