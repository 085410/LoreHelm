const { logger, tenantStorage } = require('@lorehelm/data-schemas');
const { SystemRoles } = require('@lorehelm/data-provider');
const { Strategy: JwtStrategy, ExtractJwt } = require('passport-jwt');
const {
  buildTenantContext,
  TenantAuthBootstrapError,
  accountAccessCode,
  accountAccessFailure,
  wasAccountExpired,
} = require('@lorehelm/api');
const { tenantAuthBootstrap } = require('~/server/services/TenantBootstrap');
const { getUserById, updateUser } = require('~/models');

const getFailureStatus = (error) =>
  error instanceof TenantAuthBootstrapError && error.code === 'TENANT_DISABLED' ? 403 : 401;

async function resolveJwtUser(req, payload) {
  if (!payload || typeof payload.id !== 'string') {
    throw new TenantAuthBootstrapError('TENANT_INVALID', 'Invalid JWT identity');
  }
  const resolved = await tenantAuthBootstrap.resolveAuthenticatedTenant(payload?.tenantId);

  const findUser = async () => {
    const user = await getUserById(
      payload.id,
      '-password -__v -totpSecret -backupCodes +tenantAdminSlot',
    );
    if (!user) {
      return null;
    }
    if (resolved.mode === 'tenant' && user.tenantId !== resolved.tenant._id) {
      return null;
    }
    if (resolved.mode === 'legacy' && user.tenantId) {
      return null;
    }
    user.id = user._id.toString();
    if (!user.role) {
      user.role = SystemRoles.USER;
      await updateUser(user.id, { role: user.role });
    }
    return user;
  };

  if (resolved.mode === 'legacy') {
    return await findUser();
  }

  const tenantId = resolved.tenant._id;
  req.tenantId = tenantId;
  return await tenantStorage.run(buildTenantContext(req, tenantId), findUser);
}

// JWT strategy
const jwtLogin = () =>
  new JwtStrategy(
    {
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: process.env.JWT_SECRET,
      passReqToCallback: true,
    },
    async (req, payload, done) => {
      try {
        const user = await resolveJwtUser(req, payload);
        const code = accountAccessCode(user);
        if (code) {
          done(null, false, accountAccessFailure(code));
        } else if (
          user &&
          (user.accountSessionVersion ?? 0) === (payload.accountSessionVersion ?? 0)
        ) {
          done(null, user);
        } else if (!user && (await wasAccountExpired(payload.id, payload.tenantId))) {
          done(null, false, accountAccessFailure('ACCOUNT_EXPIRED'));
        } else {
          logger.warn('[jwtLogin] JwtStrategy => tenant-scoped user lookup failed');
          done(null, false, { message: 'Unauthorized', status: 401 });
        }
      } catch (err) {
        if (err instanceof TenantAuthBootstrapError) {
          if (payload?.tenantId && ['TENANT_INVALID', 'TENANT_DISABLED'].includes(err.code)) {
            done(null, false, accountAccessFailure('TENANT_UNAVAILABLE'));
            return;
          }
          done(null, false, { message: 'Unauthorized', status: getFailureStatus(err) });
          return;
        }
        done(err, false);
      }
    },
  );

module.exports = jwtLogin;
module.exports.resolveJwtUser = resolveJwtUser;
