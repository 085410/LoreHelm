const express = require('express');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { createChangePasswordHandler, limiterCache } = require('@lorehelm/api');
const {
  updateFavoritesController,
  getFavoritesController,
} = require('~/server/controllers/FavoritesController');
const {
  getSkillStatesController,
  updateSkillStatesController,
} = require('~/server/controllers/SkillStatesController');
const { requireJwtAuth } = require('~/server/middleware');
const { getUserById, replaceLocalPassword, deleteAllUserSessions } = require('~/models');

const router = express.Router();
const passwordChangeLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => req.user.id,
  store: limiterCache('password_change_limiter'),
  handler: (_req, res) => res.status(429).json({ code: 'PASSWORD_CHANGE_RATE_LIMITED' }),
});

router.post(
  '/password',
  requireJwtAuth,
  passwordChangeLimiter,
  createChangePasswordHandler({
    getUserById,
    replaceLocalPassword,
    deleteAllUserSessions,
    compare: bcrypt.compare,
    hash: bcrypt.hash,
  }),
);
router.get('/favorites', requireJwtAuth, getFavoritesController);
router.post('/favorites', requireJwtAuth, updateFavoritesController);
router.get('/skills/active', requireJwtAuth, getSkillStatesController);
router.post('/skills/active', requireJwtAuth, updateSkillStatesController);

module.exports = router;
