import { processWorkflowData } from './data';
import { createHash } from 'crypto';
import type {
  WorkflowEvent,
  WorkflowExecutionIdentity,
  WorkflowNode,
  WorkflowInputNode,
  WorkflowObject,
  WorkflowRunStatus,
  WorkflowValue,
  WorkflowVersion,
  WorkflowWaitingInput,
} from '@lorehelm/data-provider';
import { WORKFLOW_REPLY_FIELD } from '@lorehelm/data-provider';
import { validate } from '@cfworker/json-schema';
import { logger } from '@lorehelm/data-schemas';
import type { WorkflowRunRepository } from './repository';
import {
  evaluateWorkflowCondition,
  mergeWorkflowAnswer,
  readWorkflowPath,
  startWorkflowInput,
  WorkflowInputRequired,
} from './control';
import type { WorkflowCheckpoint } from './checkpoint';
import {
  assertSafeValue,
  orderedWorkflowNodes,
  parseWorkflowDefinition,
  workflowDigest,
  WorkflowError,
  WorkflowToolResultError,
} from './validation';

export type WorkflowNodeContext = {
  identity: WorkflowExecutionIdentity;
  workflowId: string;
  versionId: string;
  runId: string;
  nodeId: string;
  inputs: WorkflowObject;
  signal: AbortSignal;
  idempotencyKey: string;
  referenceContext?: string;
  resumeState?: WorkflowValue;
  resumeInput?: WorkflowObject;
  activity: (event: WorkflowActivity) => Promise<void>;
  markDispatched: (effect: 'read' | 'artifact' | 'write') => void;
  markReceipt: () => void;
  isDispatchPending?: () => boolean;
  rootRunId?: string;
  parentRunId?: string;
  parentNodeId?: string;
  depth?: number;
  versionPath?: string[];
  childRun?: (runId: string, status: WorkflowRunStatus) => Promise<void>;
};
export type WorkflowActivity = {
  id: string;
  kind: 'model' | 'tool';
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'WAITING_INPUT';
  output?: WorkflowValue;
  inputs?: WorkflowObject;
  errorCode?: string;
  effect?: 'read' | 'artifact' | 'write';
};
export interface WorkflowAdapters {
  mcpDispatchManaged?: boolean;
  input?: (node: WorkflowInputNode, context: WorkflowNodeContext) => Promise<WorkflowObject>;
  output?: (
    node: Extract<WorkflowNode, { type: 'output' }>,
    context: WorkflowNodeContext,
  ) => Promise<WorkflowValue>;

