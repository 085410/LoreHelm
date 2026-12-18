const express = require('express');
const { createAdminUsersHandlers } = require('@lorehelm/api');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const { errorsToString } = require('@lorehelm/data-provider');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const { registerUser } = require('~/server/services/AuthService');
const { registerSchema } = require('~/strategies/validators');
const db = require('~/models');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireReadUsers = requireCapability(SystemCapabilities.READ_USERS);
const requireManageUsers = requireCapability(SystemCapabilities.MANAGE_USERS);

const handlers = createAdminUsersHandlers({
  getPlatformAdminUserIds: db.getPlatformAdminUserIds,
  findUsers: (criteria, fields, options) => db.findUsers(criteria, fields, options),
  countUsers: (filter) => db.countUsers(filter),
  registerUser: (user, additionalData) =>
    registerUser(user, additionalData, { requireNewUser: true }),
  deleteUserById: db.deleteUserById,
});

function validateCreateUser(req, res, next) {
  const result = registerSchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ error: errorsToString(result.error.errors) });
  }
  req.body = { ...result.data, validityHours: req.body.validityHours };
  return next();
}

router.use(requireJwtAuth, requireAdminAccess);

router.get('/', requireReadUsers, handlers.listUsers);
router.get('/search', requireReadUsers, handlers.searchUsers);
router.post('/', requireManageUsers, validateCreateUser, handlers.createUser);
router.patch('/:id/lifecycle', requireManageUsers, handlers.updateLifecycle);
router.delete('/:id', requireManageUsers, handlers.deleteUser);

module.exports = router;
