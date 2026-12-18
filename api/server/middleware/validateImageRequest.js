const cookies = require('cookie');
const jwt = require('jsonwebtoken');
const { logger, tenantStorage, runAsSystem } = require('@lorehelm/data-schemas');
const {
  isEnabled,
  getBasePath,
  createAvatarAccess,
  findPortraitAgent,
  accountAccessCode,
} = require('@lorehelm/api');
const mongoose = require('mongoose');
const { getAgent, getFilesForTenant, getUserById, findTenantById } = require('~/models');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const { getEffectivePermissions } = require('~/server/services/PermissionService');

const { canReadAgentAvatar, canReadTenantAvatar } = createAvatarAccess({
  getAgent,
  findTenantById,
  hasCapability,
  getEffectivePermissions,
  findAvatarAgent: (tenantId, path) => findPortraitAgent(mongoose, tenantId, path),
});

const OBJECT_ID_LENGTH = 24;
const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;

/**
 * Validates if a string is a valid MongoDB ObjectId
 * @param {string} id - String to validate
 * @returns {boolean} - Whether string is a valid ObjectId format
 */
function isValidObjectId(id) {
  if (typeof id !== 'string') {
    return false;
  }
  if (id.length !== OBJECT_ID_LENGTH) {
    return false;
  }
  return OBJECT_ID_PATTERN.test(id);
}

/**
 * Validates a LoreHelm refresh token
 * @param {string} refreshToken - The refresh token to validate
 * @returns {{valid: boolean, userId?: string, error?: string}} - Validation result
 */
function validateToken(refreshToken) {
  try {
    const payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);

    if (!isValidObjectId(payload.id)) {
      return { valid: false, error: 'Invalid User ID' };
    }

    const currentTimeInSeconds = Math.floor(Date.now() / 1000);
    if (payload.exp < currentTimeInSeconds) {
      return { valid: false, error: 'Refresh token expired' };
    }

    return {
      valid: true,
      userId: payload.id,
      accountSessionVersion: payload.accountSessionVersion ?? 0,
    };
  } catch (err) {
    logger.warn('[validateToken]', err);
    return { valid: false, error: 'Invalid token' };
  }
}

/**
 * Factory to create the `validateImageRequest` middleware with configured secureImageLinks
 * @param {boolean} [secureImageLinks] - Whether secure image links are enabled
 */