  subworkflow?: (
    node: Extract<WorkflowNode, { type: 'subworkflow' }>,
    context: WorkflowNodeContext,
  ) => Promise<WorkflowValue>;
  agent?: (
    node: Extract<WorkflowNode, { type: 'agent' }>,
    context: WorkflowNodeContext,
  ) => Promise<WorkflowValue>;
  tool?: (
    node: Extract<WorkflowNode, { type: 'tool' }>,
    context: WorkflowNodeContext,
  ) => Promise<WorkflowValue>;
  domain?: (
    node: Extract<WorkflowNode, { type: 'domain' }>,
    context: WorkflowNodeContext,
  ) => Promise<WorkflowValue>;
  authorize(node: WorkflowNode, context: WorkflowNodeContext): Promise<void>;
  mcp(
    node: Extract<WorkflowNode, { type: 'mcp' }>,
    context: WorkflowNodeContext,
  ): Promise<WorkflowValue>;
  python(
    node: Extract<WorkflowNode, { type: 'python' }>,
    context: WorkflowNodeContext,
  ): Promise<WorkflowValue>;
  llm(
    node: Extract<WorkflowNode, { type: 'llm' }>,
    context: WorkflowNodeContext,
  ): Promise<WorkflowValue>;
}
export type WorkflowExecutionResult = {
  runId: string;
  status: WorkflowRunStatus;
  output?: WorkflowValue;
  errorCode?: string;
  replayed?: boolean;
  waiting?: WorkflowWaitingInput;
};
export type WorkflowExecutionOptions = {
  version: WorkflowVersion;
  identity: WorkflowExecutionIdentity;
  input: WorkflowObject;
  repository: WorkflowRunRepository;
  adapters: WorkflowAdapters;
  signal?: AbortSignal;
  timeoutMs?: number;
  chatContext?: string;
  inheritedContext?: string;
  onOutput?: (
    node: Extract<WorkflowNode, { type: 'output' }>,
    output: WorkflowValue,
  ) => void | Promise<void>;
  onEvent?: (event: WorkflowEvent) => void | Promise<void>;
  resume?: { runId: string; expectedRevision: number; input: WorkflowObject };
  versionPath?: string[];
  onDispatch?: (effect: 'read' | 'artifact' | 'write') => void;
  onReceipt?: () => void;
};
function resolveInputs(
  node: WorkflowNode,
  input: WorkflowObject,
  outputs: Map<string, WorkflowValue>,
): WorkflowObject {
  return Object.fromEntries(
    Object.entries(node.inputs).map(([key, binding]) => {
      if (binding.kind === 'literal') return [key, binding.value];
      if (binding.kind === 'input') {
        const value = readWorkflowPath(input, binding.path);
        if (value !== undefined) return [key, value];
        if (binding.optional) return [key, null];
        throw new WorkflowInputRequired(`请提供参数 ${binding.path}`, [binding.path]);
      }
      if (binding.kind === 'branch') {
        const executed = binding.sources.filter((source) => outputs.has(source.nodeId));
        if (executed.length !== 1)
          throw new WorkflowError(
            executed.length ? 'WORKFLOW_BRANCH_INPUT_AMBIGUOUS' : 'WORKFLOW_BRANCH_INPUT_MISSING',
          );
        const source = executed[0];
        const value = readWorkflowPath(outputs.get(source.nodeId)!, source.path);
        if (value === undefined) throw new WorkflowError('WORKFLOW_INPUT_PATH_MISSING');
        return [key, value];
      }
      if (!outputs.has(binding.nodeId)) {
        if (binding.optional) return [key, null];
        throw new WorkflowError('WORKFLOW_INPUT_NOT_READY');
      }
      const value = readWorkflowPath(outputs.get(binding.nodeId)!, binding.path);
      if (value !== undefined) return [key, value];
      if (binding.optional) return [key, null];
      throw new WorkflowError('WORKFLOW_INPUT_PATH_MISSING');
    }),
  );
}
function abortError(signal: AbortSignal): WorkflowError {
  return signal.reason instanceof WorkflowError
    ? signal.reason
    : new WorkflowError('WORKFLOW_CANCELLED');
}
export async function withAbort<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw abortError(signal);
  let cancel: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(abortError(signal));
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([operation(), interrupted]);
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}

