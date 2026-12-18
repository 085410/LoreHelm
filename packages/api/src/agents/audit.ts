import { randomUUID } from 'node:crypto';
import {
  parseMCPToolKey,
  readExecutionTrace,
  sanitizeExecutionText,
  sanitizeOntologyAudit,
  sensitiveAuditKey,
  createAuditSnapshot,
  limitAuditSnapshot,
  AUDIT_SNAPSHOT_MAX_BYTES,
  redactAuditText,
} from '@lorehelm/data-provider';
import type { ExecutionEvent, ExecutionTrace, ExecutionTraceUpdate } from '@lorehelm/data-provider';
import { logContextDiagnostics } from './budget';

type TraceState = {
  trace: ExecutionTrace;
  emit?: (update: ExecutionTraceUpdate) => void | Promise<void>;
  pending: Promise<void>;
  snapshotSlots: number;
};
const traces = new WeakMap<object, TraceState>();
/** Compact event labels; bounded response snapshots use their separate structural redactor. */
export function auditText(value: string, limit = 200): string {
  return sanitizeExecutionText(value, limit);
}

export function auditArguments(args: object): ExecutionEvent['facts'] {
  return Object.entries(args)
    .slice(0, 12)
    .map(([key, value]) => {
      const factKey = `input.${auditText(key, 60)}`;
      if (sensitiveAuditKey(key)) return { key: factKey, value: '[已隐藏]' };
      if (value == null) return { key: factKey, value: 'null' };
      if (typeof value === 'number' || typeof value === 'boolean') return { key: factKey, value };
      if (typeof value === 'string')
        return {
          key: factKey,
          value: value.length > 120 ? `[文本，${value.length} 字符]` : auditText(value, 120),
        };
      if (Array.isArray(value)) return { key: factKey, value: `[数组，${value.length} 项]` };
      return { key: factKey, value: '[对象摘要已隐藏]' };
    });
}

export function startExecutionTrace(
  scope: object,
  input: {
    conversationId?: string;
    messageId?: string;
    parentMessageId?: string;
    requestId?: string;
    emit?: TraceState['emit'];
  } = {},
): void {
  if (traces.has(scope)) return;
  traces.set(scope, {
    trace: {
      version: 1,
      runId: randomUUID(),
      requestId: input.requestId ?? randomUUID(),
      conversationId: input.conversationId,
      messageId: input.messageId,
      parentMessageId: input.parentMessageId,
      startedAt: new Date().toISOString(),
      status: 'RUNNING',
      revision: 0,
      truncated: false,
      events: [],
    },
    emit: input.emit,
    pending: Promise.resolve(),
    snapshotSlots: 0,
  });
}

export function setAuditIdentity(
  scope: object,
  identity: Pick<ExecutionTrace, 'conversationId' | 'messageId' | 'parentMessageId'>,
): void {
  const state = traces.get(scope);
  if (
    !state ||
    Object.entries(identity).every(
      ([key, value]) => state.trace[key as keyof typeof identity] === value,
    )
  )
    return;
  Object.assign(state.trace, identity);
  state.trace.revision++;
  const snapshot = structuredClone(state.trace);
  state.pending = state.pending
    .then(async () => {
      await state.emit?.({ event: 'execution_trace', data: snapshot, replace: true });
    })
    .catch(() => undefined);
}

export function executionTrace(scope: object): ExecutionTrace | undefined {
  const trace = traces.get(scope)?.trace;
  return trace ? structuredClone(trace) : undefined;
}

/** Request metadata is deliberately copied by the SDK; both objects share only this request ledger. */
export function linkExecutionTrace(source: object, destination: object): void {
  const state = traces.get(source);
  if (state) traces.set(destination, state);
}

