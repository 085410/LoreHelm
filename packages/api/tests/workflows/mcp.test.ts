import mongoose from 'mongoose';
import { tenantStorage } from '@lorehelm/data-schemas';
import { Constants } from '@lorehelm/data-provider';
import type { IUser, IToken } from '@lorehelm/data-schemas';
import type { ServerRequest } from '../../src/types';
import type { ParsedServerConfig } from '../../src/mcp/types';
import { createWorkflowMCPContext } from '../../src/workflows/mcp';

const userId = String(new mongoose.Types.ObjectId());
const user = {
  _id: new mongoose.Types.ObjectId(userId),
  id: userId,
  tenantId: 'mcp-context-fixture',
  role: 'USER',
  provider: 'openid',
  openidId: 'fixture-subject',
} as IUser;
const req = () => ({ user: { ...user }, body: { userId: 'forged' } }) as ServerRequest;
const within = <T>(fn: () => Promise<T>) =>
  tenantStorage.run({ tenantId: user.tenantId!, userId }, fn);

function fixture(config: Partial<ParsedServerConfig> = {}) {
  const getUserById = jest.fn(async () => ({ ...user }));
  const getServerConfig = jest.fn(async () => ({
    type: 'streamable-http' as const,
    url: 'http://127.0.0.1/unused-fixture',
    ...config,
  }));
  const getUserMCPAuthMap = jest.fn(async () => ({}));
  const findPluginAuthsByKeys = jest.fn(async () => []);
  const findToken = jest.fn<Promise<IToken | null>, [object]>().mockResolvedValue(null);
  const graphTokenResolver = jest.fn();
  const oboTokenResolver = jest.fn();
  const trust = jest.fn();
  const deps = {
    getUserById,
    getServerConfig,
    getUserMCPAuthMap,
    findPluginAuthsByKeys,
    tokenMethods: {
      findToken,
      createToken: jest.fn(),
      updateToken: jest.fn(),
      deleteTokens: jest.fn(),
    },
    graphTokenResolver,
    oboTokenResolver,
    createOboTrustChecker: jest.fn(() => trust),
  };
  return { ...deps, service: createWorkflowMCPContext(deps) };
}

test('native personal variables are fetched only for the actual user and one selected server', async () => {
  const value = fixture({ customUserVars: { fixtureOnly: { description: 'Fixture' } } });
  const selected = { fixtureOnly: 'synthetic opaque selected value' };
  value.getUserMCPAuthMap.mockResolvedValue({
    [`${Constants.mcp_prefix}selected`]: selected,
    [`${Constants.mcp_prefix}unselected`]: { fixtureOnly: 'must not be used' },
  });
  const context = await within(() => value.service.mcpContext(req(), 'selected'));
  expect(value.getServerConfig).toHaveBeenCalledWith('selected', userId);
  expect(value.getUserMCPAuthMap).toHaveBeenCalledWith({
    userId,
    servers: ['selected'],
    findPluginAuthsByKeys: value.findPluginAuthsByKeys,
  });
  expect(context.customUserVars).toBe(selected);
  expect(context.tokenMethods).toBe(value.tokenMethods);
  expect(context.graphTokenResolver).toBe(value.graphTokenResolver);
  expect(context.oboTokenResolver).toBe(value.oboTokenResolver);
  expect(context.oboTrustChecker).toBe(value.createOboTrustChecker.mock.results[0].value);
  expect(value.tokenMethods.findToken).not.toHaveBeenCalled();
});

test('missing personal variables reject without reading OAuth tokens or invoking resolvers', async () => {
  const value = fixture({
    requiresOAuth: true,
    customUserVars: { fixtureOnly: { description: 'Fixture' } },
  });
  await expect(within(() => value.service.mcpContext(req(), 'selected'))).rejects.toMatchObject({
    code: 'WORKFLOW_MCP_USER_CONFIGURATION_REQUIRED',
  });
  expect(value.tokenMethods.findToken).not.toHaveBeenCalled();
  expect(value.graphTokenResolver).not.toHaveBeenCalled();
  expect(value.oboTokenResolver).not.toHaveBeenCalled();
});

test('OAuth grants use native token identifiers and absent consent fails before connection', async () => {
  const value = fixture({ requiresOAuth: true });
  await expect(within(() => value.service.mcpContext(req(), 'selected'))).rejects.toMatchObject({
    code: 'WORKFLOW_MCP_CONNECTION_REQUIRED',
  });
  expect(value.tokenMethods.findToken.mock.calls).toEqual([
    [{ userId, type: 'mcp_oauth', identifier: 'mcp:selected' }],
    [{ userId, type: 'mcp_oauth_refresh', identifier: 'mcp:selected:refresh' }],
  ]);
  expect(value.createOboTrustChecker).not.toHaveBeenCalled();
});

test.each([false, true])(
  'existing OAuth authorization permits native silent reuse/refresh (expired=%s)',
  async (expired) => {
    const value = fixture({ requiresOAuth: true });
    value.tokenMethods.findToken.mockResolvedValueOnce({
      expiresAt: new Date(Date.now() + (expired ? -60000 : 60000)),
    } as IToken);
    if (expired) value.tokenMethods.findToken.mockResolvedValueOnce({} as IToken);
    const context = await within(() => value.service.mcpContext(req(), 'selected'));
    expect(context.tokenMethods).toBe(value.tokenMethods);
    expect(value.tokenMethods.findToken).toHaveBeenCalledTimes(expired ? 2 : 1);
    expect(value.graphTokenResolver).not.toHaveBeenCalled();
    expect(value.oboTokenResolver).not.toHaveBeenCalled();
  },
);

test('refresh preserves authenticated OIDC tokens only for the same current identity', async () => {
  const value = fixture();
  const request = req();
  const transient = { access_token: 'synthetic transient assertion', expires_at: 1799999999 };
  request.user!.federatedTokens = transient;
  const refreshed = await within(() => value.service.refreshUser(request));
  expect(refreshed?.federatedTokens).toBe(transient);
  value.getUserById.mockResolvedValueOnce({ ...user, openidId: 'different-subject' });
  const changed = await within(() => value.service.refreshUser(request));
  expect(changed?.federatedTokens).toBeUndefined();
  const otherTenant = req();
  otherTenant.user!.tenantId = 'other-tenant';
  await expect(
    within(() => value.service.mcpContext(otherTenant, 'selected')),
  ).rejects.toMatchObject({
    code: 'WORKFLOW_IDENTITY_REQUIRED',
  });
  expect(value.getServerConfig).not.toHaveBeenCalled();
});
