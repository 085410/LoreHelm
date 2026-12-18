const { Keyv } = require('keyv');
const uap = require('ua-parser-js');
const { logger } = require('@lorehelm/data-schemas');
const { ViolationTypes } = require('@lorehelm/data-provider');
const { isEnabled, keyvMongo } = require('@lorehelm/api');
const { MANUAL_BAN_SOURCE } = require('~/cache/banViolation');
const { getLogStores } = require('~/cache');
const denyRequest = require('./denyRequest');
const { findUser } = require('~/models');

const banCache = new Keyv({ store: keyvMongo, namespace: ViolationTypes.BAN, ttl: 0 });
const message = 'Your account has been temporarily banned due to violations of our service.';

/** @returns {string} Cache key for ban lookups, prefixed for Redis or raw for MongoDB */
const getBanCacheKey = (prefix, value, useRedis) => {
  if (!value) {
    return '';
  }
  return useRedis ? `ban_cache:${prefix}:${value}` : value;
};

/**
 * Respond to the request if the user is banned.
 *
 * @async
 * @function
 * @param {Object} req - Express Request object.
 * @param {Object} res - Express Response object.
 *
 * @returns {Promise<Object>} - Returns a Promise which when resolved sends a response status of 403 with a specific message if request is not of api/agents/chat. If it is, calls `denyRequest()` function.
 */
const banResponse = async (req, res) => {
  const ua = uap(req.headers['user-agent']);
  const { baseUrl, originalUrl } = req;
  if (!ua.browser.name) {
    return res.status(403).json({ message });
  } else if (baseUrl === '/api/agents' && originalUrl.startsWith('/api/agents/chat')) {
    return await denyRequest(req, res, { type: ViolationTypes.BAN });
  }

  return res.status(403).json({ message });
};

const isManualUserBan = (ban) => ban?.source === MANUAL_BAN_SOURCE;

/**
 * Checks if the user has an explicit manual user-key ban (`source: 'manual'`).
 * Application-layer IP bans and automatic violation-score user bans are ignored.
 *
 * @async
 * @function
 * @param {Object} req - Express request object.
 * @param {Object} res - Express response object.
 * @param {import('express').NextFunction} next - Next middleware function.
 *
 * @returns {Promise<function|Object>} - Returns a Promise which when resolved calls next middleware if the user is not banned. Otherwise calls `banResponse()` and sets ban details in `banCache`.
 */
const checkBan = async (req, res, next = () => {}) => {
  try {
    const { BAN_VIOLATIONS } = process.env ?? {};

    if (!isEnabled(BAN_VIOLATIONS)) {
      return next();
    }

    let userId = req.user?.id ?? req.user?._id ?? null;

    if (!userId && req?.body?.email) {
      const user = await findUser({ email: req.body.email }, '_id');
      userId = user?._id ? user._id.toString() : userId;
    }

    if (!userId) {
      return next();
    }

    const useRedis = isEnabled(process.env.USE_REDIS);
    const userKey = getBanCacheKey('user', userId, useRedis);

    const cachedUserBan = await banCache.get(userKey);
    if (isManualUserBan(cachedUserBan)) {
      req.banned = true;
      return await banResponse(req, res);
    }

    const banLogs = getLogStores(ViolationTypes.BAN);
    const duration = banLogs.opts.ttl;

    if (duration <= 0) {
      return next();
    }

    const userBan = await banLogs.get(userId);

    if (!isManualUserBan(userBan)) {
      return next();
    }

    const expiresAt = Number(userBan.expiresAt);
    if (!userBan.expiresAt || isNaN(expiresAt)) {
      req.banned = true;
      return await banResponse(req, res);
    }

    const timeLeft = expiresAt - Date.now();

    if (timeLeft <= 0) {
      await banLogs.delete(userId);
      return next();
    }

    await banCache.set(userKey, userBan, timeLeft).catch((err) =>
      logger.warn('[checkBan] Failed to write ban cache:', err),
    );

    req.banned = true;
    return await banResponse(req, res);
  } catch (error) {
    logger.error('Error in checkBan middleware:', error);
    return next(error);
  }
};

module.exports = checkBan;
