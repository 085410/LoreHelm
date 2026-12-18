const { jest: mock, test, expect, beforeEach } = require('@jest/globals');
mock.mock('@lorehelm/api', () => ({ isEnabled: () => false, clearCloudFrontCookies: mock.fn() }));
mock.mock('@lorehelm/data-schemas', () => ({ logger: { warn: mock.fn(), error: mock.fn() } }));
mock.mock('~/server/services/AuthService', () => ({ logoutUser: mock.fn() }));
mock.mock('~/strategies', () => ({ getOpenIdConfig: mock.fn() }));
const { logoutUser } = require('~/server/services/AuthService');
const { clearCloudFrontCookies } = require('@lorehelm/api');
const { logoutController } = require('../../server/controllers/auth/LogoutController');
beforeEach(() => mock.clearAllMocks());
test('logout forwards the session token to the service, clears auth cookies and returns its status', async () => {
  logoutUser.mockResolvedValue({ status: 200, message: 'Logout successful' });
  const req = {
    headers: { cookie: 'refreshToken=test-session' },
    user: { _id: 'user-1', tenantId: 'tenant-1' },
  };
  const res = {
    clearCookie: mock.fn(),
    status: mock.fn().mockReturnThis(),
    send: mock.fn(),
    json: mock.fn(),
  };
  await logoutController(req, res);
  expect(logoutUser).toHaveBeenCalledWith(req, 'test-session');
  for (const name of [
    'refreshToken',
    'openid_access_token',
    'openid_id_token',
    'openid_user_id',
    'token_provider',
  ])
    expect(res.clearCookie).toHaveBeenCalledWith(name);
  expect(clearCloudFrontCookies).toHaveBeenCalledWith(res, {
    userId: 'user-1',
    tenantId: 'tenant-1',
  });
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.send).toHaveBeenCalledWith({ message: 'Logout successful' });
});
test('the controller reports a service failure without claiming logout succeeded', async () => {
  logoutUser.mockResolvedValue({ status: 500, message: 'Failed to delete session.' });
  const req = { headers: {}, user: { _id: 'user-1' } };
  const res = {
    clearCookie: mock.fn(),
    status: mock.fn().mockReturnThis(),
    send: mock.fn(),
    json: mock.fn(),
  };
  await logoutController(req, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.send).toHaveBeenCalledWith({ message: 'Failed to delete session.' });
});
