const { logger } = require('@lorehelm/data-schemas');
const { getMCPManager } = require('~/config');
const { reinitMCPServer } = require('~/server/services/Tools/mcp');

/**
 * Runtime MCP connections are in-memory only. After a backend restart the
 * connection map is empty even when ACL, preference, catalog, entitlement,
 * and conversation selection still exist. Auto-connect restores the runtime
 * layer when the current user is already allowed to use the server.
 *
 * Conversation selection is never an authorization signal.
 */
async function isMCPRuntimeConnected(userId, serverName) {
  if (!userId || !serverName) {
    return false;
  }
  try {
    const connection = getMCPManager().getUserConnections?.(userId)?.get(serverName);
    return (await connection?.isConnected?.()) === true;
  } catch (error) {
    logger.debug('[MCP Runtime] Failed to inspect connection state', {
      userId,
      serverName,
      error: error?.message,
    });
    return false;
  }
}

function resolveNativeContext(req, createNativeMCPPermissionContext) {
  if (!req || typeof createNativeMCPPermissionContext !== 'function') {
    return null;
  }
  return createNativeMCPPermissionContext(req);
}

async function ensureMCPRuntimeConnection({
  req,
  user,
  serverName,
  serverConfig,
  configServers,
  userMCPAuthMap,
  requestBody,
  requestScopedConnections,
  signal,
  forceReconnect = false,
  createNativeMCPPermissionContext,
} = {}) {
  const denied = (reason) => ({
    success: false,
    connected: false,
    reason,
  });

  if (!user?.id || typeof serverName !== 'string' || !serverName) {
    return denied('missing_identity');
  }

  if (!forceReconnect && (await isMCPRuntimeConnected(user.id, serverName))) {
    return { success: true, connected: true, alreadyConnected: true };
  }

  const createNative =
    createNativeMCPPermissionContext === undefined
      ? require('~/server/services/MCP').createNativeMCPPermissionContext
      : createNativeMCPPermissionContext;
  const authorization = resolveNativeContext(req, createNative);
  if (typeof authorization?.canUseServer !== 'function') {
    logger.debug('[MCP Runtime] Auto-connect skipped: native authorization context unavailable', {
      userId: user.id,
      serverName,
    });
    return denied('authorization_unavailable');
  }

  let allowed = false;
  try {
    allowed = (await authorization.canUseServer(user, serverName, serverConfig)) === true;
  } catch (error) {
    logger.warn('[MCP Runtime] Auto-connect authorization failed closed', {
      userId: user.id,
      serverName,
      error: error?.message,
    });
    return denied('authorization_error');
  }

  if (!allowed) {
    logger.info('[MCP Runtime] Auto-connect denied by native authorization gates', {
      userId: user.id,
      tenantId: user.tenantId,
      serverName,
    });
    return denied('not_authorized');
  }

  if (forceReconnect) {
    try {
      await getMCPManager().disconnectUserConnection(user.id, serverName);
    } catch (error) {
      logger.debug('[MCP Runtime] Disconnect before reconnect failed', {
        userId: user.id,
        serverName,
        error: error?.message,
      });
    }
  }

  try {
    const result = await reinitMCPServer({
      user,
      signal,
      serverName,
      serverConfig,
      configServers,
      userMCPAuthMap,
      requestBody,
      requestScopedConnections,
      forceNew: true,
    });
    const connected =
      result?.success === true ||
      (await isMCPRuntimeConnected(user.id, serverName)) ||
      Boolean(result?.tools);
    if (!connected) {
      logger.warn('[MCP Runtime] Auto-connect did not establish a live connection', {
        userId: user.id,
        serverName,
        message: result?.message,
        oauthRequired: result?.oauthRequired,
      });
      return {
        success: false,
        connected: false,
        reason: result?.oauthRequired ? 'oauth_required' : 'connect_failed',
        oauthRequired: result?.oauthRequired === true,
        result,
      };
    }
    return {
      success: true,
      connected: true,
      oauthRequired: result?.oauthRequired === true,
      result,
    };
  } catch (error) {
    logger.warn('[MCP Runtime] Auto-connect failed', {
      userId: user.id,
      serverName,
      error: error?.message,
    });
    return denied('connect_error');
  }
}

module.exports = {
  isMCPRuntimeConnected,
  ensureMCPRuntimeConnection,
};
