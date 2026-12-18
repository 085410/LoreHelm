import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { DEFAULT_INTEGRATION_TIMEZONE, readResultTables } from '@lorehelm/data-provider';
import { tenantStorage, createIntegrationModels, getTenantId } from '@lorehelm/data-schemas';
import type {
  IntegrationChannelRecord,
  IntegrationSessionRecord,
  IntegrationRunRecord,
  IAgent,
  IUser,
  IMessage,
  ConversationMethods,
  MessageMethods,
} from '@lorehelm/data-schemas';
import type {
  IntegrationChannel,
  IntegrationAgentOption,
  IntegrationChannelInput,
  IntegrationOverview,
  IntegrationCredential,
  IntegrationChatInput,
  IntegrationRun,
  IntegrationEvent,
  IntegrationSession,
  IntegrationSessionPage,
  IntegrationSessionDetail,
  IntegrationFile,
  ResultTablePage,
} from '@lorehelm/data-provider';
import type { Request } from 'express';
import type { NativeExecution } from './native';
import { persistFirstHistoryQuestion } from '../conversations/history';
import { visibleText, projectContent } from './content';
import { IntegrationError, integrationFailure } from './errors';
import { assertIntegrationSource, validateIntegrationAccess } from './access';
import { assertTraditional } from './agents';

type Owner = { tenantId: string; ownerUserId: string };
export type IntegrationIdentity = { channel: IntegrationChannelRecord; user: IUser };
export interface IntegrationDependencies {
  mongoose: typeof import('mongoose');
  authorize: (req: Request, agentId: string) => Promise<IAgent>;
  listEligibleAgents: (req: Request) => Promise<IntegrationAgentOption[]>;
  resolveUser: (channel: IntegrationChannelRecord) => Promise<IUser>;
  history: Pick<
    ConversationMethods,
    | 'getConvo'
    | 'saveConvo'
    | 'deleteConvos'
    | 'discardUnansweredConversation'
    | 'getIntegrationHistoryUsage'
  > &
    Pick<MessageMethods, 'saveMessage' | 'getMessages'>;
  execute: (input: NativeExecution) => Promise<IMessage>;
  files: (userId: string, message: IMessage, base: string) => Promise<IntegrationFile[]>;
  table: (
    userId: string,
    conversationId: string,
    messageId: string,
    id: string,
    offset: string,
  ) => Promise<ResultTablePage | null>;
  cancel: (conversationId: string, runId: string) => Promise<void>;
  timeoutMs?: number;
}

type IntegrationChannelAction = 'enable' | 'disable' | 'rotate' | 'publish';

export interface IntegrationService {
  models: ReturnType<typeof createIntegrationModels>;
  ready: Promise<void>;
  authenticate(req: Request, id: string): Promise<IntegrationIdentity>;
  scope(
    identity: IntegrationIdentity,
    externalUserId: string,
  ): Pick<IntegrationSessionRecord, 'tenantId' | 'channelId' | 'subject'>;
  assertActive(
    req: Request,
    identity: IntegrationIdentity,
    version?: number,
  ): Promise<{ agent: IAgent; user: IUser; timezone: string }>;
  start(
    req: Request,
    identity: IntegrationIdentity,
    input: IntegrationChatInput,
  ): Promise<IntegrationRun>;
  publicRun(run: IntegrationRunRecord): IntegrationRun;
  session(
    identity: IntegrationIdentity,
    externalUserId: string,
    id: string,
  ): Promise<IntegrationSessionRecord>;
  run(
    identity: IntegrationIdentity,
    externalUserId: string,
    id: string,
  ): Promise<IntegrationRunRecord>;
  list(req: Request, before?: string): Promise<IntegrationOverview>;
  listEligibleAgents(req: Request): Promise<IntegrationAgentOption[]>;
  create(req: Request, input: IntegrationChannelInput): Promise<IntegrationCredential>;
  configure(
    req: Request,
    id: string,
    input: IntegrationChannelInput,
  ): Promise<IntegrationCredential>;
  update(
    req: Request,
    id: string,
    action: IntegrationChannelAction,
  ): Promise<{ channel: IntegrationChannel; apiKey?: string }>;
  sessions(
    req: Request,
    id: string,
    before?: string,
    externalUserId?: string,
  ): Promise<IntegrationSessionPage>;
  deleteSession(req: Request, id: string, sessionId: string): Promise<void>;
  newSession(
    req: Request,
    identity: IntegrationIdentity,
    externalUserId: string,
    requestId: string,
    title: string,
  ): Promise<IntegrationSession>;
  externalSessions(
    identity: IntegrationIdentity,
    externalUserId: string,
    before?: string,
  ): Promise<IntegrationSessionPage>;
  deleteExternalSession(
    identity: IntegrationIdentity,
    externalUserId: string,
    id: string,
  ): Promise<void>;
  renameSession(
    identity: IntegrationIdentity,
    externalUserId: string,
    id: string,
    title: string,
  ): Promise<IntegrationSession>;
  events(
    identity: IntegrationIdentity,
    externalUserId: string,
    id: string,
    after: number,
  ): Promise<IntegrationEvent[]>;
  stop(identity: IntegrationIdentity, externalUserId: string, id: string): Promise<IntegrationRun>;
  table(
    identity: IntegrationIdentity,
    externalUserId: string,
    id: string,
    tableId: string,
    offset: string,
  ): Promise<ResultTablePage | null>;
  file(
    identity: IntegrationIdentity,
    externalUserId: string,
    id: string,
    fileId: string,
  ): Promise<IntegrationFile>;
  history(
    identity: IntegrationIdentity,
    externalUserId: string,
    id: string,
    before?: string,
  ): Promise<IntegrationSessionDetail>;
  close(): Promise<void>;
}

