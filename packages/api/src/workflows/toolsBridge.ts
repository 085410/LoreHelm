import type { WorkflowToolDescriptor, WorkflowToolReference } from '@lorehelm/data-provider';
import type { ServerRequest } from '~/types';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '~/artifacts/persist';
import { personalSkillExecutionEnabled } from '~/sandbox/policy';
import { SkillExecutorClient } from '~/sandbox/client';
import { skillEvidence } from '~/sandbox/evidence';
import { WorkflowError } from './validation';
import { readWorkflowSandboxHealth } from './sandboxHealth';
import type { WorkflowNodeContext } from './runtime';
import {
  createBuiltinWorkflowTools,
  resolveBuiltinWorkflowTool,
  prepareBuiltinWorkflowTool,
  executeBuiltinWorkflowTool,
} from './plugins';
import { createWorkflowFileAccess } from './resources';
import type { WorkflowToolPackageResult } from './toolExecutor';

/** Uses the same private storage and Sandbox boundary as existing file execution. */
export function createWorkflowBuiltinAdapter(deps: {
  allowed: (req: ServerRequest) => Promise<boolean>;
  storage: (req: ServerRequest) => PrivateArtifactStorage;
  open: (
    req: ServerRequest,
    file: PrivateArtifactFile,
  ) => Promise<AsyncIterable<Buffer | Uint8Array>>;
}) {
  const client = new SkillExecutorClient();
  const authorize = async (req: ServerRequest) => {
    if (!personalSkillExecutionEnabled() || !(await deps.allowed(req)))
      throw new WorkflowError('WORKFLOW_CODE_FORBIDDEN', 403);
  };
  return {
    list: async (req: ServerRequest): Promise<WorkflowToolDescriptor[]> => {
      const canExecute = personalSkillExecutionEnabled() && (await deps.allowed(req));
      const health = canExecute ? await readWorkflowSandboxHealth(client, 'catalog') : undefined;
      return createBuiltinWorkflowTools({ canExecute, health }).filter(
        (tool) => tool.ref.operation !== 'pptx.generate',
      );
    },
    resolve: async (
      req: ServerRequest,
      ref: WorkflowToolReference,
      options?: { signal: AbortSignal; onRecovery: () => Promise<void>; callId: string },
    ): Promise<WorkflowToolDescriptor> => {
      await authorize(req);
      const health = await readWorkflowSandboxHealth(client, ref.operation, {
        ...options,
        onRecovery: async () => {
          await authorize(req);
          await options?.onRecovery();
        },
      });
      const descriptor = resolveBuiltinWorkflowTool(ref, { canExecute: true, health });
      if (descriptor.dependency.status !== 'READY')
        throw new WorkflowError(
          descriptor.dependency.reason || 'WORKFLOW_BUILTIN_UNAVAILABLE',
          503,
        );
      if (options && ref.imageId && ref.imageId !== descriptor.ref.imageId)
        throw new WorkflowError('WORKFLOW_PYTHON_IMAGE_CHANGED', 409);
      return descriptor;
    },
    prepare: (req: ServerRequest, ref: WorkflowToolReference): Promise<WorkflowToolReference> =>
      prepareBuiltinWorkflowTool(ref, () => authorize(req), client),
    execute: async (
      req: ServerRequest,
      ref: WorkflowToolReference,
      ctx: WorkflowNodeContext,
      check: () => Promise<void>,
    ): Promise<{
      output: Omit<WorkflowToolPackageResult, 'files'>;
      files: PrivateArtifactFile[];
    }> => {
      const storage = deps.storage(req);
      const access = createWorkflowFileAccess({
        req,
        storage,
        open: (file) => deps.open(req, file),
      });
      const { files, ...output } = await executeBuiltinWorkflowTool(ref, {
        identity: ctx.identity,
        workflowId: ctx.workflowId,
        versionId: ctx.versionId,
        runId: ctx.runId,
        nodeId: ctx.nodeId,
        idempotencyKey: ctx.idempotencyKey,
        inputs: ctx.inputs,
        ...(ref.operation === 'data.radar' ? { evidence: skillEvidence(req.body) } : {}),
        signal: ctx.signal,
        storage,
        ...access,
        authorize: async () => {
          await check();
          await authorize(req);
        },
        client,
      });
      return { output, files };
    },
  };
}