export function auditEvent(
  scope: object | undefined,
  input: Omit<
    ExecutionEvent,
    'id' | 'sequence' | 'timestamp' | 'entities' | 'facts' | 'responsibilityHint'
  > & {
    id?: string;
    timestamp?: string;
    entities?: ExecutionEvent['entities'];
    facts?: ExecutionEvent['facts'];
    responsibilityHint?: ExecutionEvent['responsibilityHint'];
  },
): string | undefined {
  const state = scope && traces.get(scope);
  if (!state || state.trace.status !== 'RUNNING') return;
  const prior = state.trace.events.find((event) => event.id === input.id);
  if (!prior && state.trace.events.length >= 511 && input.type !== 'FINAL') {
    state.trace.truncated = true;
    return;
  }
  const origin = prior ?? state.trace.events.find((event) => event.id === input.parentId);
  const event: ExecutionEvent = {
    ...input,
    sourceKind: input.sourceKind ?? origin?.sourceKind,
    actorUserId: input.actorUserId ?? origin?.actorUserId,
    executionTenantId: input.executionTenantId ?? origin?.executionTenantId,
    connectionId: input.connectionId ?? origin?.connectionId,
    toolIdentity: input.toolIdentity ?? origin?.toolIdentity,
    configRevision: input.configRevision ?? origin?.configRevision,
    credentialRevision: input.credentialRevision ?? origin?.credentialRevision,
    schemaRevision: input.schemaRevision ?? origin?.schemaRevision,
    phase: input.phase ?? prior?.phase,
    ontology: sanitizeOntologyAudit(input.ontology ?? prior?.ontology),
    toolExecution: input.toolExecution ?? prior?.toolExecution,
    providerReasoning: input.providerReasoning
      ? redactAuditText(input.providerReasoning).slice(0, 16384)
      : undefined,
    id: input.id ?? randomUUID(),
    sequence: prior?.sequence ?? state.trace.events.length + 1,
    timestamp: prior?.timestamp ?? input.timestamp ?? new Date().toISOString(),
    title: auditText(input.title),
    shortSummary: auditText(input.shortSummary, 400),
    responsibilityHint: input.responsibilityHint ?? 'UNKNOWN',
    toolName: input.toolName ? auditText(input.toolName) : undefined,
    serverName: input.serverName ? auditText(input.serverName) : undefined,
    serverId: input.serverId ? auditText(input.serverId) : undefined,
    entities: (input.entities ?? []).slice(0, 80).map((item) => ({
      ...item,
      id: auditText(item.id),
      name: auditText(item.name),
      parentId: item.parentId ? auditText(item.parentId) : undefined,
    })),
    facts: (input.facts ?? [])
      .slice(0, 32)
      .filter((fact) => !sensitiveAuditKey(fact.key))
      .map((fact) => ({
        key: auditText(fact.key, 80),
        value: typeof fact.value === 'string' ? auditText(fact.value, 400) : fact.value,
      })),
  };
  // BSON serializes explicit undefined values as null; omit optional metadata before persistence.
  for (const key of Object.keys(event) as Array<keyof ExecutionEvent>) {
    if (event[key] === undefined) delete event[key];
  }
  if (prior) state.trace.events[state.trace.events.indexOf(prior)] = event;
  else state.trace.events.push(event);
  state.trace.revision++;
  const update: ExecutionTraceUpdate = {
    event: 'execution_trace',
    data: { ...state.trace, events: [structuredClone(event)] },
  };
  // Delivery is serial and best effort: a disconnected audit consumer must never fail a tool call.
  state.pending = state.pending
    .then(async () => {
      await state.emit?.(update);
    })
    .catch(() => undefined);
  return event.id;
}

export const AUDIT_RUN_SNAPSHOT_BYTES: number = 4 * 1024 * 1024;
const snapshotWeights = { request: 1, upstream: 16, runtime: 1, modelDelivery: 1 };
const snapshotLimits = {
  request: 8192,
  upstream: AUDIT_SNAPSHOT_MAX_BYTES,
  runtime: 4096,
  modelDelivery: 4096,
};

