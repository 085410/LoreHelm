/**
 * LoreHelm used this middleware to reject non-browser User-Agents and score
 * `non_browser` violations into automatic IP bans. LoreHelm allows curl, MCP,
 * CodeX, harnesses, and other API clients, so this is a pass-through.
 *
 * @param {import('express').Request} _req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
function uaParser(_req, _res, next) {
  next();
}

module.exports = uaParser;
