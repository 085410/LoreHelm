const jwt = require('jsonwebtoken');
const { logger, tenantStorage } = require('@lorehelm/data-schemas');
const {
  buildTenantContext,
  TenantAuthBootstrapError,
  accountAccessCode,
  isAccountAccessCode,
  rejectAccountAccess,
} = require('@lorehelm/api');
const { sanitizeUserForAuthResponse } = require('../AuthController');
const {
  verifyTOTP,
  getTOTPSecret,
  verifyBackupCode,
} = require('~/server/services/twoFactorService');
const { setAuthTokens } = require('~/server/services/AuthService');
const { getUserById } = require('~/models');
const { tenantAuthBootstrap } = require('~/server/services/TenantBootstrap');

/**
 * Verifies the 2FA code during login using a temporary token.
 */
const verify2FAWithTempToken = async (req, res) => {
  try {
    const { tempToken, token, backupCode } = req.body;
    if (!tempToken) {
      return res.status(400).json({ message: 'Missing temporary token' });
    }

    let payload;
    try {
      payload = jwt.verify(tempToken, process.env.JWT_SECRET);
    } catch (err) {
      logger.error('Failed to verify temporary token:', err);
      return res.status(401).json({ message: 'Invalid or expired temporary token' });
    }
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.twoFAPending !== true ||
      typeof payload.userId !== 'string'
    ) {
      return res.status(401).json({ message: 'Invalid or expired temporary token' });
    }

    const resolved = await tenantAuthBootstrap.resolveAuthenticatedTenant(payload.tenantId);

    const verifyForTenant = async () => {
      const user = await getUserById(payload.userId, '+totpSecret +backupCodes +tenantAdminSlot');
      const expectedTenantId = resolved.mode === 'tenant' ? resolved.tenant._id : undefined;
      if (!user || !user.twoFactorEnabled || (user.tenantId ?? undefined) !== expectedTenantId) {
        return res.status(400).json({ message: '2FA is not enabled for this user' });
      }
      const code = accountAccessCode(user);
      if (code) return rejectAccountAccess(res, code);

      const secret = await getTOTPSecret(user.totpSecret);
      let isVerified = false;
      if (token) {
        isVerified = await verifyTOTP(secret, token);
      } else if (backupCode) {
        isVerified = await verifyBackupCode({ user, backupCode });
      }

      if (!isVerified) {
        return res.status(401).json({ message: 'Invalid 2FA code or backup code' });
      }

      const userData = sanitizeUserForAuthResponse(user);
      userData.id = user._id.toString();

      const authToken = await setAuthTokens(user._id, res, null, req);
      return res.status(200).json({ token: authToken, user: userData });
    };

    if (resolved.mode === 'legacy') {
      return await verifyForTenant();
    }
    req.tenantId = resolved.tenant._id;
    return await tenantStorage.run(buildTenantContext(req, resolved.tenant._id), verifyForTenant);
  } catch (err) {
    if (isAccountAccessCode(err?.code)) return rejectAccountAccess(res, err.code);
    if (err instanceof TenantAuthBootstrapError) {
      const status = err.code === 'TENANT_DISABLED' ? 403 : 401;
      return res.status(status).json({ message: 'Invalid or expired temporary token' });
    }
    logger.error('[verify2FAWithTempToken]', err);
    return res.status(500).json({ message: 'Something went wrong' });
  }
};

module.exports = { verify2FAWithTempToken };
