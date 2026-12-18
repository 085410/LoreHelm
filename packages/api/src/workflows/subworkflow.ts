import { createHash } from 'node:crypto';
import { z } from 'zod';
import type {
  WorkflowExecutionIdentity,
  WorkflowNode,
  WorkflowValue,
  WorkflowEvent,
  WorkflowVersion,
} from '@lorehelm/data-provider';
import type { PrivateArtifactFile } from '../artifacts/persist';
import type { WorkflowRunRepository } from './repository';
import type { WorkflowEntryDependencies, WorkflowEntryInput } from './executor';
import type { WorkflowNodeContext, WorkflowExecutionResult } from './runtime';
import { WorkflowInputRequired } from './control';
import { WorkflowError } from './validation';

const childStateSchema = z
  .object({
    kind: z.literal('subworkflow'),
    runId: z.string().uuid(),
    versionId: z.string().uuid(),
    revision: z.number().int().min(1),
  })
  .strict();

export async function executeWorkflowChild(input: {
  node: Extract<WorkflowNode, { type: 'subworkflow' }>;
  context: WorkflowNodeContext;
  repository: WorkflowRunRepository;
  resolve?: WorkflowEntryDependencies['subworkflow'];
  execute: (input: WorkflowEntryInput) => Promise<WorkflowExecutionResult>;
  onEvent?: (event: WorkflowEvent) => Promise<void>;
  onText?: (text: string) => Promise<void>;
  onFile?: (file: PrivateArtifactFile) => Promise<void>;
}): Promise<WorkflowValue> {
  const { node, context }: Pick<typeof input, 'node' | 'context'> = input;
  if (!input.resolve) throw new WorkflowError('WORKFLOW_SUBWORKFLOW_UNAVAILABLE', 409);
  const depth: number = (context.depth ?? 0) + 1;
  if (depth > 4) throw new WorkflowError('WORKFLOW_SUBWORKFLOW_DEPTH_LIMIT');
  const path: string[] = context.versionPath ?? [context.versionId];
  if (path.includes(node.config.versionId)) throw new WorkflowError('WORKFLOW_SUBWORKFLOW_CYCLE');
  const resolved: { version: WorkflowVersion; deps: WorkflowEntryDependencies } =
    await input.resolve(node, context);
  const version: WorkflowVersion = resolved.version;
  if (
    version.versionId !== node.config.versionId ||
    version.workflowId !== node.config.workflowId ||
    version.digest !== node.config.digest
  )
    throw new WorkflowError('WORKFLOW_SUBWORKFLOW_VERSION_CHANGED', 409);
  const key: string = createHash('sha256')
    .update(`${context.runId}:${node.id}:${version.versionId}`)
    .digest('hex');
  const rootRunId: string = context.rootRunId ?? context.runId;
  await input.repository.reserveSubworkflow(context.identity, rootRunId, key);
  const identity: WorkflowExecutionIdentity = {
    ...context.identity,
    chatTurnId: undefined,
    chatReplyTo: undefined,
    messageId: key,
    deliveryMessageId: context.identity.deliveryMessageId ?? context.identity.messageId,
    rootRunId,
    parentRunId: context.runId,
    parentNodeId: node.id,
    depth,
  };
  const parsedState =
    context.resumeState === undefined ? undefined : childStateSchema.safeParse(context.resumeState);
  if (parsedState && !parsedState.success)
    throw new WorkflowError('WORKFLOW_STATE_UNAVAILABLE', 409);
  const state: z.infer<typeof childStateSchema> | undefined = parsedState?.data;
  if (state && state.versionId !== version.versionId)
    throw new WorkflowError('WORKFLOW_SUBWORKFLOW_VERSION_CHANGED', 409);
  const result: WorkflowExecutionResult = await input.execute({
    version,
    inheritedContext: context.referenceContext,
    identity,
    input: context.inputs,
    repository: input.repository,
    deps: resolved.deps,
    signal: context.signal,
    versionPath: [...path, version.versionId],
    onDispatch: context.markDispatched,
    onReceipt: context.markReceipt,
    ...(state
      ? {
          resume: {
            runId: state.runId,
            expectedRevision: state.revision,
            input: context.resumeInput ?? {},
          },
        }
      : {}),
    onText: input.onText,
    onFile: input.onFile,
    onEvent: async (event: WorkflowEvent): Promise<void> => {
      if (event.type === 'run' && event.parentRunId === context.runId && event.status !== 'SKIPPED')
        await context.childRun?.(event.runId, event.status);
      await input.onEvent?.(event);
    },
  });
  if (result.status === 'WAITING_INPUT' && result.waiting) {
    throw new WorkflowInputRequired(
      result.waiting.question,
      result.waiting.fields,
      {
        kind: 'subworkflow',
        runId: result.runId,
        versionId: version.versionId,
        revision: result.waiting.revision,
      },
      result.waiting.fieldSchemas,
      'node',
    );
  }
  if (result.status === 'UNKNOWN' || result.status === 'RUNNING' || result.status === 'PENDING')
    throw new WorkflowError('WORKFLOW_SUBWORKFLOW_EXECUTION_UNKNOWN');
  if (result.status === 'CANCELLED') throw new WorkflowError('WORKFLOW_CANCELLED');
  if (result.status === 'TIMED_OUT') throw new WorkflowError('WORKFLOW_TIMED_OUT');
  if (result.status !== 'SUCCEEDED')
    throw new WorkflowError(result.errorCode || 'WORKFLOW_SUBWORKFLOW_FAILED');
  if (result.output === undefined && version.definition.schemaVersion === 1)
    throw new WorkflowError('WORKFLOW_SUBWORKFLOW_OUTPUT_MISSING');
  return result.output ?? null;
}
