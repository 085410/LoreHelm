import { createHash, randomUUID } from 'crypto';
import type {
  WorkflowExecutionIdentity,
  WorkflowObject,
  WorkflowValue,
} from '@lorehelm/data-provider';
import type { SandboxBinding, SandboxFile, SandboxHealth } from '../sandbox/contract';
import { SANDBOX_PROFILE, SANDBOX_PROTOCOL } from '../sandbox/contract';
import { SkillExecutorClient } from '../sandbox/client';
import { assertSafeValue, WorkflowError } from './validation';

export type WorkflowPythonClient = Pick<
  SkillExecutorClient,
  'configured' | 'health' | 'create' | 'execute' | 'cancel'
>;
export type WorkflowPythonInput = {
  identity: WorkflowExecutionIdentity;
  runId: string;
  workflowId: string;
  versionId: string;
  nodeId: string;
  code: string;
  imageId: string;
  inputs: WorkflowObject;
  signal: AbortSignal;
  timeoutMs?: number;
  authorize: () => Promise<void>;
  client?: WorkflowPythonClient;
};

const wrapper = [
  'import json as __rate_json',
  'from pathlib import Path as __rate_Path',
  "inputs = __rate_json.loads(__rate_Path('/inputs/data/input.json').read_text(encoding='utf-8'))",
  "exec(compile(__rate_Path('/skill/workflow.py').read_text(encoding='utf-8'), '/skill/workflow.py', 'exec'))",
].join('\n');

function sandboxFile(path: string, bytes: Buffer): SandboxFile {
  return {
    path,
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

export function assertWorkflowPythonHealth(
  health: SandboxHealth | undefined,
  imageId?: string,
): asserts health is SandboxHealth & { imageId: string } {
  if (
    !health?.ready ||
    health.protocol !== SANDBOX_PROTOCOL ||
    health.profile !== SANDBOX_PROFILE ||
    health.isolation !== 'gvisor' ||
    !['rootless', 'userns-remap'].includes(health.boundary ?? '') ||
    !/^sha256:[a-f0-9]{64}$/.test(health.imageId ?? '')
  )
    throw new WorkflowError('WORKFLOW_SANDBOX_NOT_READY', 503);
  const age = Date.now() - Date.parse(health.checkedAt);
  if (!Number.isFinite(age) || age < -30000 || age > 300000)
    throw new WorkflowError('WORKFLOW_SANDBOX_HEALTH_EXPIRED', 503);
  if (imageId !== undefined && health.imageId !== imageId)
    throw new WorkflowError('WORKFLOW_PYTHON_IMAGE_CHANGED', 409);
}

export async function executeWorkflowPython(input: WorkflowPythonInput): Promise<WorkflowValue> {
  const client = input.client ?? new SkillExecutorClient();
  if (!client.configured()) throw new WorkflowError('WORKFLOW_SANDBOX_NOT_CONFIGURED', 503);
  if (!/^sha256:[a-f0-9]{64}$/.test(input.imageId))
    throw new WorkflowError('WORKFLOW_PYTHON_IMAGE_REQUIRED', 409);
  if (!input.code || Buffer.byteLength(input.code, 'utf8') > 64000)
    throw new WorkflowError('WORKFLOW_PYTHON_CODE_INVALID');
  if (
    !input.identity.tenantId ||
    !input.identity.userId ||
    !input.identity.assistantId ||
    !input.identity.conversationId ||
    !input.identity.messageId ||
    !input.runId ||
    !input.workflowId ||
    !input.versionId ||
    !input.nodeId
  )
    throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  assertSafeValue(input.inputs);
  const timeout = AbortSignal.timeout(Math.min(110000, Math.max(100, input.timeoutMs ?? 100000)));
  const signal = AbortSignal.any([input.signal, timeout]);
  const check = async () => {
    signal.throwIfAborted();
    await input.authorize();
    signal.throwIfAborted();
  };
  await check();
  const health = await client.health();
  signal.throwIfAborted();
  assertWorkflowPythonHealth(health, input.imageId);
  const code = sandboxFile('workflow.py', Buffer.from(input.code, 'utf8'));
  const data = sandboxFile('data/input.json', Buffer.from(JSON.stringify(input.inputs), 'utf8'));
  const packageKey = createHash('sha256')
    .update(JSON.stringify([input.workflowId, input.versionId, input.nodeId]))
    .digest('hex');
  const binding: SandboxBinding = {
    tenantId: input.identity.tenantId,
    userId: input.identity.userId,
    requestId: input.runId,
    conversationId: input.identity.conversationId,
    messageId: input.identity.messageId,
    installationId: `workflow-${createHash('sha256').update(input.workflowId).digest('hex')}`,
    packageId: `workflow-${packageKey}`,
    digest: code.sha256,
    version: input.versionId,
    profile: SANDBOX_PROFILE,
    imageId: input.imageId,
  };
  const jobId = randomUUID();
  const toolCallId = `python-${packageKey}`;
  let requested = false;
  let received = false;
  let failure: Error | undefined;
  let output: WorkflowValue = null;
  try {
    await check();
    await client.create(
      { jobId, binding, profile: SANDBOX_PROFILE, packageFiles: [code], inputs: [data] },
      signal,
    );
    await check();
    requested = true;
    const result = await client.execute(
      jobId,
      { binding, toolCallId, code: wrapper, inputs: [], outputs: [] },
      signal,
    );
    received = true;
    if (
      result.jobId !== jobId ||
      result.toolCallId !== toolCallId ||
      result.profile !== SANDBOX_PROFILE
    )
      throw new WorkflowError('WORKFLOW_PYTHON_RECEIPT_INVALID');
    if (result.exitCode === 124) throw new WorkflowError('WORKFLOW_TIMED_OUT');
    if (result.exitCode !== 0) throw new WorkflowError('WORKFLOW_PYTHON_EXECUTION_FAILED');
    if (result.truncated || Buffer.byteLength(result.stdout, 'utf8') > 16000)
      throw new WorkflowError('WORKFLOW_PYTHON_OUTPUT_TOO_LARGE');
    if (result.failures.length || result.files.length)
      throw new WorkflowError('WORKFLOW_PYTHON_UNEXPECTED_ARTIFACT');
    try {
      output = JSON.parse(result.stdout) as WorkflowValue;
    } catch {
      throw new WorkflowError('WORKFLOW_PYTHON_JSON_REQUIRED');
    }
    assertSafeValue(output, 16000);
    await check();
  } catch (error) {
    if (error instanceof WorkflowError) failure = error;
    else if (input.signal.aborted) failure = new WorkflowError('WORKFLOW_CANCELLED');
    else if (timeout.aborted) failure = new WorkflowError('WORKFLOW_TIMED_OUT');
    else
      failure = new WorkflowError(
        requested && !received
          ? 'WORKFLOW_PYTHON_EXECUTION_UNKNOWN'
          : 'WORKFLOW_SANDBOX_UNAVAILABLE',
        503,
      );
  } finally {
    try {
      await client.cancel(jobId, binding);
    } catch {
      failure ??= new WorkflowError('WORKFLOW_SANDBOX_CLEANUP_UNKNOWN', 503);
    }
  }
  if (failure) throw failure;
  return output;
}
