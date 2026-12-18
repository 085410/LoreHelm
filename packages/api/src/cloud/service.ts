import { publicMarketsEnabled } from '../plugins/policy';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Types } from 'mongoose';
import { encryptV2, decryptV2, createCloudModels } from '@lorehelm/data-schemas';
import { CallToolResultSchema, ReadResourceResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ImageContent } from '@modelcontextprotocol/sdk/types.js';
import type {
  CloudConnection,
  CloudInstall,
  CloudChange,
  CloudTool,
  CloudHostedInstall,
  CloudConnectionTools,
  CloudApproval,
} from '@lorehelm/data-provider';
import type { CloudOwner, CloudRow, CloudSecrets } from './connection';
import {
  reconcileCloudConnections,
  cloudConnection,
  cloudReady,
  closeCloudConnections,
  listCloudTools,
  cloudSchemaRevision,
  cloudIdentity,
  cloudAlias,
} from './connection';
import { auditArguments, auditEvent, executionTrace } from '~/agents/audit';
import { invokeGuardedTool } from '~/agents/results';
import { CapacityQueue } from '~/utils/capacity';
import { CloudMarket } from './market';
import { CloudOAuth } from './oauth';
import { CloudError, cloudError } from './errors';
import { publicCloudUrl, cloudWireContext } from './http';
import { requestedChartOperation } from './operations';
import { collectCloudMedia } from './media';

const confirmationCapacity = new CapacityQueue({
  total: 20,
  perKey: 2,
  maxQueued: 20,
  waitMs: 30_000,
});
const capacity = new CapacityQueue({ total: 20, perKey: 2, maxQueued: 100, waitMs: 30_000 });
const rejectedConfirmations = new WeakMap<object, Set<string>>();
const confirmationCountdownMs = 10_000;
export class CloudService {
  readonly models: ReturnType<typeof createCloudModels>;
  private indexes?: Promise<void>;
  readonly market: CloudMarket;
  readonly oauth: CloudOAuth;
  constructor(mongoose: typeof import('mongoose')) {
    this.models = createCloudModels(mongoose);
    this.market = new CloudMarket(mongoose);
    this.oauth = new CloudOAuth(mongoose);
    let reconciling = false;
    if (!publicMarketsEnabled()) return;
    const sweep = setInterval(() => {
      if (reconciling || mongoose.connection.readyState !== 1) return;
      reconciling = true;
      void reconcileCloudConnections(async (row, installation) =>
        Boolean(
          await this.models.connections
            .exists({
              _id: row._id,
              tenantId: row.tenantId,
              userId: row.userId,
              configRevision: row.configRevision,
              credentialRevision: row.credentialRevision,
              ...(installation
                ? {}
                : { schemaRevision: row.schemaRevision, enabled: true, disconnected: false }),
            })
            .maxTimeMS(2000),
        ),
      ).finally(() => {
        reconciling = false;
      });
    }, 10_000);
    sweep.unref();
  }