const TERMINAL = ['done', 'partial', 'error', 'interrupted'];
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function owner(req: Request): Owner {
  const user = req.user as IUser | undefined;
  if (!user?.id || !user.tenantId || user.tenantId !== getTenantId())
    throw new IntegrationError('INTEGRATION_IDENTITY_REQUIRED', 401, '请登录后管理集成。');
  return { tenantId: user.tenantId, ownerUserId: user.id };
}
function credential() {
  const apiKey = 'rc_pub_' + randomBytes(32).toString('base64url');
  return { apiKey, keyHash: digest(apiKey), keyPrefix: apiKey.slice(0, 15) };
}
export function createIntegrationService(deps: IntegrationDependencies): IntegrationService {
  const { Channel, Session, Run, Event } = createIntegrationModels(deps.mongoose);
  let initialization: Promise<void> | undefined;
  function initialize(): Promise<void> {
    if (!initialization) {
      initialization = Promise.all([
        Channel.createIndexes(),
        Session.createIndexes(),
        Run.createIndexes(),
        Event.createIndexes(),
      ]).then(() => undefined);
      void initialization.catch(() => {
        initialization = undefined;
      });
    }
    return initialization;
  }
  const controllers = new Map<string, AbortController>();
  const tasks = new Set<Promise<void>>();
  const timeoutMs = deps.timeoutMs ?? 10 * 60_000;
  function publicRun(run: IntegrationRunRecord): IntegrationRun {
    return {
      id: run.id,
      sessionId: run.sessionId,
      requestId: run.requestId,
      messageId: run.messageId,
      status: run.status,
      publicationRevision: run.publicationRevision,
      createdAt: run.createdAt.toISOString(),
      completedAt: run.completedAt?.toISOString(),
      result: run.resultJson ? JSON.parse(run.resultJson) : undefined,
      error: run.errorJson ? JSON.parse(run.errorJson) : undefined,
    };
  }
  async function publicChannel(
    req: Request,
    row: IntegrationChannelRecord,
  ): Promise<IntegrationChannel> {
    let activity = row;
    if (row.activeRuns.length) {
      await recover(row);
      activity = (await Channel.findOne({ tenantId: row.tenantId, id: row.id }).lean()) ?? row;
    }
    let agent: IAgent | undefined;
    try {
      const candidate = await deps.authorize(req, row.agentId);
      assertTraditional(candidate);
      agent = candidate;
    } catch {
      /* An unavailable agent remains manageable. */
    }
    return {
      id: row.id,
      name: row.name,
      type: 'API',
      agentId: row.agentId,
      agentName: row.agentName,
      executorName: (req.user as IUser)?.name || (req.user as IUser)?.username || row.ownerUserId,
      enabled: row.enabled,
      publicationRevision: row.publicationRevision,
      agentVersion: row.agentVersion,
      currentAgentVersion: agent?.configVersion ?? (agent ? 0 : undefined),
      needsPublish: !agent || (agent.configVersion ?? 0) !== row.agentVersion,
      keyPrefix: row.keyPrefix,
      timezone: row.timezone ?? DEFAULT_INTEGRATION_TIMEZONE,
      requestsPerMinute: row.requestsPerMinute,
      maxConcurrent: row.maxConcurrent,
      activeRuns: activity.activeRuns.length,
      requestsThisMinute:
        activity.minute === Math.floor(Date.now() / 60_000) ? activity.minuteRequests : 0,
      lastRequestAt: activity.lastRequestAt?.toISOString(),
      accessMode: row.accessMode ?? 'key',
      allowedOrigins: row.allowedOrigins ?? [],
      allowedIps: row.allowedIps ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
  async function managed(req: Request, id: string): Promise<IntegrationChannelRecord> {
    await initialize();
    const channel = await Channel.findOne({ ...owner(req), id })
      .select('+subjectSalt')
      .lean();
    if (!channel) throw new IntegrationError('INTEGRATION_NOT_FOUND', 404, '集成渠道不存在。');
    if (channel.activeRuns.length) await recover(channel);
    return channel;
  }
  async function append(
    run: IntegrationRunRecord,
    value: Omit<IntegrationEvent, 'seq' | 'runId' | 'sessionId' | 'requestId' | 'messageId'>,
  ) {
    const next = await Run.findOneAndUpdate(
      {
        id: run.id,
        tenantId: run.tenantId,
        channelId: run.channelId,
        status: { $in: value.type === 'error' ? ['error', 'interrupted'] : ['pending', 'running'] },
      },
      { $inc: { sequence: 1 } },
      { new: true },
    ).lean();
    if (!next) return;
    const event: IntegrationEvent = {
      ...value,
      seq: next.sequence,
      runId: run.id,
      sessionId: run.sessionId,
      requestId: run.requestId,
      messageId: run.messageId,
    };
    await Event.create({
      tenantId: run.tenantId,
      channelId: run.channelId,
      subject: run.subject,
      runId: run.id,
      seq: event.seq,
      json: JSON.stringify(event),
    });
  }
  async function release(run: IntegrationRunRecord) {
    await Session.updateOne(
      { tenantId: run.tenantId, channelId: run.channelId, id: run.sessionId, activeRunId: run.id },
      { $set: { activeRunId: null } },
    );
    await Channel.updateOne(
      { tenantId: run.tenantId, id: run.channelId },
      { $pull: { activeRuns: run.id } },
    );
  }
  async function fail(run: IntegrationRunRecord, error: unknown, interrupted = false) {
    const safe = integrationFailure(error);
    const status = interrupted ? 'interrupted' : 'error';
    await release(run);
    const updated = await Run.findOneAndUpdate(
      { id: run.id, tenantId: run.tenantId, status: { $in: ['pending', 'running'] } },
      {
        $set: {
          status,
          completedAt: new Date(),
          errorJson: JSON.stringify({
            code: safe.code,
            message: safe.message,
            current: safe.current,
            limit: safe.limit,
          }),
        },
        $unset: { resultJson: 1 },
      },
      { new: true },
    ).lean();
    try {
      if (updated)
        await append(updated, {
          type: 'error',
          status,
          code: safe.code,
          message: safe.message,
          current: safe.current,
          limit: safe.limit,
        });
    } finally {
      await release(run);
    }
  }
  async function recover(channel: IntegrationChannelRecord) {
    const terminalLeases = await Run.find({
      tenantId: channel.tenantId,
      channelId: channel.id,
      id: { $in: channel.activeRuns },
      status: { $in: TERMINAL },
    }).lean();
    for (const previous of terminalLeases) await release(previous);
    const expired = await Run.find({
      tenantId: channel.tenantId,
      channelId: channel.id,
      status: { $in: ['pending', 'running'] },
      deadline: { $lt: new Date() },
    })
      .limit(50)
      .lean();
    for (const run of expired) {
      controllers.get(run.id)?.abort();
      const saved = await Session.findOne({
        tenantId: channel.tenantId,
        channelId: channel.id,
        id: run.sessionId,
      }).lean();
      if (saved) await deps.cancel(saved.conversationId, run.id);
      await fail(
        run,
        new IntegrationError(
          'INTEGRATION_TIMEOUT',
          504,
          '调用超时或服务重启，未自动重做工具调用。请核实已有结果后使用新的 requestId。',
        ),
      );
    }
  }
  async function interruptDisabledChannel(channel: IntegrationChannelRecord) {
    if (!channel.activeRuns.length) return;
    const active = await Run.find({
      tenantId: channel.tenantId,
      channelId: channel.id,
      id: { $in: channel.activeRuns },
      keyVersion: { $lt: channel.keyVersion },
      status: { $in: ['pending', 'running'] },
    }).lean();
    await Promise.all(
      active.map(async (run) => {
        const saved = await Session.findOne({
          tenantId: channel.tenantId,
          channelId: channel.id,
          id: run.sessionId,
        }).lean();
        const stopped = new IntegrationError(
          'INTEGRATION_CHANNEL_DISABLED',
          403,
          '接入已暂停，本次请求已停止。',
        );
        controllers.get(run.id)?.abort(stopped);
        await fail(run, stopped, true);
        if (saved)
          await deps.cancel(saved.conversationId, run.id).catch(() => {
            // The persisted interruption and execution guards also stop the run.
          });
      }),
    );
  }
  async function assertActive(
    req: Request,
    identity: IntegrationIdentity,
    version = identity.channel.keyVersion,
  ) {
    const { channel } = identity;
    const current = await Channel.findOne({
      tenantId: channel.tenantId,
      id: channel.id,
      enabled: true,
      keyVersion: version,
    }).lean();
    if (!current)
      throw new IntegrationError('INTEGRATION_UNAVAILABLE', 403, '渠道已停用或密钥已更新。');
    const user = await deps.resolveUser(channel);
    if (user.id !== channel.ownerUserId || user.tenantId !== channel.tenantId)
      throw new IntegrationError('INTEGRATION_EXECUTOR_UNAVAILABLE', 403, '执行账号不可用。');
    if (user.role !== identity.user.role)
      throw new IntegrationError(
        'INTEGRATION_EXECUTOR_CHANGED',
        403,
        '执行账号权限已变化，请重新发起请求。',
      );
    const internal = Object.create(req) as Request;
    internal.user = user;
    const agent = await deps.authorize(internal, channel.agentId);
    assertTraditional(agent);
    if (
      (agent.configVersion ?? 0) !== current.agentVersion ||
      current.publicationRevision !== channel.publicationRevision
    )
      throw new IntegrationError(
        'INTEGRATION_REPUBLISH_REQUIRED',
        409,
        '智能体配置已变化，请在发布与集成中重新发布。',
      );
    return { agent, user, timezone: current.timezone ?? DEFAULT_INTEGRATION_TIMEZONE };
  }
  async function authenticate(req: Request, id: string): Promise<IntegrationIdentity> {
    await initialize();
    const header = req.headers.authorization ?? '';
    const channel = await Channel.findOne({
      id,
      type: 'API',
      enabled: true,
    })
      .select('+subjectSalt')
      .lean();
    if (!channel)
      throw new IntegrationError('INTEGRATION_KEY_INVALID', 401, '渠道密钥无效或已停用。');
    if (channel.accessMode === 'allowlist') assertIntegrationSource(req, channel);
    else if (
      !/^Bearer rc_pub_[A-Za-z0-9_-]{43}$/.test(header) ||
      !(await Channel.exists({
        id,
        keyHash: digest(header.slice(7)),
        enabled: true,
        keyVersion: channel.keyVersion,
      }))
    )
      throw new IntegrationError('INTEGRATION_KEY_INVALID', 401, '渠道密钥无效。');
    return tenantStorage.run(
      { tenantId: channel.tenantId, userId: channel.ownerUserId },
      async () => {
        const user = await deps.resolveUser(channel);
        if (user.id !== channel.ownerUserId || user.tenantId !== channel.tenantId)
          throw new IntegrationError('INTEGRATION_EXECUTOR_UNAVAILABLE', 403, '执行账号不可用。');
        await recover(channel);
        return { channel, user };
      },
    );
  }
  const scope = (identity: IntegrationIdentity, externalUserId: string) => ({
    tenantId: identity.channel.tenantId,
    channelId: identity.channel.id,
    subject: createHmac('sha256', identity.channel.subjectSalt)
      .update(externalUserId)
      .digest('hex'),
  });
  const usage = (identity: IntegrationIdentity, externalUserId: string) =>
    deps.history.getIntegrationHistoryUsage(
      identity.user.id,
      identity.channel.id,
      scope(identity, externalUserId).subject,
    );
  const publicSession = (value: IntegrationSessionRecord): IntegrationSession => ({
    id: value.id,
    title: value.title,
    subject: value.subject.slice(0, 12),
    publicationRevision: value.publicationRevision,
    active: !!value.activeRunId,
    saved: value.saved !== false,
    createdAt: value.createdAt.toISOString(),
    updatedAt: value.updatedAt.toISOString(),
  });
  async function admit(identity: IntegrationIdentity, runId?: string) {
    const minute = Math.floor(Date.now() / 60_000);
    const filter = { id: identity.channel.id, tenantId: identity.channel.tenantId };
    await Channel.updateOne(
      { ...filter, minute: { $lt: minute } },
      { $set: { minute, minuteRequests: 0 } },
    );
    const acquired = await Channel.findOneAndUpdate(
      {
        ...filter,
        enabled: true,
        keyVersion: identity.channel.keyVersion,
        minute,
        minuteRequests: { $lt: identity.channel.requestsPerMinute },
        ...(runId ? { $expr: { $lt: [{ $size: '$activeRuns' }, '$maxConcurrent'] } } : {}),
      },
      {
        $inc: { minuteRequests: 1 },
        ...(runId ? { $addToSet: { activeRuns: runId } } : {}),
        $max: { lastRequestAt: new Date() },
      },
      { new: true },
    ).lean();
    if (!acquired)
      throw new IntegrationError('INTEGRATION_BUSY', 429, '当前请求较多，请稍后重试。');
  }
  async function removeSession(
    channel: IntegrationChannelRecord,
    sessionId: string,
    subject?: string,
  ) {
    const filter = {
      tenantId: channel.tenantId,
      channelId: channel.id,
      id: sessionId,
      ...(subject ? { subject } : {}),
    };
    const value = await Session.findOneAndUpdate(
      { ...filter, activeRunId: null },
      { $set: { activeRunId: 'deleting' } },
      { new: true },
    ).lean();
    if (!value) {
      if (!(await Session.exists(filter)))
        throw new IntegrationError('INTEGRATION_SESSION_NOT_FOUND', 404, '会话不存在。');
      throw new IntegrationError('INTEGRATION_SESSION_BUSY', 409, '会话仍在处理请求，请稍后删除。');
    }
    try {
      const conversation = await deps.history.getConvo(channel.ownerUserId, value.conversationId);
      if (conversation)
        await deps.history.deleteConvos(channel.ownerUserId, {
          conversationId: value.conversationId,
          integrationId: channel.id,
          integrationSessionId: value.id,
        });
      const runIds = await Run.distinct('id', {
        tenantId: channel.tenantId,
        channelId: channel.id,
        sessionId: value.id,
      });
      await Event.deleteMany({
        tenantId: channel.tenantId,
        channelId: channel.id,
        runId: { $in: runIds },
      });
      await Run.deleteMany({
        tenantId: channel.tenantId,
        channelId: channel.id,
        sessionId: value.id,
      });
      await Session.deleteOne({ ...filter, activeRunId: 'deleting' });
    } catch (error) {
      await Session.updateOne(
        { ...filter, activeRunId: 'deleting' },
        { $set: { activeRunId: null } },
      );
      throw error;
    }
  }
  async function session(identity: IntegrationIdentity, externalUserId: string, id: string) {
    const value = await Session.findOne({ ...scope(identity, externalUserId), id }).lean();
    if (!value) throw new IntegrationError('INTEGRATION_SESSION_NOT_FOUND', 404, '会话不存在。');
    return value;
  }
  async function run(identity: IntegrationIdentity, externalUserId: string, id: string) {
    const value = await Run.findOne({ ...scope(identity, externalUserId), id }).lean();
    if (!value) throw new IntegrationError('INTEGRATION_RUN_NOT_FOUND', 404, '请求不存在。');
    if (value.resultJson) await session(identity, externalUserId, value.sessionId);
    return value;
  }
  async function execute(
    req: Request,
    identity: IntegrationIdentity,
    current: IntegrationRunRecord,
    savedSession: IntegrationSessionRecord,
  ) {
    const controller = new AbortController();
    controllers.set(current.id, controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref();
    let lastText = '';
    const guard = async () => {
      controller.signal.throwIfAborted();
      const live = await Run.exists({
        tenantId: current.tenantId,
        id: current.id,
        status: { $in: ['pending', 'running'] },
        deadline: { $gt: new Date() },
      });
      if (!live) throw new IntegrationError('INTEGRATION_INTERRUPTED', 409, '调用已停止或超时。');
      await assertActive(req, identity, current.keyVersion);
    };
    try {
      await guard();
      const { agent, user, timezone } = await assertActive(req, identity, current.keyVersion);
      const activated = await Run.updateOne(
        { id: current.id, tenantId: current.tenantId, status: 'pending' },
        { $set: { status: 'running' } },
      );
      if (!activated.modifiedCount)
        throw new IntegrationError('INTEGRATION_INTERRUPTED', 409, '调用已停止。');
      await append(current, { type: 'start', status: 'running' });
      const message = await deps.execute({
        request: req,
        user,
        agent,
        conversationId: savedSession.conversationId,
        inputMessageId: current.inputMessageId,
        responseMessageId: current.messageId,
        parentMessageId: savedSession.lastMessageId,
        runId: current.id,
        message: current.message,
        timezone,
        signal: controller.signal,
        guard,
        progress: async (text) => {
          if (text.length > 2_000_000)
            throw new IntegrationError(
              'INTEGRATION_OUTPUT_LIMIT',
              502,
              '回复过长，已停止本次输出。',
            );
          if (text === lastText) return;
          const appendOnly = text.startsWith(lastText);
          await append(current, {
            type: 'text',
            mode: appendOnly ? 'append' : 'replace',
            content: appendOnly ? text.slice(lastText.length) : text,
          });
          lastText = text;
        },
      });
      await guard();
      const result = projectContent(visibleText(message.content, message.text));
      const base = `/api/integrations/v1/${encodeURIComponent(identity.channel.id)}/runs/${current.id}`;
      result.files = await deps.files(user.id, message, base);
      current.messageId = message.messageId;
      for (const table of readResultTables(message.metadata?.resultTables)) {
        const page = await deps.table(
          user.id,
          savedSession.conversationId,
          message.messageId,
          table.id,
          '0',
        );
        if (!page) {
          result.blocks.push({
            type: 'notice',
            code: 'TABLE_UNAVAILABLE',
            content: '该明细暂不可读取，已保留正文、有效图表和附件。',
          });
          continue;
        }
        result.blocks.push({
          type: 'table',
          id: page.id,
          title: page.title,
          columns: page.columns.map((label, index) => ({ key: String(index), label })),
          rows: page.rows,
          rowCount: page.rowCount,
          offset: page.offset,
          hasMore: page.offset + page.rows.length < page.rowCount,
          pageUrl: `${base}/tables/${encodeURIComponent(page.id)}`,
        });
      }
      if (JSON.stringify(result).length > 8_000_000)
        throw new IntegrationError('INTEGRATION_OUTPUT_LIMIT', 502, '输出超过集成接口大小限制。');
      await guard();
      await Run.updateOne(
        { tenantId: current.tenantId, id: current.id, status: 'running' },
        { $set: { messageId: message.messageId, resultJson: JSON.stringify(result) } },
      );
      for (const block of result.blocks) {
        if (block.type === 'chart' || block.type === 'table')
          await append(current, { type: block.type, block });
      }
      for (const file of result.files) await append(current, { type: 'attachment', file });
      const status = result.blocks.some((block) => block.type === 'notice') ? 'partial' : 'done';
      await Session.updateOne(
        { tenantId: current.tenantId, id: savedSession.id, activeRunId: current.id },
        { $set: { lastMessageId: message.messageId } },
      );
      await release(current);
      await append(current, { type: 'end', status, ...result });
      await Run.updateOne(
        { tenantId: current.tenantId, id: current.id, status: 'running' },
        { $set: { status, completedAt: new Date() } },
      );
    } catch (error) {
      const reason = controller.signal.reason;
      const interruption =
        reason instanceof IntegrationError
          ? reason
          : new IntegrationError('INTEGRATION_INTERRUPTED', 409, '调用已停止或超时，未自动重做。');
      await fail(
        current,
        controller.signal.aborted ? interruption : error,
        controller.signal.aborted,
      );
    } finally {
      clearTimeout(timer);
      controllers.delete(current.id);
      await release(current);
    }
  }
  async function start(
    req: Request,
    identity: IntegrationIdentity,
    input: IntegrationChatInput,
  ): Promise<IntegrationRun> {
    const scoped = scope(identity, input.externalUserId);
    const requestDigest = digest(JSON.stringify([input.sessionId ?? '', input.message]));
    const previous = await Run.findOne({ ...scoped, requestId: input.requestId })
      .select('+requestDigest')
      .lean();
    if (previous) {
      if (previous.requestDigest !== requestDigest)
        throw new IntegrationError(
          'INTEGRATION_REQUEST_CONFLICT',
          409,
          'requestId 已被用于其他内容。',
        );
      return publicRun(previous);
    }
    await assertActive(req, identity);
    const current: IntegrationRunRecord = {
      ...scoped,
      id: randomUUID(),
      sessionId: input.sessionId || randomUUID(),
      requestId: input.requestId,
      requestDigest,
      inputMessageId: randomUUID(),
      messageId: randomUUID(),
      message: input.message,
      publicationRevision: identity.channel.publicationRevision,
      keyVersion: identity.channel.keyVersion,
      status: 'pending',
      historySaved: false,
      sequence: 0,
      deadline: new Date(Date.now() + timeoutMs),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    let savedSession = input.sessionId
      ? await session(identity, input.externalUserId, input.sessionId)
      : undefined;
    if (savedSession && savedSession.publicationRevision !== current.publicationRevision)
      throw new IntegrationError(
        'INTEGRATION_SESSION_VERSION',
        409,
        '此会话属于旧发布版本，请新建会话。',
      );
    try {
      await Run.create(current);
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const duplicate = await Run.findOne({ ...scoped, requestId: input.requestId })
        .select('+requestDigest')
        .lean();
      if (!duplicate || duplicate.requestDigest !== requestDigest)
        throw new IntegrationError('INTEGRATION_REQUEST_CONFLICT', 409, 'requestId 冲突。');
      return publicRun(duplicate);
    }
    try {
      await admit(identity, current.id);
      if (!savedSession)
        savedSession = (
          await Session.create({
            ...scoped,
            id: current.sessionId,
            conversationId: randomUUID(),
            publicationRevision: current.publicationRevision,
            title: input.message.slice(0, 100),
            saved: false,
          })
        ).toObject();
      const acquiredSession = await Session.findOneAndUpdate(
        { ...scoped, id: savedSession.id, activeRunId: null },
        { $set: { activeRunId: current.id } },
        { new: true },
      ).lean();
      if (!acquiredSession)
        throw new IntegrationError(
          'INTEGRATION_SESSION_BUSY',
          409,
          '此会话仍在生成回复，请等待完成或先停止。',
        );
      savedSession = acquiredSession;
      await persistFirstHistoryQuestion(deps.history, {
        userId: identity.user.id,
        conversationId: savedSession.conversationId,
        messageId: current.inputMessageId,
        text: input.message,
        agentId: identity.channel.agentId,
        endpoint: 'agents',
        conversationMode: 'ASSISTANT',
        isTemporary: false,
        integrationId: identity.channel.id,
        integrationSessionId: savedSession.id,
        integrationSubject: scoped.subject,
      });
      await Session.updateOne(
        { ...scoped, id: savedSession.id },
        {
          $set: {
            saved: true,
            title:
              savedSession.title === '新对话' ? input.message.slice(0, 100) : savedSession.title,
          },
        },
      );
      await Run.updateOne(
        { ...scoped, id: current.id, status: 'pending' },
        { $set: { historySaved: true } },
      );
      const task = execute(req, identity, current, savedSession).catch(async () => {
        await fail(current, new Error('RUN_PERSISTENCE_FAILED'));
      });
      tasks.add(task);
      void task.then(
        () => tasks.delete(task),
        () => tasks.delete(task),
      );
      return publicRun(current);
    } catch (error) {
      await fail(current, error);
      if (
        savedSession &&
        !(await deps.history.getConvo(identity.user.id, savedSession.conversationId))
      )
        await Session.deleteOne({
          ...scoped,
          id: savedSession.id,
          saved: false,
          activeRunId: null,
        });
      throw error;
    }
  }
  return {
    models: { Channel, Session, Run, Event },
    get ready() {
      return initialize();
    },
    authenticate,
    scope,
    assertActive,
    start,
    publicRun,
    session,
    run,
    async newSession(req, identity, externalUserId, requestId, title) {
      await assertActive(req, identity);
      const filter = { ...scope(identity, externalUserId), creationRequestId: requestId };
      const previous = await Session.findOne(filter).lean();
      if (previous) return publicSession(previous);
      const capacity = await usage(identity, externalUserId);
      if (capacity.current >= capacity.limit)
        throw new IntegrationError(
          'CONVERSATION_HISTORY_LIMIT',
          409,
          '历史会话已达到上限，请删除不再需要的会话后再创建。',
          capacity.current,
          capacity.limit,
        );
      await admit(identity);
      try {
        const created = await Session.create({
          ...filter,
          id: randomUUID(),
          conversationId: randomUUID(),
          publicationRevision: identity.channel.publicationRevision,
          title,
          saved: false,
        });
        return publicSession(created.toObject());
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        const duplicate = await Session.findOne(filter).lean();
        if (!duplicate) throw error;
        return publicSession(duplicate);
      }
    },
    async externalSessions(identity, externalUserId, before) {
      const scoped = scope(identity, externalUserId);
      let older: { updatedAt: { $lt: Date } } | undefined;
      let same: { updatedAt: Date; id: { $lt: string } } | undefined;
      if (before) {
        try {
          const [at, id] = Buffer.from(before, 'base64url').toString('utf8').split('|');
          const date = new Date(at);
          if (Number.isNaN(date.getTime()) || !/^[a-f\d-]{36}$/.test(id))
            throw new Error('INVALID_CURSOR');
          older = { updatedAt: { $lt: date } };
          same = { updatedAt: date, id: { $lt: id } };
        } catch {
          throw new IntegrationError(
            'INTEGRATION_CURSOR_INVALID',
            400,
            '分页位置无效，请刷新列表。',
          );
        }
      }
      const rows = await Session.find({
        ...scoped,
        saved: { $ne: false },
        ...(older && same ? { $or: [older, same] } : {}),
      })
        .sort({ updatedAt: -1, id: -1 })
        .limit(21)
        .lean();
      return {
        sessions: rows.slice(0, 20).map(publicSession),
        nextCursor:
          rows.length > 20
            ? Buffer.from(rows[19].updatedAt.toISOString() + '|' + rows[19].id).toString(
                'base64url',
              )
            : null,
        usage: await usage(identity, externalUserId),
      };
    },
    async deleteExternalSession(identity, externalUserId, id) {
      await session(identity, externalUserId, id);
      await removeSession(identity.channel, id, scope(identity, externalUserId).subject);
    },
    async renameSession(identity, externalUserId, id, title) {
      const saved = await session(identity, externalUserId, id);
      const filter = { ...scope(identity, externalUserId), id: saved.id };
      const locked = await Session.findOneAndUpdate(
        { ...filter, activeRunId: null },
        { $set: { activeRunId: 'renaming' } },
        { new: true },
      ).lean();
      if (!locked)
        throw new IntegrationError(
          'INTEGRATION_SESSION_BUSY',
          409,
          '会话正在处理请求，请稍后修改标题。',
        );
      try {
        if (locked.saved !== false) {
          const changed = await deps.history.saveConvo(
            { userId: identity.user.id },
            { conversationId: saved.conversationId, title },
            {
              noUpsert: true,
              updateFilter: { integrationId: identity.channel.id, integrationSessionId: id },
            },
          );
          if (!changed)
            throw new IntegrationError('INTEGRATION_SESSION_NOT_FOUND', 404, '会话不存在。');
        }
        const changed = await Session.findOneAndUpdate(
          { ...filter, activeRunId: 'renaming' },
          { $set: { title, activeRunId: null } },
          { new: true },
        ).lean();
        if (!changed)
          throw new IntegrationError('INTEGRATION_SESSION_NOT_FOUND', 404, '会话不存在。');
        return publicSession(changed);
      } catch (error) {
        await Session.updateOne(
          { ...filter, activeRunId: 'renaming' },
          { $set: { activeRunId: null } },
        );
        throw error;
      }
    },
    async list(req: Request, before?: string) {
      const rows = await Channel.find({
        ...owner(req),
        ...(before ? { _id: { $lt: before } } : {}),
      })
        .sort({ _id: -1 })
        .limit(51)
        .lean();
      return {
        channels: await Promise.all(rows.slice(0, 50).map((row) => publicChannel(req, row))),
        nextCursor: rows.length > 50 ? String(rows[49]._id) : null,
      };
    },
    async listEligibleAgents(req) {
      owner(req);
      return await deps.listEligibleAgents(req);
    },
    async create(req: Request, input: IntegrationChannelInput): Promise<IntegrationCredential> {
      await initialize();
      const identity = owner(req);
      const agent = await deps.authorize(req, input.agentId);
      assertTraditional(agent);
      validateIntegrationAccess(input);
      const key = credential();
      const channel = await Channel.create({
        ...identity,
        id: randomUUID(),
        name: input.name,
        agentId: agent.id,
        agentName: agent.name || agent.id,
        agentVersion: agent.configVersion ?? 0,
        publicationRevision: 1,
        enabled: true,
        keyHash: key.keyHash,
        keyPrefix: key.keyPrefix,
        subjectSalt: randomBytes(32).toString('hex'),
        timezone: input.timezone ?? DEFAULT_INTEGRATION_TIMEZONE,
        requestsPerMinute: input.requestsPerMinute,
        maxConcurrent: input.maxConcurrent,
        accessMode: input.accessMode ?? 'key',
        allowedOrigins: input.allowedOrigins ?? [],
        allowedIps: input.allowedIps ?? [],
      });
      return {
        channel: await publicChannel(req, channel.toObject()),
        apiKey: input.accessMode === 'allowlist' ? '' : key.apiKey,
      };
    },
    async configure(req, id, input) {
      const row = await managed(req, id);
      if (input.agentId !== row.agentId)
        throw new IntegrationError(
          'INTEGRATION_AGENT_IMMUTABLE',
          400,
          '更换智能体时，请新建一个接入。',
        );
      validateIntegrationAccess(input);
      const key =
        row.accessMode === 'allowlist' && input.accessMode === 'key' ? credential() : undefined;
      const changed = await Channel.findOneAndUpdate(
        { ...owner(req), id, activeRuns: { $size: 0 } },
        {
          $set: {
            name: input.name,
            ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
            requestsPerMinute: input.requestsPerMinute,
            maxConcurrent: input.maxConcurrent,
            accessMode: input.accessMode ?? 'key',
            allowedOrigins: input.allowedOrigins ?? [],
            allowedIps: input.allowedIps ?? [],
            ...(key ? { keyHash: key.keyHash, keyPrefix: key.keyPrefix } : {}),
          },
          $inc: { keyVersion: 1 },
        },
        { new: true },
      ).lean();
      if (!changed)
        throw new IntegrationError(
          'INTEGRATION_BUSY',
          409,
          '请先暂停接入，等当前请求结束后修改设置。',
        );
      return { channel: await publicChannel(req, changed), apiKey: key?.apiKey ?? '' };
    },
    async update(req: Request, id: string, action: IntegrationChannelAction) {
      const row = await managed(req, id);
      if (action === 'rotate' && row.accessMode === 'allowlist')
        throw new IntegrationError(
          'INTEGRATION_INVALID_INPUT',
          400,
          '白名单接入通过访问设置管理。',
        );
      let key: ReturnType<typeof credential> | undefined;
      const update: {
        enabled?: boolean;
        keyHash?: string;
        keyPrefix?: string;
        agentVersion?: number;
        agentName?: string;
      } = {};
      if (action === 'enable' || action === 'disable') update.enabled = action === 'enable';
      if (action === 'rotate') {
        key = credential();
        update.keyHash = key.keyHash;
        update.keyPrefix = key.keyPrefix;
      }
      if (action === 'publish') {
        const agent = await deps.authorize(req, row.agentId);
        assertTraditional(agent);
        update.agentVersion = agent.configVersion ?? 0;
        update.agentName = agent.name || agent.id;
      }
      const changed = await Channel.findOneAndUpdate(
        { ...owner(req), id, ...(action === 'publish' ? { activeRuns: { $size: 0 } } : {}) },
        {
          $set: update,
          $inc: {
            keyVersion: action === 'rotate' || action === 'disable' ? 1 : 0,
            publicationRevision: action === 'publish' ? 1 : 0,
          },
        },
        { new: true },
      ).lean();
      if (!changed)
        throw new IntegrationError('INTEGRATION_BUSY', 409, '请等待正在执行的请求结束后再发布。');
      if (action === 'disable') await interruptDisabledChannel(changed);
      return { channel: await publicChannel(req, changed), ...(key ? { apiKey: key.apiKey } : {}) };
    },
    async sessions(req: Request, id: string, before?: string, externalUserId?: string) {
      const row = await managed(req, id);
      const subject = externalUserId
        ? createHmac('sha256', row.subjectSalt).update(externalUserId).digest('hex')
        : undefined;
      const rows = await Session.find({
        tenantId: row.tenantId,
        channelId: row.id,
        saved: { $ne: false },
        ...(subject ? { subject } : {}),
        ...(before ? { _id: { $lt: before } } : {}),
      })
        .sort({ _id: -1 })
        .limit(51)
        .lean();
      return {
        sessions: rows.slice(0, 50).map(publicSession),
        nextCursor: rows.length > 50 ? String(rows[49]._id) : null,
        ...(subject
          ? {
              usage: await deps.history.getIntegrationHistoryUsage(
                row.ownerUserId,
                row.id,
                subject,
              ),
            }
          : {}),
      };
    },
    async deleteSession(req: Request, id: string, sessionId: string) {
      await removeSession(await managed(req, id), sessionId);
    },
    async events(identity: IntegrationIdentity, externalUserId: string, id: string, after: number) {
      await run(identity, externalUserId, id);
      const rows = await Event.find({
        ...scope(identity, externalUserId),
        runId: id,
        seq: { $gt: after },
      })
        .sort({ seq: 1 })
        .limit(100)
        .lean();
      return rows.map((row): IntegrationEvent => JSON.parse(row.json));
    },
    async stop(identity: IntegrationIdentity, externalUserId: string, id: string) {
      const value = await run(identity, externalUserId, id);
      if (!TERMINAL.includes(value.status)) {
        const controller = controllers.get(id);
        controller?.abort();
        const saved = await session(identity, externalUserId, value.sessionId);
        await deps.cancel(saved.conversationId, value.id);
        if (!controller)
          await fail(
            value,
            new IntegrationError('INTEGRATION_INTERRUPTED', 409, '调用已停止。'),
            true,
          );
      }
      return publicRun(value);
    },
    async table(
      identity: IntegrationIdentity,
      externalUserId: string,
      id: string,
      tableId: string,
      offset: string,
    ) {
      const current = await run(identity, externalUserId, id);
      const result = publicRun(current).result;
      if (
        !result?.blocks.some(
          (block) => block.type === 'table' && block.id === tableId && block.pageUrl,
        )
      )
        throw new IntegrationError('INTEGRATION_TABLE_NOT_FOUND', 404, '明细表不存在。');
      const saved = await session(identity, externalUserId, current.sessionId);
      return deps.table(identity.user.id, saved.conversationId, current.messageId, tableId, offset);
    },
    async file(identity: IntegrationIdentity, externalUserId: string, id: string, fileId: string) {
      const current = await run(identity, externalUserId, id);
      const file = publicRun(current).result?.files.find((item) => item.fileId === fileId);
      if (!file) throw new IntegrationError('INTEGRATION_FILE_NOT_FOUND', 404, '附件不存在。');
      return file;
    },
    async history(
      identity: IntegrationIdentity,
      externalUserId: string,
      id: string,
      before?: string,
    ) {
      const saved = await session(identity, externalUserId, id);
      const rows = await Run.find({
        ...scope(identity, externalUserId),
        sessionId: saved.id,
        historySaved: { $ne: false },
        ...(before ? { _id: { $gt: before } } : {}),
      })
        .select('+message')
        .sort({ _id: 1 })
        .limit(1001)
        .lean();
      return {
        sessionId: id,
        title: saved.title,
        turns: rows.slice(0, 1000).map((item) => ({ question: item.message, ...publicRun(item) })),
        truncated: rows.length > 1000,
        nextCursor: rows.length > 1000 ? String(rows[999]._id) : null,
      };
    },
    async close() {
      for (const controller of controllers.values()) controller.abort();
      await Promise.allSettled([...tasks]);
    },
  };
}