export async function executeWorkflow(
  options: WorkflowExecutionOptions,
): Promise<WorkflowExecutionResult> {
  const { version, identity, repository, adapters } = options;
  let input = options.input;
  let resumeInput: WorkflowObject | undefined;
  if (
    !identity.tenantId ||
    !identity.userId ||
    !identity.assistantId ||
    !identity.conversationId ||
    !identity.messageId
  )
    throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  const definition = parseWorkflowDefinition(version.definition);
  if (workflowDigest(definition) !== version.digest)
    throw new WorkflowError('WORKFLOW_VERSION_DIGEST_MISMATCH', 409);
  assertSafeValue(input);
  const start = definition.nodes.find((node) => node.type === 'start' || node.type === 'input');
  const zone = start?.config.timeZone ?? 'Asia/Shanghai';
  const now = new Date();
  let clock: NonNullable<WorkflowCheckpoint['clock']> = {
    current_time: now.toISOString(),
    current_date: new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now),
    time_zone: zone,
  };
  if (!options.resume && (definition.schemaVersion === 2 || start?.config.timeZone)) {
    const declared = new Set(start?.config.fields.map((field) => field.name));
    input = {
      ...input,
      ...Object.fromEntries(Object.entries(clock).filter(([name]) => !declared.has(name))),
    };
  }
  let chatContext = options.chatContext;
  let checkpoint: WorkflowCheckpoint | undefined;
  if (options.resume) {
    assertSafeValue(options.resume.input);
    checkpoint = await repository.resume(
      identity,
      version,
      options.resume.runId,
      options.resume.expectedRevision,
      options.resume.input,
    );
    clock = checkpoint.clock ?? {
      current_time:
        typeof checkpoint.input.current_time === 'string'
          ? checkpoint.input.current_time
          : clock.current_time,
      current_date:
        typeof checkpoint.input.current_date === 'string'
          ? checkpoint.input.current_date
          : clock.current_date,
      time_zone:
        typeof checkpoint.input.time_zone === 'string'
          ? checkpoint.input.time_zone
          : clock.time_zone,
    };
    chatContext = checkpoint.chatContext;
    input =
      checkpoint.answerScope === 'node'
        ? checkpoint.input
        : mergeWorkflowAnswer(checkpoint.input, options.resume.input, checkpoint.waiting.fields);
    resumeInput = mergeWorkflowAnswer({}, options.resume.input, checkpoint.waiting.fields);
  }
  const handle =
    checkpoint && options.resume
      ? { runId: options.resume.runId, status: 'RUNNING' as const, created: true }
      : await repository.create(identity, version);
  if (!handle.created)
    return {
      runId: handle.runId,
      status: handle.status,
      output: handle.output,
      waiting: handle.waiting,
      replayed: true,
    };
  const runId = handle.runId;
  const controller = new AbortController();
  const cancel = () => controller.abort(new WorkflowError('WORKFLOW_CANCELLED'));
  options.signal?.addEventListener('abort', cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const timeoutMs = Math.min(900000, Math.max(100, options.timeoutMs ?? 300000));
  const timeout = setTimeout(
    () => controller.abort(new WorkflowError('WORKFLOW_TIMED_OUT')),
    timeoutMs,
  );
  let heartbeatRunning = false;
  const heartbeat = setInterval(() => {
    if (heartbeatRunning || controller.signal.aborted) return;
    heartbeatRunning = true;
    repository
      .heartbeat(identity, runId)
      .then((cancelled) => {
        if (cancelled) cancel();
      })
      .catch(() => controller.abort(new WorkflowError('WORKFLOW_STATE_UNAVAILABLE')))
      .finally(() => {
        heartbeatRunning = false;
      });
  }, 2000);
  const emit = async (event: Omit<WorkflowEvent, 'runId' | 'sequence' | 'occurredAt'>) => {
    let persisted: WorkflowEvent;
    try {
      persisted = await repository.event(identity, {
        rootRunId: identity.rootRunId ?? runId,
        ...(identity.parentRunId ? { parentRunId: identity.parentRunId } : {}),
        ...(identity.parentNodeId ? { parentNodeId: identity.parentNodeId } : {}),
        ...event,
        runId,
        occurredAt: new Date().toISOString(),
      });
    } catch {
      throw new WorkflowError('WORKFLOW_STATE_UNAVAILABLE');
    }
    try {
      await options.onEvent?.(persisted);
    } catch {
      /* Delivery does not change persisted execution evidence. */
    }
  };
  const outputs = new Map<string, WorkflowValue>(Object.entries(checkpoint?.outputs ?? {}));
  const skipped = new Set<string>(checkpoint?.skipped ?? []);
  let result = checkpoint?.result;
  const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
  const systemContext =
    options.inheritedContext ??
    (definition.schemaVersion === 2 || identity.chatTurnId
      ? `Server time for this run (use its business date for relative dates): ${JSON.stringify(clock)}`
      : undefined);
  const isModel = (node: WorkflowNode) => node.type === 'llm' || node.type === 'agent';
  let modelCompleted = definition.nodes.some((node) => isModel(node) && outputs.has(node.id));
  const usesTaskText = (node: WorkflowNode) =>
    Object.values(node.inputs).some((binding) => {
      if (binding.kind === 'input') return binding.path === 'text';
      if (binding.kind !== 'node' || (binding.path !== 'text' && binding.path !== '')) return false;
      const source = nodeById.get(binding.nodeId);
      return source?.type === 'input' || source?.type === 'start';
    });
  const deliver = async (
    node: Extract<WorkflowNode, { type: 'output' }>,
    output: WorkflowValue,
  ) => {
    try {
      await options.onOutput?.(node, output);
    } catch {
      /* A delivery error does not invalidate a persisted output. */
    }
  };
  let activeNode: WorkflowNode | undefined;
  let dispatched = false;
  let activeStarted = 0;
  let pendingSideEffect = false;
  try {
    await emit({ type: 'run', status: 'RUNNING' });
    for (const node of orderedWorkflowNodes(definition)) {
      if (outputs.has(node.id) || skipped.has(node.id)) continue;
      if (controller.signal.aborted) throw abortError(controller.signal);
      activeNode = node;
      dispatched = false;
      pendingSideEffect = false;
      activeStarted = Date.now();
      const idempotencyKey = createHash('sha256')
        .update(`${runId}:${version.versionId}:${node.id}`)
        .digest('hex');
      await repository.startNode(identity, runId, node, idempotencyKey);
      await emit({
        type: 'node',
        nodeId: node.id,
        nodeType: node.type,
        status: 'RUNNING',
        idempotencyKey,
      });
      const incoming = definition.edges.filter((edge) => edge.target === node.id);
      const enabled =
        incoming.length === 0 ||
        incoming.some((edge) => {
          if (skipped.has(edge.source)) return false;
          if (!edge.sourceHandle) return true;
          const condition = outputs.get(edge.source);
          return (
            !!condition &&
            typeof condition === 'object' &&
            !Array.isArray(condition) &&
            (condition.branch !== undefined
              ? condition.branch === edge.sourceHandle
              : condition.result === (edge.sourceHandle === 'true'))
          );
        });
      if (!enabled) {
        await repository.finishNode(identity, runId, node.id, 'SKIPPED');
        await emit({
          type: 'node',
          nodeId: node.id,
          nodeType: node.type,
          status: 'SKIPPED',
          idempotencyKey,
        });
        skipped.add(node.id);
        activeNode = undefined;
        continue;
      }
      const inputs = resolveInputs(node, input, outputs);
      await repository.recordInputs?.(identity, runId, node.id, inputs);
      const context: WorkflowNodeContext = {
        identity: {
          ...identity,
          deliveryMessageId: identity.deliveryMessageId ?? identity.messageId,
        },
        workflowId: version.workflowId,
        versionId: version.versionId,
        runId,
        nodeId: node.id,
        inputs,
        referenceContext:
          [systemContext, !modelCompleted || usesTaskText(node) ? chatContext : undefined]
            .filter(Boolean)
            .join('\n\n') || undefined,
        signal: controller.signal,
        idempotencyKey,
        resumeState: checkpoint?.nodeId === node.id ? checkpoint.nodeState : undefined,
        resumeInput: checkpoint?.nodeId === node.id ? resumeInput : undefined,
        rootRunId: identity.rootRunId ?? runId,
        parentRunId: identity.parentRunId,
        parentNodeId: identity.parentNodeId,
        depth: identity.depth ?? 0,
        versionPath: options.versionPath ?? [version.versionId],
        childRun: (childRunId, status) =>
          emit({
            type: 'node',
            nodeId: node.id,
            nodeType: node.type,
            activityType: 'subworkflow',
            childRunId,
            status,
          }).then(() => undefined),
        markDispatched: (effect) => {
          if (effect !== 'read') pendingSideEffect = true;
          options.onDispatch?.(effect);
        },
        markReceipt: () => {
          pendingSideEffect = false;
          options.onReceipt?.();
        },
        isDispatchPending: () => pendingSideEffect,
        activity: async (event) => {
          if (
            event.kind === 'tool' &&
            event.status === 'RUNNING' &&
            event.effect &&
            event.effect !== 'read'
          ) {
            pendingSideEffect = true;
            options.onDispatch?.(event.effect);
          }
          if (event.kind === 'tool' && event.status === 'SUCCEEDED') {
            pendingSideEffect = false;
            options.onReceipt?.();
          }
          const childId = `${node.id.slice(0, 36)}_${createHash('sha256').update(event.id).digest('hex').slice(0, 20)}`;
          const childKey = createHash('sha256')
            .update(`${idempotencyKey}:${event.id}`)
            .digest('hex');
          if (event.output !== undefined) assertSafeValue(event.output);
          if (event.status === 'RUNNING') {
            await repository.startNode(identity, runId, { ...node, id: childId }, childKey);
            if (event.inputs)
              await repository.recordInputs?.(identity, runId, childId, event.inputs);
          } else
            await repository.finishNode(
              identity,
              runId,
              childId,
              event.status,
              event.output,
              event.errorCode,
            );
          await emit({
            type: 'node',
            nodeId: childId,
            nodeType: node.type,
            parentNodeId: node.id,
            activityType: event.kind,
            status: event.status,
            errorCode: event.errorCode,
            idempotencyKey: childKey,
            ...(event.output === undefined
              ? {}
              : {
                  outputRef: `${runId}:${childId}`,
                  outputBytes: Buffer.byteLength(JSON.stringify(event.output)),
                  outputDigest: workflowDigest(event.output),
                }),
          });
        },
      };
      await withAbort(() => adapters.authorize(node, context), controller.signal);
      const output = await withAbort(async () => {
        if (node.type === 'entry' || node.type === 'end') return null;
        if (node.type === 'start' || node.type === 'input') {
          if (node.config.attachments?.enabled && !adapters.input)
            throw new WorkflowError('WORKFLOW_ATTACHMENT_ADAPTER_REQUIRED');
          return startWorkflowInput(
            node,
            adapters.input ? await adapters.input(node, { ...context, inputs: input }) : input,
          );
        }
        if (node.type === 'data') return processWorkflowData(node, inputs);
        if (node.type === 'condition') return evaluateWorkflowCondition(node, inputs);
        if (node.type === 'subworkflow') {
          if (!adapters.subworkflow) throw new WorkflowError('WORKFLOW_SUBWORKFLOW_UNAVAILABLE');
          return adapters.subworkflow(node, context);
        }
        dispatched = true;
        if (node.type === 'mcp') return adapters.mcp(node, context);
        if (node.type === 'python') return adapters.python(node, context);
        if (node.type === 'llm') return adapters.llm(node, context);
        if (node.type === 'agent') {
          if (!adapters.agent) throw new WorkflowError('WORKFLOW_AGENT_UNAVAILABLE');
          return adapters.agent(node, context);
        }
        if (node.type === 'tool') {
          if (!adapters.tool) throw new WorkflowError('WORKFLOW_TOOL_UNAVAILABLE');
          return adapters.tool(node, context);
        }
        if (node.type === 'domain') {
          if (!adapters.domain) throw new WorkflowError('WORKFLOW_DOMAIN_UNAVAILABLE');
          return adapters.domain(node, context);
        }
        if (node.type === 'output') {
          if (node.config.waitForReply && checkpoint?.nodeId === node.id && resumeInput)
            return resumeInput;
          let value: WorkflowValue;
          if (adapters.output) value = await adapters.output(node, context);
          else if (node.config.format === 'combined') {
            if (inputs.files !== undefined)
              throw new WorkflowError('WORKFLOW_FILE_ADAPTER_REQUIRED');
            value = inputs;
          } else
            value =
              node.config.format === 'structured'
                ? (inputs.data ?? inputs)
                : (inputs.text ?? inputs);
          if (node.config.waitForReply) {
            assertSafeValue(value);
            throw new WorkflowInputRequired(
              node.config.waitForReply.question,
              [WORKFLOW_REPLY_FIELD],
              value,
              [
                {
                  name: WORKFLOW_REPLY_FIELD,
                  schema: { type: 'string', minLength: 1, maxLength: 16000 },
                },
              ],
              'node',
            );
          }
          return value;
        }
        throw new WorkflowError('WORKFLOW_NODE_UNAVAILABLE');
      }, controller.signal);
      assertSafeValue(output);
      if (
        node.type === 'python' &&
        node.config.outputSchema &&
        !validate(output, node.config.outputSchema).valid
      )
        throw new WorkflowError('WORKFLOW_PYTHON_OUTPUT_INVALID');
      if (controller.signal.aborted) throw abortError(controller.signal);
      try {
        await repository.finishNode(identity, runId, node.id, 'SUCCEEDED', output);
      } catch {
        throw new WorkflowError('WORKFLOW_STATE_UNAVAILABLE');
      }
      await emit({
        type: 'node',
        nodeId: node.id,
        nodeType: node.type,
        status: 'SUCCEEDED',
        durationMs: Date.now() - activeStarted,
        outputRef: `${runId}:${node.id}`,
        outputBytes: Buffer.byteLength(JSON.stringify(output)),
        outputDigest: workflowDigest(output),
        idempotencyKey,
      });
      outputs.set(node.id, output);
      if (isModel(node)) modelCompleted = true;
      if (node.type === 'start' || node.type === 'input') input = output as WorkflowObject;
      if (node.type === 'output' && !node.config.waitForReply) {
        result = output;
        await deliver(node, output);
      }
      activeNode = undefined;
    }
    await repository.finish(identity, runId, 'SUCCEEDED', undefined, result);
    await emit({ type: 'run', status: 'SUCCEEDED' });
    return { runId, status: 'SUCCEEDED', output: result };
  } catch (failure) {
    let error = failure;
    if (error instanceof WorkflowInputRequired && activeNode && !controller.signal.aborted) {
      try {
        await repository.finishNode(identity, runId, activeNode.id, 'WAITING_INPUT');
        const waiting = await repository.pause(identity, runId, {
          versionId: version.versionId,
          versionDigest: version.digest,
          input,
          outputs: Object.fromEntries(outputs),
          skipped: [...skipped],
          nodeId: activeNode.id,
          nodeState: activeNode.type === 'output' ? undefined : error.state,
          ...(activeNode.type === 'output' &&
          activeNode.config.waitForReply &&
          error.state !== undefined
            ? { result: error.state }
            : result !== undefined
              ? { result }
              : {}),
          clock,
          ...(chatContext ? { chatContext } : {}),
          ...(error.answerScope ? { answerScope: error.answerScope } : {}),
          waiting: {
            nodeId: activeNode.id,
            question: error.question,
            fields: error.fields,
            ...(error.fieldSchemas ? { fieldSchemas: error.fieldSchemas } : {}),
            revision: 0,
          },
        });
        await emit({
          type: 'node',
          nodeId: activeNode.id,
          nodeType: activeNode.type,
          status: 'WAITING_INPUT',
        });
        await emit({ type: 'run', status: 'WAITING_INPUT' });
        if (
          activeNode.type === 'output' &&
          activeNode.config.waitForReply &&
          error.state !== undefined
        )
          await deliver(activeNode, error.state);
        return { runId, status: 'WAITING_INPUT', waiting };
      } catch (pauseError) {
        error =
          pauseError instanceof WorkflowError
            ? pauseError
            : new WorkflowError('WORKFLOW_STATE_UNAVAILABLE');
      }
    }
    const errorCode = error instanceof WorkflowError ? error.code : 'WORKFLOW_NODE_FAILED';
    if (!(error instanceof WorkflowError))
      logger.error('[WorkflowRuntime] Unexpected node failure', {
        runId,
        nodeId: activeNode?.id,
        errorName: error instanceof Error ? error.name : typeof error,
        frames:
          error instanceof Error
            ? error.stack
                ?.split('\n')
                .filter((line) => /^\s+at\s/.test(line))
                .slice(0, 5)
            : undefined,
      });
    const uncertain =
      pendingSideEffect ||
      (activeNode?.type === 'mcp' &&
        activeNode.config.effect === 'write' &&
        dispatched &&
        !adapters.mcpDispatchManaged) ||
      errorCode === 'WORKFLOW_MCP_EXECUTION_UNKNOWN' ||
      errorCode === 'WORKFLOW_PYTHON_EXECUTION_UNKNOWN' ||
      errorCode === 'WORKFLOW_DOCUMENT_EXECUTION_UNKNOWN' ||
      errorCode === 'WORKFLOW_TOOL_EXECUTION_UNKNOWN' ||
      errorCode === 'WORKFLOW_SUBWORKFLOW_EXECUTION_UNKNOWN' ||
      errorCode === 'WORKFLOW_TOOL_ARTIFACT_ROLLBACK_UNKNOWN' ||
      errorCode === 'WORKFLOW_SANDBOX_CLEANUP_UNKNOWN' ||
      errorCode === 'WORKFLOW_STATE_UNAVAILABLE' ||
      errorCode === 'WORKFLOW_NODE_STATE_CHANGED' ||
      errorCode === 'WORKFLOW_RUN_STATE_CHANGED';
    let status: WorkflowRunStatus = 'FAILED';
    if (uncertain) status = 'UNKNOWN';
    else if (errorCode === 'WORKFLOW_CANCELLED') status = 'CANCELLED';
    else if (errorCode === 'WORKFLOW_TIMED_OUT') status = 'TIMED_OUT';
    if (activeNode) {
      const receipt = error instanceof WorkflowToolResultError ? error.receipt : undefined;
      try {
        await repository.finishNode(identity, runId, activeNode.id, status, receipt, errorCode);
      } catch {
        /* A concurrent recovery keeps its UNKNOWN state. */
      }
      try {
        await emit({
          type: 'node',
          nodeId: activeNode.id,
          nodeType: activeNode.type,
          status,
          durationMs: Date.now() - activeStarted,
          errorCode,
          ...(receipt === undefined
            ? {}
            : {
                outputRef: `${runId}:${activeNode.id}`,
                outputBytes: Buffer.byteLength(JSON.stringify(receipt)),
                outputDigest: workflowDigest(receipt),
              }),
        });
      } catch {
        return { runId, status: 'UNKNOWN', errorCode: 'WORKFLOW_STATE_UNAVAILABLE' };
      }
    }
    try {
      await repository.finish(identity, runId, status, errorCode);
    } catch {
      return { runId, status: 'UNKNOWN', errorCode: 'WORKFLOW_STATE_UNAVAILABLE' };
    }
    try {
      await emit({ type: 'run', status, errorCode });
    } catch {
      return { runId, status: 'UNKNOWN', errorCode: 'WORKFLOW_STATE_UNAVAILABLE' };
    }
    return { runId, status, errorCode };
  } finally {
    clearTimeout(timeout);
    clearInterval(heartbeat);
    options.signal?.removeEventListener('abort', cancel);
  }
}