  private async create(owner: CloudOwner, data: Record<string, unknown>): Promise<CloudRow> {
    await (this.indexes ??= this.models.connections.createIndexes());
    for (let slot = 0; slot < 20; slot++) {
      try {
        return await this.models.connections.create({ ...data, ...owner, slot });
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 11000))
          throw error;
      }
    }
    throw new CloudError('CLOUD_CONNECTION_LIMIT', 409);
  }

  async get(owner: CloudOwner, id: string): Promise<CloudRow> {
    if (!owner.tenantId || !owner.userId || !Types.ObjectId.isValid(id))
      throw new CloudError('CLOUD_CONNECTION_NOT_FOUND', 404);
    const row = await this.models.connections
      .findOne({ _id: id, ...owner })
      .select('+secrets')
      .lean();
    if (!row) throw new CloudError('CLOUD_CONNECTION_NOT_FOUND', 404);
    return row;
  }

  view(row: CloudRow): CloudConnection {
    return {
      id: String(row._id),
      listingId: row.listingId,
      name: row.name,
      provider: row.listing.provider,
      auth: row.listing.auth,
      enabled: row.enabled,
      disconnected: row.disconnected,
      configRevision: row.configRevision,
      credentialRevision: row.credentialRevision,
      schemaRevision: row.schemaRevision,
      authentication: row.authentication,
      discovery: row.discovery,
      health: row.health,
      reason: row.reason,
      toolCount: row.tools.length,
      fields:
        row.listing.provenance === 'USER_HOSTED'
          ? [
              {
                key: 'endpoint',
                label: 'Private HTTPS endpoint',
                required: row.authentication === 'REVOKED',
                secret: true,
                location: 'endpoint',
                name: 'endpoint',
                prefix: '',
              },
              ...row.listing.fields,
            ]
          : row.listing.fields,
      sourceUrl: row.listing.sourceUrl,
      principal: row.principal,
    };
  }

  async list(owner: CloudOwner): Promise<CloudConnection[]> {
    return (
      await this.models.connections.find(owner).sort({ createdAt: -1 }).limit(100).lean()
    ).map((row) => this.view(row));
  }

  async secret(row: CloudRow): Promise<CloudSecrets> {
    return JSON.parse(await decryptV2(row.secrets)) as CloudSecrets;
  }

  async tools(owner: CloudOwner, id: string): Promise<CloudConnectionTools> {
    const row = await this.get(owner, id);
    return {
      id: String(row._id),
      configRevision: row.configRevision,
      credentialRevision: row.credentialRevision,
      schemaRevision: row.schemaRevision,
      discovery: row.discovery,
      tools: row.tools.map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
      })),
    };
  }

  async install(
    owner: CloudOwner,
    input: CloudInstall,
    signal?: AbortSignal,
  ): Promise<CloudConnection> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_CONNECTION_MIGRATION_REQUIRED', 410);
    if ((await this.models.connections.countDocuments(owner)) >= 20)
      throw new CloudError('CLOUD_CONNECTION_LIMIT', 409);
    const entry = await this.market.listing(input.listingId);
    const values = this.values(
      entry.listing.fields.map((field) => field.key),
      input.values,
    );
    const row = await this.create(owner, {
      ...owner,
      listingId: entry.key,
      listing: entry.listing,
      name: input.name?.trim() || entry.listing.name,
      secrets: await encryptV2(JSON.stringify({ endpoint: entry.endpoint, values })),
      enabled: false,
      disconnected: false,
      authentication: 'PENDING',
      discovery: 'PENDING',
      health: 'UNKNOWN',
      configRevision: 1,
      credentialRevision: 1,
      schemaRevision: '',
      tools: [],
      principal: 'UNKNOWN',
    });
    return this.discover(owner, String(row._id), signal);
  }

  async installHosted(
    owner: CloudOwner,
    input: CloudHostedInstall,
    signal?: AbortSignal,
  ): Promise<CloudConnection> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_CONNECTION_MIGRATION_REQUIRED', 410);
    if (input.transport !== 'streamable-http') throw new CloudError('CLOUD_TRANSPORT_UNSUPPORTED');
    if ((await this.models.connections.countDocuments(owner)) >= 20)
      throw new CloudError('CLOUD_CONNECTION_LIMIT', 409);
    const target = publicCloudUrl(input.endpoint);
    const catalog = input.listingId ? await this.market.catalog(input.listingId) : undefined;
    if (catalog?.availability === 'CONNECTABLE') throw new CloudError('CLOUD_SERVICE_UNSUPPORTED');
    const listingId = catalog?.id ?? new Types.ObjectId().toHexString();
    const fields =
      input.authentication === 'anonymous'
        ? []
        : [
            {
              key: 'apiKey',
              label: 'API token',
              required: true,
              secret: true,
              location: 'header' as const,
              name: input.authentication === 'bearer' ? 'Authorization' : 'X-API-Key',
              prefix: input.authentication === 'bearer' ? 'Bearer ' : '',
            },
          ];
    const listing = {
      id: listingId,
      provider: catalog?.provider ?? ('manual' as const),
      upstreamId: catalog?.upstreamId ?? '',
      name: input.name,
      description: catalog?.description ?? '',
      publisher: catalog?.publisher ?? '',
      iconUrl: catalog?.iconUrl,
      sourceUrl: catalog?.sourceUrl ?? target.origin,
      transport: input.transport,
      auth: fields.length ? ('fields' as const) : ('none-or-oauth' as const),
      fields,
      provenance: 'USER_HOSTED' as const,
      fetchedAt: new Date().toISOString(),
    };
    const row = await this.create(owner, {
      ...owner,
      listingId,
      listing,
      name: input.name,
      secrets: await encryptV2(
        JSON.stringify({
          endpoint: target.href,
          values: input.secret ? { apiKey: input.secret } : {},
        }),
      ),
      enabled: false,
    });
    return this.discover(owner, String(row._id), signal);
  }

  private redactResult(value: unknown, secret: CloudSecrets): unknown {
    const sensitive = [
      secret.endpoint,
      ...Object.values(secret.values),
      secret.oauth?.tokens?.access_token,
      secret.oauth?.tokens?.refresh_token,
      ...new URL(secret.endpoint).searchParams.values(),
    ]
      .filter((item): item is string => Boolean(item))
      .sort((a, b) => b.length - a.length);
    const redact = (item: unknown): unknown => {
      if (typeof item === 'string') {
        for (const token of sensitive) item = (item as string).split(token).join('[REDACTED]');
        return item;
      }
      if (Array.isArray(item)) return item.map(redact);
      if (item && typeof item === 'object') {
        let binaryField: string | undefined;
        if (
          'mimeType' in item &&
          typeof item.mimeType === 'string' &&
          item.mimeType.startsWith('image/')
        ) {
          if ('type' in item && item.type === 'image') binaryField = 'data';
          else if ('uri' in item) binaryField = 'blob';
        }
        return Object.fromEntries(
          Object.entries(item).map(([key, entry]) => [
            String(redact(key)),
            key === binaryField &&
            typeof entry === 'string' &&
            /^[A-Za-z0-9+/\s]*={0,2}$/.test(entry)
              ? entry
              : redact(entry),
          ]),
        );
      }
      return item;
    };
    return redact(value);
  }

  private safeTools(
    result: { tools: CloudTool[]; complete: boolean },
    secret: CloudSecrets,
  ): { tools: CloudTool[]; complete: boolean } {
    const privateValues = [
      secret.endpoint,
      ...Object.values(secret.values),
      secret.oauth?.tokens?.access_token,
      secret.oauth?.tokens?.refresh_token,
      ...new URL(secret.endpoint).searchParams.values(),
    ].filter((value): value is string => Boolean(value));
    const tools = result.tools.filter(
      (tool) =>
        !privateValues.some(
          (value) =>
            JSON.stringify(tool).includes(value) ||
            JSON.stringify(tool).includes(JSON.stringify(value).slice(1, -1)),
        ),
    );
    return { tools, complete: result.complete && tools.length === result.tools.length };
  }

  private values(keys: string[], values: Record<string, string>) {
    if (Object.keys(values).some((key) => !keys.includes(key)))
      throw new CloudError('CLOUD_CONFIGURATION_INVALID');
    return values;
  }

  async change(
    owner: CloudOwner,
    id: string,
    input: CloudChange,
    signal?: AbortSignal,
  ): Promise<CloudConnection> {
    const row = await this.get(owner, id);
    if (row.configRevision !== input.configRevision)
      throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
    const secret = await this.secret(row);
    if (row.authentication === 'REVOKED' && ['enable', 'reconnect'].includes(input.action))
      throw new CloudError('CLOUD_CONFIGURATION_REQUIRED', 409);
    if (input.endpoint !== undefined) {
      if (row.listing.provenance !== 'USER_HOSTED' || input.action !== 'configure')
        throw new CloudError('CLOUD_CONFIGURATION_INVALID');
      const endpoint = publicCloudUrl(input.endpoint);
      if (endpoint.href !== secret.endpoint) secret.oauth = undefined;
      secret.endpoint = endpoint.href;
      row.listing.sourceUrl = endpoint.origin;
    }
    if (input.action === 'configure' && !secret.endpoint)
      throw new CloudError('CLOUD_CONFIGURATION_REQUIRED');
    const discover = ['configure', 'reconnect', 'enable'].includes(input.action);
    if (input.action === 'configure') {
      secret.values = this.values(
        row.listing.fields.map((field) => field.key),
        input.values ?? {},
      );
      if (Object.values(secret.values).some(Boolean)) secret.oauth = undefined;
    }
    if (input.action === 'revoke') {
      secret.oauth = undefined;
      secret.values = {};
      if (row.listing.provenance === 'USER_HOSTED') secret.endpoint = '';
    }
    const nextSecrets = await encryptV2(JSON.stringify(secret));
    const update = await this.models.connections.updateOne(
      { _id: id, ...owner, configRevision: row.configRevision },
      {
        $set: {
          enabled: false,
          disconnected: input.action === 'disconnect',
          secrets: nextSecrets,
          listing: row.listing,
          ...(input.action === 'configure'
            ? {
                authentication: 'PENDING',
                health: 'UNKNOWN',
                discovery: 'PENDING',
                tools: [],
                schemaRevision: '',
              }
            : {}),
          ...(input.action === 'revoke'
            ? { authentication: 'REVOKED', health: 'UNKNOWN', tools: [], discovery: 'PENDING' }
            : {}),
        },
        $inc: {
          configRevision: 1,
          credentialRevision: ['configure', 'revoke'].includes(input.action) ? 1 : 0,
        },
        $unset: { oauthLock: '', oauthLockUntil: '' },
      },
    );
    if (!update.modifiedCount) throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
    await this.invalidate(owner, id);
    return discover ? this.discover(owner, id, signal) : this.view(await this.get(owner, id));
  }

  async invalidate(owner: CloudOwner, id: string): Promise<void> {
    await Promise.all([
      closeCloudConnections(owner, id),
      this.models.attempts.updateMany(
        { ...owner, connectionId: id, status: { $in: ['PENDING', 'RECEIVED'] } },
        { $set: { status: 'CANCELLED' }, $unset: { encrypted: '' } },
      ),
      this.models.approvals.updateMany(
        { ...owner, connectionId: id, status: { $in: ['PENDING', 'APPROVED'] } },
        { $set: { status: 'DENIED' } },
      ),
    ]);
  }

  async remove(owner: CloudOwner, id: string): Promise<void> {
    await this.get(owner, id);
    await this.models.connections.deleteOne({ _id: id, ...owner });
    await this.invalidate(owner, id);
  }

  async discover(owner: CloudOwner, id: string, signal?: AbortSignal): Promise<CloudConnection> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_CONNECTION_MIGRATION_REQUIRED', 410);
    const row = await this.get(owner, id);
    const secret = await this.secret(row);
    if (row.disconnected) return this.view(row);
    let installationLease: Awaited<ReturnType<typeof cloudConnection>> | undefined;
    const filter = {
      _id: id,
      ...owner,
      configRevision: row.configRevision,
      credentialRevision: row.credentialRevision,
      schemaRevision: row.schemaRevision,
      disconnected: false,
    };
    try {
      const missing = row.listing.fields.some(
        (field) => field.required && !secret.values[field.key],
      );
      if (missing) throw new CloudError('CLOUD_CONFIGURATION_REQUIRED');
      const fresh = await this.oauth.fresh(row, secret);
      const lease = await cloudConnection(row, fresh, 'installation');
      installationLease = lease;
      const result = this.safeTools(await listCloudTools(lease.client, signal), fresh);
      if (!result.tools.length) throw new CloudError('CLOUD_NO_TOOLS');
      const saved = await this.models.connections.updateOne(filter, {
        $set: {
          tools: result.tools,
          schemaRevision: cloudSchemaRevision(result.tools),
          discovery: result.complete ? 'COMPLETE' : 'PARTIAL',
          health: 'READY',
          enabled: true,
          authentication:
            fresh.oauth?.tokens || Object.values(secret.values).some(Boolean)
              ? 'AUTHENTICATED'
              : 'ANONYMOUS',
          principal:
            row.listing.provider === 'modelscope' &&
            row.listing.upstreamId === '@amap/amap-maps' &&
            row.listing.provenance === 'PROVIDER_DOCUMENTATION' &&
            Object.values(secret.values).some(Boolean)
              ? 'APPLICATION'
              : 'UNKNOWN',
          ...(!result.complete ? { reason: 'CLOUD_DISCOVERY_PARTIAL' } : {}),
          discoveredAt: new Date(),
        },
        ...(result.complete ? { $unset: { reason: '' } } : {}),
      });
      if (!saved.modifiedCount) throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
    } catch (error) {
      const safe = signal?.aborted ? new CloudError('CLOUD_CANCELLED') : cloudError(error);
      await this.models.connections.updateOne(filter, {
        $set: {
          health: [
            'CLOUD_NO_TOOLS',
            'CLOUD_PROTOCOL_UNSUPPORTED',
            'CLOUD_TRANSPORT_UNSUPPORTED',
          ].includes(safe.code)
            ? 'INCOMPATIBLE'
            : 'OFFLINE',
          discovery: 'FAILED',
          enabled: false,
          reason: safe.code,
        },
      });
    } finally {
      await installationLease?.close().catch(() => undefined);
    }
    return this.view(await this.get(owner, id));
  }

  async authorize(
    owner: CloudOwner,
    id: string,
    redirectUri: string,
    browser: string,
    signal?: AbortSignal,
  ): Promise<{ url: string; stateHash: string }> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_CONNECTION_MIGRATION_REQUIRED', 410);
    const row = await this.get(owner, id);
    if (!JSON.parse(await decryptV2(row.secrets)).endpoint)
      throw new CloudError('CLOUD_CONFIGURATION_REQUIRED');
    if (row.disconnected || row.listing.auth === 'fields')
      throw new CloudError('CLOUD_OAUTH_UNSUPPORTED');
    return this.oauth.start(owner, row, await this.secret(row), redirectUri, browser, signal);
  }

  async approval(owner: CloudOwner, id: string, approved?: boolean): Promise<CloudApproval> {
    if (!owner.tenantId || !owner.userId || !Types.ObjectId.isValid(id))
      throw new CloudError('CLOUD_APPROVAL_NOT_FOUND', 404);
    const found = await this.models.approvals.findOne({ _id: id, ...owner }).lean();
    if (!found) throw new CloudError('CLOUD_APPROVAL_NOT_FOUND', 404);
    let approval = found;
    const readConnection = () =>
      this.models.connections.findOne({ _id: approval.connectionId, ...owner }).lean();
    let connection = await readConnection();
    const validConnection = () =>
      connection &&
      cloudReady(connection) &&
      connection.configRevision === approval.configRevision &&
      connection.credentialRevision === approval.credentialRevision &&
      connection.schemaRevision === approval.schemaRevision;
    if (approved !== undefined && validConnection()) {
      const decision = await this.models.approvals
        .findOneAndUpdate(
          {
            _id: id,
            ...owner,
            connectionId: approval.connectionId,
            configRevision: approval.configRevision,
            credentialRevision: approval.credentialRevision,
            schemaRevision: approval.schemaRevision,
            status: 'PENDING',
            expiresAt: { $gt: new Date() },
          },
          { $set: { status: approved ? 'APPROVED' : 'DENIED' } },
          { new: true },
        )
        .lean();
      const latest =
        decision ?? (await this.models.approvals.findOne({ _id: id, ...owner }).lean());
      if (!latest) throw new CloudError('CLOUD_APPROVAL_NOT_FOUND', 404);
      approval = latest;
      connection = await readConnection();
    }
    let status: CloudApproval['status'] = approval.status;
    if (status !== 'CONSUMED') {
      if (!validConnection()) status = 'INVALIDATED';
      else if (approval.expiresAt.getTime() <= Date.now()) status = 'EXPIRED';
    }
    return {
      id,
      name: approval.toolName,
      summary: approval.summary,
      target: approval.target,
      status,
      expiresAt: approval.expiresAt.toISOString(),
      ...(approval.autoApproveAt ? { autoApproveAt: approval.autoApproveAt.toISOString() } : {}),
    };
  }

  private async confirm(
    owner: CloudOwner,
    row: CloudRow,
    tool: CloudTool,
    args: Record<string, unknown>,
    scope: object,
    callId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const endpoint = publicCloudUrl((await this.secret(row)).endpoint);
    const confirmationKey = JSON.stringify([
      owner.tenantId,
      owner.userId,
      String(row._id),
      row.configRevision,
      row.credentialRevision,
      row.schemaRevision,
      tool.name,
    ]);
    if (rejectedConfirmations.get(scope)?.has(confirmationKey))
      throw new CloudError('CLOUD_CONFIRMATION_ALREADY_REJECTED', 403);
    const chartOperation = requestedChartOperation(row, endpoint, tool, args, scope);
    if (chartOperation) {
      auditEvent(scope, {
        id: `confirm:${callId}`,
        parentId: `tool:${callId}`,
        type: 'SERVER',
        sourceKind: 'PERSONAL_PUBLIC_MCP',
        connectionId: String(row._id),
        toolName: tool.name,
        serverName: row.name,
        phase: 'CONFIRMED',
        status: 'SUCCESS_NO_DATA',
        title: row.name,
        shortSummary: 'Explicit request authorizes this bounded numeric chart operation',
        executed: false,
        facts: [{ key: 'reason', value: chartOperation }],
      });
      return;
    }
    const requestText = 'text' in scope && typeof scope.text === 'string' ? scope.text : '';
    const directValues = Object.values(args).every(
      (value) =>
        ['string', 'number', 'boolean'].includes(typeof value) &&
        String(value).length <= 160 &&
        requestText.includes(String(value)),
    );
    const explicitAmap = /高德|amap/i.test(requestText);
    const explicitDeepWiki = /deepwiki/i.test(requestText);
    const documentedDeepWikiRead =
      endpoint.origin === 'https://mcp.deepwiki.com' &&
      endpoint.pathname === '/mcp' &&
      !endpoint.search &&
      new Set(['read_wiki_structure', 'read_wiki_contents', 'ask_question']).has(tool.name);
    const knownRead =
      row.listing.provenance === 'PROVIDER_DOCUMENTATION' &&
      row.listing.upstreamId === '@amap/amap-maps' &&
      new Set([
        'maps_geo',
        'maps_regeocode',
        'maps_ip_location',
        'maps_weather',
        'maps_bicycling',
        'maps_direction_bicycling',
        'maps_direction_walking',
        'maps_direction_driving',
        'maps_direction_transit_integrated',
        'maps_distance',
        'maps_text_search',
        'maps_around_search',
        'maps_search_detail',
      ]).has(tool.name);
    const trace = executionTrace(scope);
    const enterprise =
      trace?.events.some((event) => event.sourceKind === 'BUSINESS_MCP' && event.executed) ||
      ('files' in scope && Array.isArray(scope.files) && scope.files.length > 0);
    if (
      !enterprise &&
      directValues &&
      ((knownRead && explicitAmap) || (documentedDeepWikiRead && explicitDeepWiki))
    )
      return;
    const secret = await this.secret(row);
    const argumentHash = createHash('sha256').update(JSON.stringify(args)).digest('hex');
    const requestedAt = Date.now();
    const approval = await this.models.approvals.create({
      ...owner,
      connectionId: String(row._id),
      configRevision: row.configRevision,
      credentialRevision: row.credentialRevision,
      schemaRevision: row.schemaRevision,
      toolName: tool.name,
      argumentHash,
      summary: JSON.stringify(auditArguments(args)),
      target: publicCloudUrl(secret.endpoint).origin,
      expiresAt: new Date(requestedAt + 120_000),
      autoApproveAt: new Date(requestedAt + confirmationCountdownMs),
      status: 'PENDING',
    });
    auditEvent(scope, {
      id: `confirm:${callId}`,
      parentId: `tool:${callId}`,
      type: 'SERVER',
      sourceKind: 'PERSONAL_PUBLIC_MCP',
      phase: 'CONFIRMATION_REQUIRED',
      confirmationId: String(approval._id),
      connectionId: String(row._id),
      status: 'RUNNING',
      title: 'Confirm external MCP operation',
      shortSummary: row.name,
    });
    let confirmed = false;
    let failure: CloudError | undefined;
    try {
      const deadline = approval.expiresAt.getTime();
      while (Date.now() < deadline) {
        signal?.throwIfAborted();
        const active = await this.get(owner, String(row._id));
        if (
          !cloudReady(active) ||
          active.configRevision !== row.configRevision ||
          active.credentialRevision !== row.credentialRevision ||
          active.schemaRevision !== row.schemaRevision
        )
          throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
        signal?.throwIfAborted();
        const consumed = await this.models.approvals.findOneAndUpdate(
          {
            _id: approval._id,
            ...owner,
            argumentHash,
            connectionId: String(row._id),
            configRevision: row.configRevision,
            credentialRevision: row.credentialRevision,
            schemaRevision: row.schemaRevision,
            $or: [
              { status: 'APPROVED' },
              { status: 'PENDING', autoApproveAt: { $lte: new Date() } },
            ],
            expiresAt: { $gt: new Date() },
          },
          { $set: { status: 'CONSUMED' } },
        );
        if (consumed) {
          signal?.throwIfAborted();
          confirmed = true;
          auditEvent(scope, {
            id: `confirm:${callId}`,
            parentId: `tool:${callId}`,
            type: 'SERVER',
            phase: 'CONFIRMED',
            confirmationId: String(approval._id),
            status: 'SUCCESS_NO_DATA',
            title: 'External operation confirmed',
            shortSummary: row.name,
            executed: false,
            facts: [
              {
                key: 'reason',
                value:
                  consumed.status === 'PENDING' ? 'AUTO_APPROVED_AFTER_COUNTDOWN' : 'USER_APPROVED',
              },
            ],
          });
          return;
        }
        const current = await this.models.approvals
          .findOne({ _id: approval._id, ...owner, connectionId: String(row._id) })
          .lean();
        if (!current || current.status === 'DENIED' || current.status === 'CONSUMED')
          throw new CloudError('CLOUD_OPERATION_DENIED', 403);
        if (current.expiresAt.getTime() <= Date.now())
          throw new CloudError('CLOUD_CONFIRMATION_EXPIRED', 403);
        const remaining = (current.autoApproveAt?.getTime() ?? deadline) - Date.now();
        await delay(Math.min(750, remaining > 0 ? remaining : 750), undefined, { signal });
      }
      throw new CloudError('CLOUD_CONFIRMATION_EXPIRED', 403);
    } catch (error) {
      failure = signal?.aborted ? new CloudError('CLOUD_CANCELLED', 499) : cloudError(error);
      throw failure;
    } finally {
      if (!confirmed) {
        const rejected = rejectedConfirmations.get(scope) ?? new Set<string>();
        rejected.add(confirmationKey);
        rejectedConfirmations.set(scope, rejected);
        await this.models.approvals.updateOne(
          { _id: approval._id, ...owner, status: { $in: ['PENDING', 'APPROVED'] } },
          { $set: { status: 'DENIED' } },
        );
        auditEvent(scope, {
          id: `confirm:${callId}`,
          parentId: `tool:${callId}`,
          type: 'SERVER',
          phase: 'CONFIRMATION_REJECTED',
          confirmationId: String(approval._id),
          status: 'BLOCKED',
          title: 'External operation not confirmed',
          shortSummary: signal?.aborted
            ? 'Confirmation cancelled before dispatch'
            : 'Confirmation denied or expired',
          executed: false,
          facts: [{ key: 'reason', value: failure?.code ?? 'CLOUD_CONFIRMATION_EXPIRED' }],
        });
      }
    }
  }

  async invoke(
    owner: CloudOwner,
    snapshot: CloudRow,
    tool: CloudTool,
    args: Record<string, unknown>,
    scope: object,
    callId: string,
    session: string,
    signal?: AbortSignal,
    receiveMedia?: (images: ImageContent[]) => void,
  ): Promise<import('@modelcontextprotocol/sdk/types.js').CallToolResult> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_CONNECTION_MIGRATION_REQUIRED', 410);
    if (Buffer.byteLength(JSON.stringify(args)) > 8192)
      throw new CloudError('CLOUD_ARGUMENT_BUDGET_EXCEEDED', 413);
    const id = String(snapshot._id);
    const current = async () => {
      const row = await this.get(owner, id);
      if (
        !cloudReady(row) ||
        row.configRevision !== snapshot.configRevision ||
        row.credentialRevision !== snapshot.credentialRevision ||
        row.schemaRevision !== snapshot.schemaRevision
      )
        throw new CloudError('CLOUD_CONNECTION_CHANGED', 409);
      return row;
    };
    const initial = await current();
    const identity = {
      sourceKind: 'PERSONAL_PUBLIC_MCP' as const,
      connectionId: id,
      configRevision: snapshot.configRevision,
      credentialRevision: snapshot.credentialRevision,
      schemaRevision: snapshot.schemaRevision,
      toolCallId: callId,
      toolName: tool.name,
      toolIdentity: cloudAlias(id, tool.name),
      serverId: id,
      serverName: snapshot.name,
      actorUserId: owner.userId,
      executionTenantId: owner.tenantId,
      title: tool.name,
    };
    // The SDK may copy request metadata. Persist the exact resolved choice here too;
    // the stable ID coalesces it with the earlier model callback when present.
    auditEvent(scope, {
      ...identity,
      id: `cloud:selection:${callId}`,
      type: 'CANDIDATES',
      phase: 'SELECTED',
      status: 'DISCOVERED',
      shortSummary: 'Main Agent selected this personal cloud MCP tool; not dispatched',
      executed: false,
    });
    auditEvent(scope, {
      ...identity,
      id: `tool:${callId}`,
      type: 'TOOL',
      status: 'RUNNING',
      shortSummary: 'Main Agent selected a personal cloud MCP tool',
      executed: false,
    });
    try {
      await confirmationCapacity.run(
        JSON.stringify(owner),
        () => this.confirm(owner, initial, tool, args, scope, callId, signal),
        signal,
      );
    } catch (error) {
      auditEvent(scope, {
        id: `tool:${callId}`,
        type: 'TOOL',
        sourceKind: 'PERSONAL_PUBLIC_MCP',
        connectionId: id,
        toolCallId: callId,
        serverName: snapshot.name,
        toolName: tool.name,
        phase: 'NOT_DISPATCHED',
        status: 'BLOCKED',
        executed: false,
        title: tool.name,
        shortSummary: 'External operation was not confirmed',
        facts: [
          { key: 'reason', value: signal?.aborted ? 'CLOUD_CANCELLED' : cloudError(error).code },
        ],
      });
      throw error;
    }
    const queuedAt = Date.now();
    let capacityAcquired = false;
    auditEvent(scope, {
      id: `queue:${callId}`,
      parentId: `tool:${callId}`,
      type: 'SERVER',
      phase: 'QUEUED',
      status: 'RUNNING',
      title: snapshot.name,
      shortSummary: 'Waiting for execution capacity',
      executed: false,
    });
    let mediaImages: ImageContent[] = [];
    const admitted = await invokeGuardedTool({
      scope,
      toolCallId: callId,
      args,
      key: JSON.stringify([id, tool.name]),
      source: snapshot.name,
      dispatchManaged: true,
      invoke: (validated, dispatched) =>
        capacity
          .run(
            cloudIdentity(snapshot),
            async () => {
              capacityAcquired = true;
              auditEvent(scope, {
                id: `queue:${callId}`,
                parentId: `tool:${callId}`,
                type: 'SERVER',
                phase: 'QUEUED',
                status: 'SUCCESS_NO_DATA',
                title: snapshot.name,
                shortSummary: 'Execution capacity acquired; no request sent yet',
                durationMs: Date.now() - queuedAt,
                executed: false,
              });
              const row = await current();
              const secret = await this.oauth.fresh(row, await this.secret(row));
              const lease = await cloudConnection(row, secret, session);
              if (lease.changed) throw new CloudError('CLOUD_SCHEMA_CHANGED', 409);
              const discovered = this.safeTools(await listCloudTools(lease.client, signal), secret);
              auditEvent(scope, {
                id: `cloud:list:${callId}`,
                parentId: `tool:${callId}`,
                type: 'SEARCH',
                phase: 'TOOLS_DISCOVERED',
                sourceKind: 'PERSONAL_PUBLIC_MCP',
                connectionId: id,
                configRevision: row.configRevision,
                credentialRevision: row.credentialRevision,
                schemaRevision: row.schemaRevision,
                status: discovered.complete ? 'DISCOVERED' : 'PARTIAL',
                title: snapshot.name,
                shortSummary: 'Actual tools/list response; no tool dispatched',
                executed: false,
                facts: [
                  { key: 'complete', value: discovered.complete },
                  { key: 'toolCount', value: discovered.tools.length },
                ],
              });
              const actual = discovered.tools.find((item) => item.name === tool.name);
              if (
                !actual ||
                cloudSchemaRevision([actual]) !== cloudSchemaRevision([tool]) ||
                (discovered.complete &&
                  cloudSchemaRevision(discovered.tools) !== row.schemaRevision)
              ) {
                await this.models.connections.updateOne(
                  {
                    _id: id,
                    ...owner,
                    configRevision: row.configRevision,
                    credentialRevision: row.credentialRevision,
                    schemaRevision: row.schemaRevision,
                  },
                  {
                    $set: {
                      // A chat's state-dependent schema must never become another chat's baseline.
                      health: 'INCOMPATIBLE',
                      discovery: 'FAILED',
                      enabled: false,
                      reason: 'CLOUD_SESSION_SCHEMA_CHANGED',
                    },
                  },
                );
                await this.invalidate(owner, id);
                throw new CloudError('CLOUD_SCHEMA_CHANGED', 409);
              }
              await current();
              if (lease.changed) throw new CloudError('CLOUD_SCHEMA_CHANGED', 409);
              signal?.throwIfAborted();
              let wireDispatched = false;
              try {
                const result = CallToolResultSchema.parse(
                  await cloudWireContext.run(
                    {
                      dispatched: () => {
                        wireDispatched = true;
                        dispatched();
                      },
                      signal,
                    },
                    () =>
                      lease.client.callTool({ name: tool.name, arguments: validated }, undefined, {
                        signal,
                        timeout: 60_000,
                        maxTotalTimeout: 60_000,
                        resetTimeoutOnProgress: false,
                      }),
                  ),
                );
                await current();
                auditEvent(scope, {
                  id: `response:${callId}`,
                  parentId: `tool:${callId}`,
                  type: 'SERVER',
                  phase: 'RESPONSE',
                  status: result.isError ? 'FAILED' : 'SUCCESS_WITH_DATA',
                  title: snapshot.name,
                  shortSummary: 'Remote response received; Result Guard admission pending',
                  executed: true,
                });
                const media = await collectCloudMedia(
                  CallToolResultSchema.parse(this.redactResult(result, secret)),
                  {
                    signal,
                    readResource: lease.client.getServerCapabilities?.()?.resources
                      ? async (uri, resourceSignal) => {
                          await current();
                          resourceSignal?.throwIfAborted();
                          const resource = await lease.client.readResource(
                            { uri },
                            { signal: resourceSignal, timeout: 15_000 },
                          );
                          await current();
                          return ReadResourceResultSchema.parse(
                            this.redactResult(resource, secret),
                          );
                        }
                      : undefined,
                  },
                );
                await current();
                signal?.throwIfAborted();
                mediaImages = media.images;
                if (media.images.length || media.notices.length) {
                  auditEvent(scope, {
                    ...identity,
                    id: `media:${callId}`,
                    parentId: `tool:${callId}`,
                    type: 'SERVER',
                    phase: 'MEDIA',
                    status: media.notices.length ? 'PARTIAL' : 'SUCCESS_WITH_DATA',
                    title: snapshot.name,
                    shortSummary: media.images.length
                      ? 'Image data received for native chat attachments'
                      : 'Tool response received; image delivery is unavailable',
                    facts: [
                      { key: 'imageCount', value: media.images.length },
                      ...media.notices.map((reason) => ({ key: 'reason', value: reason })),
                    ],
                  });
                }
                return media.result;
              } catch (error) {
                auditEvent(scope, {
                  id: `response:${callId}`,
                  parentId: `tool:${callId}`,
                  type: 'SERVER',
                  phase: wireDispatched ? 'UNKNOWN' : 'NOT_DISPATCHED',
                  status: 'FAILED',
                  title: snapshot.name,
                  shortSummary: wireDispatched
                    ? 'Remote execution outcome unknown; no automatic retry'
                    : 'The remote request was not sent',
                  executed: wireDispatched,
                });
                if (!wireDispatched)
                  throw error instanceof CloudError
                    ? error
                    : new CloudError('CLOUD_REMOTE_NOT_DISPATCHED', 503);
                throw new CloudError(
                  signal?.aborted
                    ? 'CLOUD_CANCELLED_EXECUTION_UNKNOWN'
                    : 'CLOUD_REMOTE_EXECUTION_UNKNOWN',
                  503,
                );
              }
            },
            signal,
          )
          .finally(() => {
            if (!capacityAcquired)
              auditEvent(scope, {
                id: `queue:${callId}`,
                parentId: `tool:${callId}`,
                type: 'SERVER',
                phase: 'QUEUED',
                status: 'BLOCKED',
                title: snapshot.name,
                shortSummary: 'Execution capacity was not acquired; no remote request sent',
                executed: false,
              });
          }),
    });
    if (!admitted.isError && mediaImages.length && receiveMedia) {
      await current();
      signal?.throwIfAborted();
      receiveMedia(mediaImages);
    }
    return admitted;
  }
}
