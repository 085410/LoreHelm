const { logger } = require('@lorehelm/data-schemas');
const {
  MCPStateAudiences,
  MCPStateScopes,
  publishMCPStateChanged,
} = require('@lorehelm/api');

function emitMCPStateChanged(input) {
  Promise.resolve(publishMCPStateChanged(input)).catch((error) => {
    logger.warn('[MCP State Events] Failed to publish invalidation event', {
      scope: input?.scope,
      audience: input?.audience,
      error: error?.message,
    });
  });
}

module.exports = {
  emitMCPStateChanged,
  MCPStateAudiences,
  MCPStateScopes,
};
