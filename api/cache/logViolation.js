const { isEnabled } = require('@lorehelm/api');
const { ViolationTypes } = require('@lorehelm/data-provider');
const getLogStores = require('./getLogStores');

const typesWithoutAutomaticBan = new Set([
  ViolationTypes.NON_BROWSER,
  ViolationTypes.ILLEGAL_MODEL_REQUEST,
  ViolationTypes.CONVO_ACCESS,
]);

/**
 * Logs the violation.
 *
 * LoreHelm does not turn violation scores into persistent user or IP bans.
 * `non_browser`, `illegal_model_request`, and conversation permission denials
 * are recorded for debug only and are not scored.
 *
 * @param {Object} req - Express request object containing user information.
 * @param {Object} res - Express response object.
 * @param {string} type - The type of violation.
 * @param {Object} errorMessage - The error message to log.
 * @param {number | string} [score=1] - The severity of the violation. Defaults to 1
 */
const logViolation = async (req, res, type, errorMessage, score = 1) => {
  const userId = req.user?.id ?? req.user?._id;
  if (!userId) {
    return;
  }
  const logs = getLogStores(ViolationTypes.GENERAL);
  const violationLogs = getLogStores(type);
  const key = isEnabled(process.env.USE_REDIS) ? `${type}:${userId}` : userId;

  const userViolations = (await violationLogs.get(key)) ?? 0;
  const skipScore = typesWithoutAutomaticBan.has(type);
  const violationCount = skipScore ? +userViolations : +userViolations + +score;
  await violationLogs.set(key, violationCount);

  errorMessage.user_id = userId;
  errorMessage.prev_count = userViolations;
  errorMessage.violation_count = violationCount;
  errorMessage.date = new Date().toISOString();

  const userLogs = (await logs.get(key)) ?? [];
  userLogs.push(errorMessage);
  delete errorMessage.user_id;
  await logs.set(key, userLogs);
};

module.exports = logViolation;
