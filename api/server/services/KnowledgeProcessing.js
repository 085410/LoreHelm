const fs = require('fs').promises;
const path = require('path');
const { createKnowledgeArtifactStore, createKnowledgeLexicalClient } = require('@lorehelm/api');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const paths = require('~/config/paths');

const local = () => getStrategyFunctions('local');
const artifacts = createKnowledgeArtifactStore({
  save: (namespace, filename, buffer) =>
    local().saveBuffer({
      userId: namespace,
      fileName: filename,
      buffer,
      basePath: 'uploads',
    }),
  read: async (reference) => local().getDownloadStream({ config: { paths } }, reference),
  remove: async (namespace, reference) => {
    const namespaceRoot = path.resolve(paths.uploads, namespace);
    const artifactPath = path.resolve(paths.uploads, reference.replace(/^\/uploads\//, ''));
    const relative = path.relative(namespaceRoot, artifactPath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('KNOWLEDGE_ARTIFACT_SCOPE_INVALID');
    }
    try {
      await fs.unlink(artifactPath);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  },
});

module.exports = { artifacts, lexical: createKnowledgeLexicalClient() };
