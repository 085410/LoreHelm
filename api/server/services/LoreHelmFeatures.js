/**
 * Product-level feature gates for LoreHelm.
 *
 * Legacy LoreHelm persistent memories remain readable by legacy code for
 * compatibility, but LoreHelm does not surface or inject them into chats.
 * Conversation message history and Knowledge context are intentionally not
 * governed by this gate.
 */
function isLoreHelmPersistentMemoryEnabled() {
  return false;
}

/**
 * Web Search relies on separate third-party search/scraping credentials.
 * It is deliberately outside LoreHelm's current product surface: Knowledge
 * retrieval and MCP remain independently available.
 */
function isLoreHelmWebSearchEnabled() {
  return false;
}

module.exports = { isLoreHelmPersistentMemoryEnabled, isLoreHelmWebSearchEnabled };