function createValidateImageRequest(secureImageLinks) {
  /* LoreHelm defaults user-uploaded `/images` to protected. An explicit
   * `false` remains as the upstream compatibility escape hatch. */
  if (secureImageLinks === false) {
    return (_req, _res, next) => next();
  }
  /**
   * Middleware to validate image request.
   * Supports both LoreHelm refresh tokens and OpenID JWT tokens.
   * Must be set by `secureImageLinks` via custom config file.
   */
  return async function validateImageRequest(req, res, next) {
    try {
      const cookieHeader = req.headers.cookie;
      if (!cookieHeader) {
        logger.warn('[validateImageRequest] No cookies provided');
        return res.status(401).send('Unauthorized');
      }

      const parsedCookies = cookies.parse(cookieHeader);
      const tokenProvider = parsedCookies.token_provider;
      let userIdForPath;
      let accountSessionVersion;

      if (tokenProvider === 'openid' && isEnabled(process.env.OPENID_REUSE_TOKENS)) {
        /** For OpenID users with OPENID_REUSE_TOKENS, use openid_user_id cookie */
        const openidUserId = parsedCookies.openid_user_id;
        if (!openidUserId) {
          logger.warn('[validateImageRequest] No OpenID user ID cookie found');
          return res.status(403).send('Access Denied');
        }

        const validationResult = validateToken(openidUserId);
        if (!validationResult.valid) {
          logger.warn(`[validateImageRequest] ${validationResult.error}`);
          return res.status(403).send('Access Denied');
        }
        userIdForPath = validationResult.userId;
      } else {
        /**
         * For non-OpenID users (or OpenID without REUSE_TOKENS), use refreshToken from cookies.
         * These users authenticate via setAuthTokens() which stores refreshToken in cookies.
         */
        const refreshToken = parsedCookies.refreshToken;

        if (!refreshToken) {
          logger.warn('[validateImageRequest] Token not provided');
          return res.status(401).send('Unauthorized');
        }

        const validationResult = validateToken(refreshToken);
        if (!validationResult.valid) {
          logger.warn(`[validateImageRequest] ${validationResult.error}`);
          return res.status(403).send('Access Denied');
        }
        userIdForPath = validationResult.userId;
        accountSessionVersion = validationResult.accountSessionVersion;
      }

      if (!userIdForPath) {
        logger.warn('[validateImageRequest] No user ID available for path validation');
        return res.status(403).send('Access Denied');
      }

      const MAX_URL_LENGTH = 2048;
      if (req.originalUrl.length > MAX_URL_LENGTH) {
        logger.warn('[validateImageRequest] URL too long');
        return res.status(403).send('Access Denied');
      }

      if (req.originalUrl.includes('\x00')) {
        logger.warn('[validateImageRequest] URL contains null byte');
        return res.status(403).send('Access Denied');
      }

      let fullPath;
      try {
        fullPath = decodeURIComponent(req.originalUrl);
      } catch {
        logger.warn('[validateImageRequest] Invalid URL encoding');
        return res.status(403).send('Access Denied');
      }

      const basePath = getBasePath();
      const imagesPath = `${basePath}/images`;
      const requestPath = fullPath.split('?')[0];
      const storedImagePath =
        basePath && requestPath.startsWith(basePath)
          ? requestPath.slice(basePath.length)
          : requestPath;

      const escapedImagesPath = imagesPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const agentAvatarPattern = new RegExp(
        `^${escapedImagesPath}/([a-f0-9]{24})/agent-(.+)-avatar-[^/]+$`,
      );

      const escapedUserId = userIdForPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pathPattern = new RegExp(`^${escapedImagesPath}/${escapedUserId}/[^/]+$`);

      const user = await runAsSystem(async () =>
        getUserById(
          userIdForPath,
          '_id tenantId role avatar accountExpiresAt suspendedAt accountSessionVersion',
        ),
      );
      const tenantId = user?.tenantId?.toString?.().trim();
      if (
        !tenantId ||
        accountAccessCode(user) ||
        (accountSessionVersion !== undefined &&
          accountSessionVersion !== (user.accountSessionVersion ?? 0)) ||
        (await findTenantById(tenantId))?.status !== 'ACTIVE'
      ) {
        logger.warn('[validateImageRequest] Authenticated user has no tenant');
        return res.status(403).send('Access Denied');
      }

      return await tenantStorage.run(
        { ...tenantStorage.getStore(), tenantId, userId: userIdForPath },
        async () => {
          if (pathPattern.test(requestPath)) {
            const avatarPath = user.avatar?.split?.('?')?.[0];
            if (avatarPath === storedImagePath) {
              logger.debug('[validateImageRequest] User avatar request validated');
              return next();
            }

            /** MCP / non-profile avatars share `avatar-{timestamp}.*` and have no File row. */
            const ownUploadedAvatarPattern = new RegExp(
              `^${escapedImagesPath}/${escapedUserId}/avatar-[^/]+$`,
            );
            if (ownUploadedAvatarPattern.test(requestPath)) {
              logger.debug('[validateImageRequest] Own uploaded avatar icon request validated');
              return next();
            }

            const files = await getFilesForTenant(
              tenantId,
              { user: userIdForPath, filepath: storedImagePath },
              null,
              { file_id: 1, tenantId: 1 },
            );
            if (files?.length > 0) {
              logger.debug('[validateImageRequest] File image request validated');
              return next();
            }
          }

          const tenantProfileAvatarPattern = new RegExp(
            `^${escapedImagesPath}/([a-f0-9]{24})/avatar-[^/]+$`,
          );
          const tenantProfileAvatarMatch = requestPath.match(tenantProfileAvatarPattern);
          const avatarUser = { id: userIdForPath, tenantId, role: user.role };
          if (
            tenantProfileAvatarMatch &&
            (await canReadTenantAvatar(avatarUser, storedImagePath))
          ) {
            return next();
          }
          if (tenantProfileAvatarMatch && tenantProfileAvatarMatch[1] !== userIdForPath) {
            const owner = await getUserById(tenantProfileAvatarMatch[1], '_id tenantId avatar');
            const ownerTenantId = owner?.tenantId?.toString?.().trim();
            const ownerAvatarPath =
              typeof owner?.avatar === 'string' ? owner.avatar.split('?')[0] : '';
            if (
              ownerTenantId &&
              ownerTenantId === tenantId &&
              ownerAvatarPath === storedImagePath
            ) {
              logger.debug('[validateImageRequest] Same-tenant profile avatar request validated');
              return next();
            }
          }

          const agentAvatarMatch = requestPath.match(agentAvatarPattern);
          if (agentAvatarMatch) {
            const [, , agentId] = agentAvatarMatch;
            if (
              await canReadAgentAvatar({
                user: avatarUser,
                agentId,
                path: storedImagePath,
              })
            ) {
              logger.debug('[validateImageRequest] Shared Agent avatar request validated');
              return next();
            }
            if (await canReadAgentAvatar({ user: avatarUser, path: storedImagePath })) {
              return next();
            }
          }

          logger.warn('[validateImageRequest] Invalid or unauthorized image path');
          return res.status(403).send('Access Denied');
        },
      );
    } catch (error) {
      logger.error('[validateImageRequest] Error:', error);
      res.status(500).send('Internal Server Error');
    }
  };
}

module.exports = createValidateImageRequest;
