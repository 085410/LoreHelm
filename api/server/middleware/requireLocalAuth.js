const passport = require('passport');
const { createLoginAuthenticationMiddleware } = require('@lorehelm/api');
const { getLoginAttempt, recordLoginFailure, clearLoginFailures } = require('~/models');

const requireLocalAuth = createLoginAuthenticationMiddleware({
  getLoginAttempt,
  recordLoginFailure,
  clearLoginFailures,
  authenticate: (req, res, next) =>
    new Promise((resolve, reject) => {
      passport.authenticate('local', (error, user, info) => {
        if (error) return reject(error);
        resolve({ user: user || undefined, info });
      })(req, res, next);
    }),
});

module.exports = requireLocalAuth;