/** Each call receives a fair share; source responses have priority over derivative copies. */
export function auditToolSnapshot(
  scope: object,
  callId: string,
  stage: 'request' | 'upstream' | 'runtime' | 'modelDelivery',
  value: unknown,
): void {
  const state = traces.get(scope);
  const event = state?.trace.events.find(
    (item) => item.type === 'TOOL' && item.toolCallId === callId,
  );
  if (!state || !event || event.sourceKind === 'PERSONAL_PUBLIC_MCP') return;
  const authenticationResponse =
    stage !== 'request' &&
    /(?:login|authenticat|(?:^|_)auth(?:_|$)|token|credential|secret)/i.test(event.toolName ?? '');
  const tools = state.trace.events.filter((item) => item.type === 'TOOL');
  const slots = 2 ** Math.ceil(Math.log2(tools.length));
  const rebalance = slots > state.snapshotSlots;
  const share = Math.floor(AUDIT_RUN_SNAPSHOT_BYTES / slots) - 128;
  const limits = Object.fromEntries(
    Object.entries(snapshotWeights).map(([key, weight]) => [
      key,
      Math.min(
        snapshotLimits[key as keyof typeof snapshotLimits],
        Math.floor((share * weight) / 19),
      ),
    ]),
  ) as typeof snapshotLimits;
  const snapshot = createAuditSnapshot(
    authenticationResponse ? '[认证工具响应已隐藏]' : value,
    limits[stage],
  );
  const previous = event.toolExecution?.[stage];
  if (!rebalance && previous?.text === snapshot.text && previous.complete === snapshot.complete)
    return;
  state.snapshotSlots = slots;
  for (const tool of rebalance ? tools : []) {
    if (tool === event || !tool.toolExecution) continue;
    let changed = false;
    const toolExecution = { ...tool.toolExecution };
    for (const key of Object.keys(snapshotWeights) as Array<keyof typeof snapshotWeights>) {
      const capture = toolExecution[key];
      if (!capture) continue;
      const limited = limitAuditSnapshot(capture, limits[key]);
      if (limited === capture) continue;
      toolExecution[key] = limited;
      changed = true;
    }
    if (changed) auditEvent(scope, { ...tool, toolExecution });
  }
  const toolExecution = { ...event.toolExecution, [stage]: snapshot };
  for (const key of rebalance
    ? (Object.keys(snapshotWeights) as Array<keyof typeof snapshotWeights>)
    : []) {
    const capture = toolExecution[key];
    if (capture) toolExecution[key] = limitAuditSnapshot(capture, limits[key]);
  }
  auditEvent(scope, { ...event, toolExecution });
}

export async function flushExecutionTrace(scope: object): Promise<void> {
  const pending = traces.get(scope)?.pending;
  if (!pending) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    pending,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 1000);
    }),
  ]);
  if (timer) clearTimeout(timer);
}

type ModelAuditMetadata = { langgraph_node?: string };

export type ModelAudit = {
  start(
    metadata: ModelAuditMetadata,
    input?: {
      messages?: Array<
        | { tool_call_id?: string; content?: unknown }
        | Array<{ tool_call_id?: string; content?: unknown }>
      >;
    },
  ): void;
  reasoning(metadata: ModelAuditMetadata, text: string): void;
  response(metadata: ModelAuditMetadata, channel: 'TEXT' | 'TOOL'): void;
  end(
    metadata: ModelAuditMetadata,
    toolRequestCount: number,
    failed: boolean,
    output?: ProviderAuditOutput,
  ): void;
};

type ProviderAuditOutput = {
  additional_kwargs?: { reasoning_content?: string; reasoning?: string; thinking?: string };
  content?: string | Array<{ type?: string; thinking?: string; think?: string; text?: string }>;
  tool_calls?: Array<{ id?: string; name?: string }>;
};

type ModelAuditStep = {
  id: string;
  started: number;
  reasoning: string;
  truncated: boolean;
  lastPublished: number;
  publishedChars: number;
  publishedTruncated: boolean;
  firstResponse?: number;
  firstReasoning?: number;
  firstText?: number;
  firstTool?: number;
};

function modelTimingFacts(step: ModelAuditStep): ExecutionEvent['facts'] {
  return [
    { key: 'timingSource', value: 'SDK_STREAM_EVENTS' },
    ...(['firstResponse', 'firstReasoning', 'firstText', 'firstTool'] as const).flatMap((key) =>
      step[key] == null
        ? []
        : [
            {
              key: key === 'firstReasoning' ? 'firstAnalysisMs' : `${key}Ms`,
              value: step[key] - step.started,
            },
          ],
    ),
  ];
}

