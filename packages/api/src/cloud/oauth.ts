import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { auth, refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import { encryptV2, decryptV2, createCloudModels } from '@lorehelm/data-schemas';
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { CloudOwner, CloudRow, CloudSecrets } from './connection';
import { cloudFetch, publicCloudUrl, assertPublicCloudHost } from './http';
import { CloudError } from './errors';

type Authorization = {
  secret: CloudSecrets;
  state: string;
  verifier: string;
  redirectUri: string;
  authorizationUrl?: string;
  authorizationCode?: string;
};
export const cloudHash = (value: string): string =>
  createHash('sha256').update(value).digest('hex');
function provider(data: Authorization): OAuthClientProvider {
  const oauth = data.secret.oauth ?? (data.secret.oauth = {});
  return {
    redirectUrl: data.redirectUri,
    clientMetadata: {
      logo_uri: undefined,
      tos_uri: undefined,
      client_name: 'LoreHelm Cloud MCP',
      redirect_uris: [data.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    state: () => data.state,
    clientInformation: () => oauth.client,
    saveClientInformation: (client: OAuthClientInformationMixed) => {
      oauth.client = client;
    },
    tokens: () => oauth.tokens,
    saveTokens: (tokens: OAuthTokens) => {
      oauth.tokens = tokens;
      oauth.expiresAt =
        tokens.expires_in == null ? undefined : Date.now() + tokens.expires_in * 1000;
    },
    redirectToAuthorization: async (url: URL) => {
      await assertPublicCloudHost(url.href);
      data.authorizationUrl = url.href;
    },
    saveCodeVerifier: (verifier: string) => {
      data.verifier = verifier;
    },
    codeVerifier: () => data.verifier,
    saveDiscoveryState: (discovery: OAuthDiscoveryState) => {
      if (
        discovery.authorizationServerMetadata?.issuer &&
        new URL(discovery.authorizationServerMetadata.issuer).href !==
          new URL(discovery.authorizationServerUrl).href
      )
        throw new CloudError('CLOUD_OAUTH_ISSUER_MISMATCH', 403);
      publicCloudUrl(discovery.authorizationServerUrl);
      oauth.discovery = discovery;
    },
    discoveryState: () => oauth.discovery,
  };
}
export class CloudOAuth {
  private readonly models: ReturnType<typeof createCloudModels>;
  constructor(mongoose: typeof import('mongoose')) {
    this.models = createCloudModels(mongoose);
  }

  async start(
    owner: CloudOwner,
    row: CloudRow,
    secret: CloudSecrets,
    redirectUri: string,
    browser: string,
    signal?: AbortSignal,
  ): Promise<{ url: string; stateHash: string }> {
    const data: Authorization = {
      secret,
      state: randomBytes(32).toString('base64url'),
      verifier: '',
      redirectUri,
    };
    if (data.secret.oauth) {
      data.secret.oauth.tokens = undefined;
      data.secret.oauth.expiresAt = undefined;
    }
    const result = await auth(provider(data), {
      serverUrl: secret.endpoint,
      fetchFn: (input, init) =>
        cloudFetch(input, {
          ...init,
          signal: AbortSignal.any([
            ...(init?.signal ? [init.signal] : []),
            ...(signal ? [signal] : []),
          ]),
        }),
    });
    signal?.throwIfAborted();
    if (
      !(await this.models.connections.exists({
        _id: row._id,
        ...owner,
        configRevision: row.configRevision,
        credentialRevision: row.credentialRevision,
        disconnected: false,
      }))
    )
      throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
    if (result !== 'REDIRECT' || !data.authorizationUrl || !data.verifier)
      throw new CloudError('CLOUD_OAUTH_UNSUPPORTED');
    await this.models.attempts.updateMany(
      { ...owner, connectionId: String(row._id), status: { $in: ['PENDING', 'RECEIVED'] } },
      { $set: { status: 'CANCELLED' }, $unset: { encrypted: '' } },
    );
    await this.models.attempts.create({
      ...owner,
      connectionId: String(row._id),
      stateHash: cloudHash(data.state),
      browserHash: cloudHash(browser),
      configRevision: row.configRevision,
      credentialRevision: row.credentialRevision,
      encrypted: await encryptV2(JSON.stringify(data)),
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    return { url: data.authorizationUrl, stateHash: cloudHash(data.state) };
  }

  async cancel(state: string, browser: string): Promise<void> {
    const result = await this.models.attempts.updateOne(
      {
        stateHash: cloudHash(state),
        browserHash: cloudHash(browser),
        status: 'PENDING',
        expiresAt: { $gt: new Date() },
      },
      { $set: { status: 'CANCELLED' }, $unset: { encrypted: '' } },
    );
    if (!result.modifiedCount) throw new CloudError('CLOUD_OAUTH_STATE_INVALID', 403);
  }

  async receive(state: string, code: string, browser: string): Promise<void> {
    const filter = {
      stateHash: cloudHash(state),
      browserHash: cloudHash(browser),
      status: 'PENDING',
      expiresAt: { $gt: new Date() },
    };
    const attempt = await this.models.attempts.findOne(filter).select('+encrypted').lean();
    if (!attempt) throw new CloudError('CLOUD_OAUTH_STATE_INVALID', 403);
    const data = JSON.parse(await decryptV2(attempt.encrypted)) as Authorization;
    data.authorizationCode = code;
    const changed = await this.models.attempts.updateOne(filter, {
      $set: { status: 'RECEIVED', encrypted: await encryptV2(JSON.stringify(data)) },
    });
    if (!changed.modifiedCount) throw new CloudError('CLOUD_OAUTH_STATE_INVALID', 403);
  }

  async complete(
    owner: CloudOwner,
    state: string,
    browser: string,
    signal?: AbortSignal,
  ): Promise<{ owner: CloudOwner; connectionId: string }> {
    const attempt = await this.models.attempts
      .findOneAndUpdate(
        {
          stateHash: cloudHash(state),
          browserHash: cloudHash(browser),
          status: 'RECEIVED',
          ...owner,
          expiresAt: { $gt: new Date() },
        },
        { $set: { status: 'CONSUMED' } },
        { new: true },
      )
      .select('+encrypted')
      .lean();
    if (!attempt) throw new CloudError('CLOUD_OAUTH_STATE_INVALID', 403);
    try {
      const filter = {
        _id: attempt.connectionId,
        tenantId: attempt.tenantId,
        userId: attempt.userId,
        configRevision: attempt.configRevision,
        credentialRevision: attempt.credentialRevision,
        disconnected: false,
      };
      if (!(await this.models.connections.exists(filter)))
        throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
      const data = JSON.parse(await decryptV2(attempt.encrypted)) as Authorization;
      if (cloudHash(data.state) !== attempt.stateHash)
        throw new CloudError('CLOUD_OAUTH_STATE_INVALID', 403);
      if (!data.authorizationCode) throw new CloudError('CLOUD_OAUTH_CODE_REQUIRED');
      const result = await auth(provider(data), {
        serverUrl: data.secret.endpoint,
        authorizationCode: data.authorizationCode,
        fetchFn: (input, init) =>
          cloudFetch(input, {
            ...init,
            signal: AbortSignal.any([
              ...(init?.signal ? [init.signal] : []),
              ...(signal ? [signal] : []),
            ]),
          }),
      });
      signal?.throwIfAborted();
      if (result !== 'AUTHORIZED') throw new CloudError('CLOUD_OAUTH_FAILED');
      const changed = await this.models.connections.updateOne(filter, {
        $set: {
          secrets: await encryptV2(JSON.stringify(data.secret)),
          authentication: 'AUTHENTICATED',
          // An opaque OAuth token proves authorization, not an individual external identity.
          principal: 'UNKNOWN',
          discovery: 'PENDING',
          health: 'UNKNOWN',
          reason: 'CLOUD_DISCOVERY_REQUIRED',
        },
        $inc: { credentialRevision: 1 },
      });
      if (!changed.modifiedCount) throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
      return {
        owner: { tenantId: attempt.tenantId, userId: attempt.userId },
        connectionId: attempt.connectionId,
      };
    } finally {
      await this.models.attempts.updateOne(
        { _id: attempt._id, ...owner, status: 'CONSUMED' },
        { $unset: { encrypted: '' } },
      );
    }
  }

  async fresh(row: CloudRow, secret: CloudSecrets): Promise<CloudSecrets> {
    let oauth = secret.oauth;
    if (!oauth?.tokens || !oauth.expiresAt || oauth.expiresAt > Date.now() + 30_000) return secret;
    if (!oauth.tokens.refresh_token || !oauth.client || !oauth.discovery)
      throw new CloudError('CLOUD_AUTHORIZATION_REQUIRED', 401);
    const lock = randomUUID();
    const filter = {
      _id: row._id,
      tenantId: row.tenantId,
      userId: row.userId,
      configRevision: row.configRevision,
      credentialRevision: row.credentialRevision,
    };
    const acquired = await this.models.connections
      .findOneAndUpdate(
        {
          ...filter,
          $or: [{ oauthLockUntil: { $lt: new Date() } }, { oauthLockUntil: { $exists: false } }],
        },
        { $set: { oauthLock: lock, oauthLockUntil: new Date(Date.now() + 40_000) } },
      )
      .select('+secrets');
    if (!acquired) throw new CloudError('CLOUD_AUTH_REFRESH_BUSY', 409);
    try {
      const latest = JSON.parse(await decryptV2(acquired.secrets)) as CloudSecrets;
      if (latest.oauth?.expiresAt && latest.oauth.expiresAt > Date.now() + 30_000) return latest;
      if (!latest.oauth?.tokens?.refresh_token || !latest.oauth.client || !latest.oauth.discovery)
        throw new CloudError('CLOUD_AUTHORIZATION_REQUIRED', 401);
      secret = latest;
      oauth = latest.oauth;
      if (!oauth.discovery || !oauth.client || !oauth.tokens?.refresh_token)
        throw new CloudError('CLOUD_AUTHORIZATION_REQUIRED', 401);
      const tokens = await refreshAuthorization(oauth.discovery.authorizationServerUrl, {
        metadata: oauth.discovery.authorizationServerMetadata,
        clientInformation: oauth.client,
        refreshToken: oauth.tokens.refresh_token,
        resource: oauth.discovery.resourceMetadata?.resource
          ? new URL(oauth.discovery.resourceMetadata.resource)
          : undefined,
        fetchFn: (input, init) =>
          cloudFetch(input, {
            ...init,
            signal: AbortSignal.any([
              AbortSignal.timeout(20_000),
              ...(init?.signal ? [init.signal] : []),
            ]),
          }),
      });
      secret.oauth = {
        ...oauth,
        tokens: { ...tokens, refresh_token: tokens.refresh_token ?? oauth.tokens?.refresh_token },
        expiresAt: tokens.expires_in == null ? undefined : Date.now() + tokens.expires_in * 1000,
      };
      const updated = await this.models.connections.updateOne(
        { ...filter, oauthLock: lock },
        {
          $set: { secrets: await encryptV2(JSON.stringify(secret)) },
          $unset: { oauthLock: '', oauthLockUntil: '' },
        },
      );
      if (!updated.modifiedCount) throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
      return secret;
    } finally {
      await this.models.connections.updateOne(
        { ...filter, oauthLock: lock },
        { $unset: { oauthLock: '', oauthLockUntil: '' } },
      );
    }
  }
}
