import { randomUUID } from 'crypto';
import type { WorkflowModels, WorkflowRunRecord } from '@lorehelm/data-schemas';
import type {
  WorkflowEvent,
  WorkflowExecutionIdentity,
  WorkflowIdentity,
  WorkflowNode,
  WorkflowNodeStatus,
  WorkflowObject,
  WorkflowRunStatus,
  WorkflowValue,
  WorkflowVersion,
  WorkflowWaitingInput,
} from '@lorehelm/data-provider';
import { workflowValueSchema } from '@lorehelm/data-provider';
import { WorkflowError } from './validation';
import { parseWorkflowCheckpoint, workflowWaitingSchema } from './checkpoint';
import type { WorkflowCheckpoint } from './checkpoint';
import { validateWorkflowAnswer } from './control';

export type WorkflowRunHandle = {
  runId: string;
  status: WorkflowRunStatus;
  created: boolean;
  output?: WorkflowValue;
  waiting?: WorkflowWaitingInput;
};
export interface WorkflowRunRepository {
  recordInputs?(
    identity: WorkflowIdentity,
    runId: string,
    nodeId: string,
    inputs: WorkflowObject,
  ): Promise<void>;
  reserveSubworkflow(identity: WorkflowIdentity, rootRunId: string, key: string): Promise<void>;
  create(identity: WorkflowExecutionIdentity, version: WorkflowVersion): Promise<WorkflowRunHandle>;
  event(identity: WorkflowIdentity, event: Omit<WorkflowEvent, 'sequence'>): Promise<WorkflowEvent>;
  startNode(
    identity: WorkflowIdentity,
    runId: string,
    node: WorkflowNode,
    idempotencyKey: string,
  ): Promise<void>;
  finishNode(
    identity: WorkflowIdentity,
    runId: string,
    nodeId: string,
    status: WorkflowNodeStatus,
    output?: WorkflowValue,
    errorCode?: string,
  ): Promise<void>;
  finish(
    identity: WorkflowIdentity,
    runId: string,
    status: WorkflowRunStatus,
    errorCode?: string,
    output?: WorkflowValue,
  ): Promise<void>;
  heartbeat(identity: WorkflowIdentity, runId: string): Promise<boolean>;
  pause(
    identity: WorkflowIdentity,
    runId: string,
    checkpoint: WorkflowCheckpoint,
  ): Promise<WorkflowWaitingInput>;
  resume(
    identity: WorkflowExecutionIdentity,
    version: WorkflowVersion,
    runId: string,
    expectedRevision: number,
    answer: WorkflowObject,
  ): Promise<WorkflowCheckpoint>;
}
export function workflowScope(identity: WorkflowIdentity): { tenantId: string; userId: string } {
  if (!identity.tenantId || !identity.userId)
    throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  return { tenantId: identity.tenantId, userId: identity.userId };
}
const indexReadiness = new WeakMap<object, Promise<void>>();
export async function ensureWorkflowIndexes(models: WorkflowModels): Promise<void> {
  await Promise.all(
    Object.values(models).map((model) => {
      const ready = indexReadiness.get(model);
      if (!ready) {
        const created: Promise<void> = model
          .createIndexes()
          .then(() => undefined)
          .catch((error: Error) => {
            indexReadiness.delete(model);
            throw error;
          });
        indexReadiness.set(model, created);
        return created;
      }
      return ready;
    }),
  );
}
export function createWorkflowRunRepository(models: WorkflowModels): WorkflowRunRepository {
  async function replay(run: WorkflowRunRecord): Promise<WorkflowRunHandle> {
    const output =
      run.status === 'SUCCEEDED' && run.resultJson === undefined
        ? await models.Node.findOne({
            tenantId: run.tenantId,
            userId: run.userId,
            runId: run.runId,
            nodeType: 'output',
            status: 'SUCCEEDED',
          }).lean()
        : null;
    const outputJson = run.resultJson ?? output?.outputJson;
    return {
      runId: run.runId,
      status: run.status,
      created: false,
      output:
        outputJson === undefined ? undefined : workflowValueSchema.parse(JSON.parse(outputJson)),
      waiting: run.waitingJson
        ? workflowWaitingSchema.parse(JSON.parse(run.waitingJson))
        : undefined,
    };
  }
  return {
    async recordInputs(identity, runId, nodeId, inputs) {
      await models.Node.updateOne(
        { ...workflowScope(identity), runId, nodeId, status: 'RUNNING' },
        { $set: { inputJson: JSON.stringify(inputs) } },
      );
    },
    async reserveSubworkflow(identity, rootRunId, key) {
      const scope: ReturnType<typeof workflowScope> = workflowScope(identity);
      const result = await models.Run.updateOne(
        {
          ...scope,
          runId: rootRunId,
          status: 'RUNNING',
          subworkflowKeys: { $ne: key },
          $or: [{ subworkflowCount: { $exists: false } }, { subworkflowCount: { $lt: 16 } }],
        },
        { $inc: { subworkflowCount: 1 }, $addToSet: { subworkflowKeys: key } },
      );
      if (result.modifiedCount === 1) return;
      const root: WorkflowRunRecord | null = await models.Run.findOne({
        ...scope,
        runId: rootRunId,
      }).lean();
      if (root?.subworkflowKeys?.includes(key)) return;
      if (root && (root.subworkflowCount ?? 0) >= 16)
        throw new WorkflowError('WORKFLOW_SUBWORKFLOW_COUNT_LIMIT');
      throw new WorkflowError('WORKFLOW_RUN_STATE_CHANGED', 409);
    },
    async create(identity, version) {
      await ensureWorkflowIndexes(models);
      const scope = workflowScope(identity);
      const turn = {
        ...scope,
        assistantId: identity.assistantId,
        conversationId: identity.conversationId,
        messageId: identity.messageId,
      };
      const session = {
        ...scope,
        conversationId: identity.conversationId,
        parentRunId: identity.parentRunId ?? { $exists: false },
      };
      const turnFilter = {
        ...session,
        assistantId: identity.assistantId,
        $or: [
          { messageId: identity.messageId },
          { resumeMessageIds: identity.messageId },
          ...(identity.chatTurnId
            ? [{ chatTurnId: identity.chatTurnId }, { resumeTurnIds: identity.chatTurnId }]
            : []),
        ],
      };
      const existing = await models.Run.findOne(turnFilter).lean();
      if (existing) return replay(existing);
      if (
        identity.chatTurnId &&
        (await models.Run.exists({ ...session, status: { $in: ['RUNNING', 'WAITING_INPUT'] } }))
      )
        throw new WorkflowError('WORKFLOW_CHAT_BUSY', 409);
      try {
        const runId: string = randomUUID();
        const run = await models.Run.create({
          ...turn,
          ...(identity.chatTurnId ? { activeChat: true, chatTurnId: identity.chatTurnId } : {}),
          runId,
          rootRunId: identity.rootRunId ?? runId,
          parentRunId: identity.parentRunId,
          parentNodeId: identity.parentNodeId,
          depth: identity.depth ?? 0,
          deliveryMessageId: identity.deliveryMessageId ?? identity.messageId,
          ownerUserId: identity.userId,
          workflowId: version.workflowId,
          versionId: version.versionId,
          version: version.version,
          status: 'RUNNING',
          bindingVersion: identity.bindingVersion,
          assistantConfigVersion: identity.assistantConfigVersion,
          modelBindingDigest: identity.modelBindingDigest,
          createdAt: new Date(),
          startedAt: new Date(),
          sequence: 0,
          leaseExpiresAt: new Date(Date.now() + 30000),
          cancelRequested: false,
        });
        return { runId: run.runId, status: run.status, created: true };
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
        const run = await models.Run.findOne(turnFilter).lean();
        if (!run) {
          if (identity.chatTurnId) throw new WorkflowError('WORKFLOW_CHAT_BUSY', 409);
          throw error;
        }
        return replay(run);
      }
    },
    async event(identity, event) {
      const scope = workflowScope(identity);
      const run = await models.Run.findOneAndUpdate(
        { ...scope, runId: event.runId },
        { $inc: { sequence: 1 } },
        { new: true },
      ).lean();
      if (!run) throw new WorkflowError('WORKFLOW_RUN_NOT_FOUND', 404);
      const complete = { ...event, sequence: run.sequence };
      await models.Event.create({ ...scope, ...complete, occurredAt: new Date(event.occurredAt) });
      return complete;
    },
    async startNode(identity, runId, node, idempotencyKey) {
      const resumed = await models.Node.updateOne(
        {
          ...workflowScope(identity),
          runId,
          nodeId: node.id,
          idempotencyKey,
          status: 'WAITING_INPUT',
        },
        {
          $set: { status: 'RUNNING', startedAt: new Date() },
          $unset: { finishedAt: 1, errorCode: 1 },
        },
      );
      if (resumed.modifiedCount === 1) return;
      await models.Node.create({
        ...workflowScope(identity),
        runId,
        nodeId: node.id,
        nodeType: node.type,
        status: 'RUNNING',
        idempotencyKey,
        startedAt: new Date(),
      });
    },
    async finishNode(identity, runId, nodeId, status, output, errorCode) {
      const result = await models.Node.updateOne(
        {
          ...workflowScope(identity),
          runId,
          nodeId,
          status: status === 'CANCELLED' ? { $in: ['RUNNING', 'WAITING_INPUT'] } : 'RUNNING',
        },
        {
          $set: {
            status,
            outputJson: output === undefined ? undefined : JSON.stringify(output),
            errorCode,
            finishedAt: status === 'WAITING_INPUT' ? undefined : new Date(),
          },
        },
      );
      if (result.modifiedCount !== 1) throw new WorkflowError('WORKFLOW_NODE_STATE_CHANGED', 409);
    },
    async finish(identity, runId, status, errorCode, output) {
      const result = await models.Run.updateOne(
        {
          ...workflowScope(identity),
          runId,
          status: 'RUNNING',
          ...(status === 'SUCCEEDED' ? { cancelRequested: false } : {}),
        },
        {
          $set: {
            status,
            errorCode,
            finishedAt: new Date(),
            resultJson: output === undefined ? undefined : JSON.stringify(output),
          },
          $unset: { leaseExpiresAt: 1, checkpointJson: 1, waitingJson: 1, activeChat: 1 },
        },
      );
      if (result.modifiedCount === 1) return;
      if (
        status === 'SUCCEEDED' &&
        (await models.Run.exists({
          ...workflowScope(identity),
          runId,
          status: 'RUNNING',
          cancelRequested: true,
        }))
      )
        throw new WorkflowError('WORKFLOW_CANCELLED');
      throw new WorkflowError('WORKFLOW_RUN_STATE_CHANGED', 409);
    },
    async heartbeat(identity, runId) {
      const run = await models.Run.findOneAndUpdate(
        { ...workflowScope(identity), runId, status: 'RUNNING' },
        { $set: { leaseExpiresAt: new Date(Date.now() + 30000) } },
        { new: true },
      ).lean();
      return !run || run.cancelRequested;
    },
    async pause(identity, runId, checkpoint) {
      const scope = workflowScope(identity);
      const run = await models.Run.findOne({ ...scope, runId, status: 'RUNNING' }).lean();
      if (!run) throw new WorkflowError('WORKFLOW_RUN_STATE_CHANGED', 409);
      if (run.cancelRequested) throw new WorkflowError('WORKFLOW_CANCELLED');
      const waiting = { ...checkpoint.waiting, revision: (run.resumeRevision ?? 0) + 1 };
      const complete = parseWorkflowCheckpoint(JSON.stringify({ ...checkpoint, waiting }));
      const result = await models.Run.updateOne(
        {
          ...scope,
          runId,
          status: 'RUNNING',
          resumeRevision: run.resumeRevision ?? 0,
          cancelRequested: false,
        },
        {
          $set: {
            status: 'WAITING_INPUT',
            resumeRevision: waiting.revision,
            waitingJson: JSON.stringify(waiting),
            checkpointJson: JSON.stringify(complete),
          },
          $unset: { leaseExpiresAt: 1 },
        },
      );
      if (result.modifiedCount === 1) return waiting;
      if (await models.Run.exists({ ...scope, runId, status: 'RUNNING', cancelRequested: true }))
        throw new WorkflowError('WORKFLOW_CANCELLED');
      throw new WorkflowError('WORKFLOW_RUN_STATE_CHANGED', 409);
    },
    async resume(identity, version, runId, expectedRevision, answer) {
      const scope = workflowScope(identity);
      const filter = {
        ...scope,
        runId,
        assistantId: identity.assistantId,
        conversationId: identity.conversationId,
        parentRunId: identity.parentRunId ?? { $exists: false },
        workflowId: version.workflowId,
        versionId: version.versionId,
        status: 'WAITING_INPUT',
        resumeRevision: expectedRevision,
        ...(identity.chatReplyTo
          ? {
              $or: [
                { deliveryMessageId: identity.chatReplyTo },
                { deliveryMessageId: { $exists: false }, messageId: identity.chatReplyTo },
              ],
            }
          : {}),
        cancelRequested: false,
        ...(identity.chatTurnId
          ? {
              chatTurnId: { $ne: identity.chatTurnId },
              resumeTurnIds: { $ne: identity.chatTurnId },
            }
          : {}),
      };
      const waitingRun = await models.Run.findOne(filter).lean();
      if (!waitingRun?.checkpointJson) throw new WorkflowError('WORKFLOW_RESUME_CONFLICT', 409);
      const checkpoint = parseWorkflowCheckpoint(waitingRun.checkpointJson);
      if (checkpoint.versionId !== version.versionId || checkpoint.versionDigest !== version.digest)
        throw new WorkflowError('WORKFLOW_VERSION_DIGEST_MISMATCH', 409);
      validateWorkflowAnswer(checkpoint.waiting, answer);
      const run = await models.Run.findOneAndUpdate(
        { ...filter, checkpointJson: waitingRun.checkpointJson },
        {
          $set: {
            status: 'RUNNING',
            leaseExpiresAt: new Date(Date.now() + 30000),
            deliveryMessageId: identity.deliveryMessageId ?? identity.messageId,
            ...(identity.chatTurnId ? { activeChat: true } : {}),
          },
          $addToSet: {
            resumeMessageIds: identity.messageId,
            ...(identity.chatTurnId ? { resumeTurnIds: identity.chatTurnId } : {}),
          },
        },
        { new: false },
      ).lean();
      if (!run?.checkpointJson) throw new WorkflowError('WORKFLOW_RESUME_CONFLICT', 409);
      return checkpoint;
    },
  };
}
export function publicWorkflowRun(
  run: WorkflowRunRecord,
): import('@lorehelm/data-provider').WorkflowRun {
  return {
    deliveryMessageId: run.deliveryMessageId ?? run.messageId,
    rootRunId: run.rootRunId ?? run.runId,
    parentRunId: run.parentRunId,
    parentNodeId: run.parentNodeId,
    depth: run.depth ?? 0,
    runId: run.runId,
    workflowId: run.workflowId,
    versionId: run.versionId,
    version: run.version,
    assistantId: run.assistantId,
    conversationId: run.conversationId,
    messageId: run.messageId,
    status: run.status,
    bindingVersion: run.bindingVersion,
    assistantConfigVersion: run.assistantConfigVersion,
    modelBindingDigest: run.modelBindingDigest,
    startedAt: run.startedAt?.toISOString(),
    finishedAt: run.finishedAt?.toISOString(),
    createdAt: run.createdAt.toISOString(),
    errorCode: run.errorCode,
    waiting: run.waitingJson ? workflowWaitingSchema.parse(JSON.parse(run.waitingJson)) : undefined,
  };
}