function modelTimingSummary(step: ModelAuditStep, total: number): string {
  const seconds = (elapsed: number): string => `${(elapsed / 1000).toFixed(1)} 秒`;
  return [
    `整轮调用 ${seconds(total)}（包含思考与正文生成）`,
    step.firstResponse == null
      ? undefined
      : `首个响应 ${seconds(step.firstResponse - step.started)}`,
    step.firstText == null ? undefined : `首段正文 ${seconds(step.firstText - step.started)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function createModelAudit(scope: object): ModelAudit {
  const active = new Map<string, ModelAuditStep>();
  let reasoningBudget = 65536;
  const key = (metadata: ModelAuditMetadata): string => metadata.langgraph_node ?? 'model';
  const find = (metadata: ModelAuditMetadata): ModelAuditStep | undefined =>
    active.get(key(metadata)) ??
    (!metadata.langgraph_node && active.size === 1 ? active.values().next().value : undefined);
  const publish = (step: ModelAuditStep, force = false): void => {
    const now = Date.now();
    if (!force && now - step.lastPublished < 5000) return;
    if (
      !force &&
      step.publishedChars === step.reasoning.length &&
      step.publishedTruncated === step.truncated
    )
      return;
    step.lastPublished = now;
    step.publishedChars = step.reasoning.length;
    step.publishedTruncated = step.truncated;
    let summary = '模型正在生成可展示的思考内容，正文正在生成';
    if (step.firstText != null) summary = '模型已开始输出正文';
    else if (step.firstTool != null) summary = '模型正在生成工具调用请求';
    auditEvent(scope, {
      id: step.id,
      type: 'MODEL',
      status: 'RUNNING',
      title: '模型处理',
      shortSummary: summary,
      providerReasoning: step.reasoning.slice(0, reasoningBudget) || undefined,
      facts: [
        ...modelTimingFacts(step),
        { key: 'analysisCapture', value: step.truncated ? 'TRUNCATED' : 'STREAMING' },
      ],
    });
  };
  return {
    start(
      metadata: ModelAuditMetadata,
      input?: {
        messages?: Array<
          | { tool_call_id?: string; content?: unknown }
          | Array<{ tool_call_id?: string; content?: unknown }>
        >;
      },
    ): void {
      for (const message of Array.isArray(input?.messages) ? input.messages.flat() : []) {
        if (typeof message?.tool_call_id === 'string' && message.content != null)
          auditToolSnapshot(scope, message.tool_call_id, 'modelDelivery', message.content);
      }
      const id = `model:${randomUUID()}`;
      const started = Date.now();
      active.set(key(metadata), {
        id,
        started,
        lastPublished: started,
        publishedChars: 0,
        publishedTruncated: false,
        reasoning: '',
        truncated: false,
      });
      auditEvent(scope, {
        id,
        type: 'MODEL',
        status: 'RUNNING',
        title: '模型处理',
        shortSummary: '已向模型提交本轮输入，正在等待响应',
      });
    },
    reasoning(metadata: ModelAuditMetadata, text: string): void {
      const step = find(metadata);
      if (!step || !text) return;
      const first = step.firstReasoning == null;
      step.firstResponse ??= Date.now();
      step.firstReasoning ??= Date.now();
      const limit = Math.min(16384, reasoningBudget);
      step.truncated ||= step.reasoning.length + text.length > limit;
      step.reasoning = (step.reasoning + text).slice(0, limit);
      publish(step, first);
    },
    response(metadata: ModelAuditMetadata, channel: 'TEXT' | 'TOOL'): void {
      const step = find(metadata);
      if (!step) return;
      const field = channel === 'TEXT' ? 'firstText' : 'firstTool';
      if (step[field] != null) return;
      step.firstResponse ??= Date.now();
      step[field] = Date.now();
      publish(step, true);
    },
    end(
      metadata: ModelAuditMetadata,
      toolRequestCount: number,
      failed: boolean,
      output?: ProviderAuditOutput,
    ): void {
      const step = active.get(key(metadata));
      active.delete(key(metadata));
      let summary = '模型已生成本次回答文本';
      const returned = output?.additional_kwargs;
      const reasoning =
        step?.reasoning ||
        returned?.reasoning_content ||
        returned?.thinking ||
        returned?.reasoning ||
        (Array.isArray(output?.content)
          ? output.content
              .filter(
                (part) =>
                  part.type === 'thinking' ||
                  part.type === 'think' ||
                  part.type === 'reasoning_content',
              )
              .map((part) => part.thinking ?? part.think ?? part.text ?? '')
              .join('')
          : undefined);
      const visibleReasoning =
        typeof reasoning === 'string'
          ? reasoning.slice(0, Math.min(16384, reasoningBudget))
          : undefined;
      reasoningBudget -= visibleReasoning?.length ?? 0;
      let analysisCapture = visibleReasoning ? 'RECORDED' : 'ABSENT';
      if (
        step?.truncated ||
        (typeof reasoning === 'string' && reasoning.length > (visibleReasoning?.length ?? 0))
      )
        analysisCapture = 'TRUNCATED';
      if (toolRequestCount)
        summary = `模型请求 ${toolRequestCount} 次工具调用；是否实际执行以后续调用节点为准`;
      if (failed) summary = '模型未正常完成本次生成';
      const total = step ? Date.now() - step.started : undefined;
      if (step)
        logContextDiagnostics('[ModelResponseTiming]', {
          invocationId: step.id,
          totalMs: total,
          ...Object.fromEntries(modelTimingFacts(step).map((fact) => [fact.key, fact.value])),
          streamObserved: step.firstResponse != null,
        });
      auditEvent(scope, {
        id: step?.id,
        type: 'MODEL',
        status: failed ? 'FAILED' : 'SUCCESS_WITH_DATA',
        title: 'LLM 回答决策',
        durationMs: total,
        shortSummary: summary,
        providerReasoning: visibleReasoning,
        entities: (Array.isArray(output?.tool_calls) ? output.tool_calls : [])
          .filter((call) => call.id && call.name)
          .slice(0, 60)
          .map((call) => ({ kind: 'TOOL' as const, id: call.id!, name: call.name! })),
        facts: [
          { key: 'toolRequestCount', value: toolRequestCount },
          { key: 'analysisCapture', value: analysisCapture },
          ...(step ? modelTimingFacts(step) : []),
          ...(step && total != null
            ? [{ key: 'timingSummary', value: modelTimingSummary(step, total) }]
            : []),
        ],
        responsibilityHint: 'MODEL_OUTPUT',
      });
    },
  };
}

export function abortedExecutionTrace(replayEvents?: string | null): ExecutionTrace | undefined {
  if (!replayEvents || replayEvents.length > 4 * 1024 * 1024) return;
  try {
    const replay: Array<{ event?: string; data?: object }> = JSON.parse(replayEvents);
    if (!Array.isArray(replay)) return;
    const trace = readExecutionTrace(
      replay.find((event) => event?.event === 'execution_trace')?.data,
    );
    if (!trace || trace.status !== 'RUNNING') return trace;
    const events = trace.events.slice(0, 511).map((event) =>
      event.status === 'RUNNING'
        ? {
            ...event,
            status: 'UNVERIFIED' as const,
            shortSummary: '运行已中止；该步骤没有收到完成事件，不能推断上游是否完成',
          }
        : event,
    );
    events.push({
      id: `abort:${trace.runId}`,
      sequence: (events.at(-1)?.sequence ?? 0) + 1,
      timestamp: new Date().toISOString(),
      type: 'FINAL',
      status: 'PARTIAL',
      title: '执行中止',
      shortSummary: '保留已完成步骤；尚在执行的步骤保持未核验',
      entities: [],
      facts: [{ key: 'deliveryStatus', value: 'CANCELLED' }],
      responsibilityHint: 'UNKNOWN',
    });
    return { ...trace, events, revision: trace.revision + 1, status: 'PARTIAL' };
  } catch {
    return;
  }
}

export function auditTool(
  scope: object | undefined,
  input: {
    toolCallId: string;
    name: string;
    status: ExecutionEvent['status'];
    executed?: boolean;
    serverName?: string;
    summary: string;
    durationMs?: number;
    responsibilityHint?: ExecutionEvent['responsibilityHint'];
    facts?: ExecutionEvent['facts'];
  },
): string | undefined {
  const prior =
    scope &&
    traces.get(scope)?.trace.events.find((event) => event.id === `tool:${input.toolCallId}`);
  const personal = prior && prior.sourceKind === 'PERSONAL_PUBLIC_MCP' ? prior : undefined;
  const parsed = personal ? null : parseMCPToolKey(input.name);
  const recordedServerName =
    scope &&
    traces
      .get(scope)
      ?.trace.events.flatMap((event) => event.entities)
      .find((item) => item.kind === 'SERVER' && item.id === parsed?.serverName)?.name;
  const serverName = recordedServerName ?? input.serverName;
  return auditEvent(scope, {
    id: `tool:${input.toolCallId}`,
    type: 'TOOL',
    sourceKind: personal?.sourceKind ?? (parsed ? 'BUSINESS_MCP' : undefined),
    toolCallId: input.toolCallId,
    toolName: personal?.toolName ?? parsed?.toolName ?? input.name,
    serverId: personal?.connectionId ?? parsed?.serverName,
    serverName: personal?.serverName ?? serverName,
    title:
      personal?.toolName ??
      (prior?.phase === 'BUILTIN_EXECUTION' ? prior.title : (parsed?.toolName ?? input.name)),
    shortSummary: input.summary,
    status: input.status,
    executed: input.executed,
    durationMs: input.durationMs,
    responsibilityHint: input.responsibilityHint,
    facts: input.facts,
    entities: parsed
      ? [{ kind: 'SERVER', id: parsed.serverName, name: serverName || parsed.serverName }]
      : [],
  });
}

export function finishExecutionTrace(
  scope: object,
  status: ExecutionTrace['status'],
): ExecutionTrace | undefined {
  const state = traces.get(scope);
  if (!state) return;
  const dispatched = new Set<string>();
  for (const event of state.trace.events) {
    if (
      event.sourceKind === 'PERSONAL_PUBLIC_MCP' &&
      (event.executed === true || event.phase === 'DISPATCHED')
    ) {
      dispatched.add(event.id);
      if (event.parentId) dispatched.add(event.parentId);
      if (event.toolCallId) dispatched.add(`tool:${event.toolCallId}`);
    }
  }
  for (const event of [...state.trace.events]) {
    if (event.status !== 'RUNNING') continue;
    const confirmation = event.phase === 'CONFIRMATION_REQUIRED';
    const notDispatched =
      event.sourceKind === 'PERSONAL_PUBLIC_MCP' &&
      (event.type === 'TOOL' || confirmation) &&
      event.executed === false &&
      !dispatched.has(event.id) &&
      !dispatched.has(event.parentId ?? '');
    const publicDispatched =
      event.sourceKind === 'PERSONAL_PUBLIC_MCP' &&
      (event.executed === true || dispatched.has(event.id));
    if (publicDispatched) {
      auditEvent(scope, {
        ...event,
        status: 'UNVERIFIED',
        ...(event.type === 'TOOL' ? { phase: 'UNKNOWN', executed: true } : {}),
        shortSummary: '请求已发出，但本次运行结束前未收到完成结果，执行状态未知',
      });
      continue;
    }
    auditEvent(scope, {
      ...event,
      ...(notDispatched
        ? {
            status: 'BLOCKED' as const,
            phase: confirmation ? 'CONFIRMATION_REJECTED' : 'NOT_DISPATCHED',
            shortSummary: confirmation
              ? '本次运行已结束，确认等待已取消，工具请求尚未发出'
              : '本次运行已结束，工具请求尚未发出',
            responsibilityHint: confirmation ? ('AUTHZ' as const) : ('LOREHELM_RUNTIME' as const),
          }
        : {
            status: status === 'FAILED' ? ('FAILED' as const) : ('UNVERIFIED' as const),
            shortSummary: '该步骤没有收到完成事件',
          }),
    });
  }
  state.trace.status = status;
  state.trace.revision++;
  const snapshot = executionTrace(scope)!;
  state.pending = state.pending
    .then(async () => {
      await state.emit?.({ event: 'execution_trace', data: snapshot, replace: true });
    })
    .catch(() => undefined);
  return snapshot;
}
