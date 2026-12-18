const { logger } = require('@lorehelm/data-schemas');
const { generate2FATempToken } = require('~/server/services/twoFactorService');
const { setAuthTokens } = require('~/server/services/AuthService');
const { accountAccessCode, isAccountAccessCode, rejectAccountAccess } = require('@lorehelm/api');
const { sanitizeUserForAuthResponse } = require('../AuthController');

const loginController = async (req, res) => {
  try {
    if (!req.user) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }
    const code = accountAccessCode(req.user);
    if (code) return rejectAccountAccess(res, code);

    if (req.user.twoFactorEnabled) {
      const tempToken = generate2FATempToken(req.user._id, req.user.tenantId);
      return res.status(200).json({ twoFAPending: true, tempToken });
    }

    const user = sanitizeUserForAuthResponse(req.user);
    user.id = user._id.toString();

    const token = await setAuthTokens(req.user._id, res, null, req);

    return res.status(200).send({ token, user });
  } catch (err) {
    if (isAccountAccessCode(err?.code)) return rejectAccountAccess(res, err.code);
    logger.error('[loginController]', err);
    return res.status(500).json({ message: 'Something went wrong' });
  }
};

module.exports = {
  loginController,
};
