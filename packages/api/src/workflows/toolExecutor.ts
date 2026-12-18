import { createHash, randomUUID } from 'node:crypto';
import type { WorkflowExecutionIdentity, WorkflowValue } from '@lorehelm/data-provider';
import type { SandboxBinding, SandboxFile, SandboxHealth } from '../sandbox/contract';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '../artifacts/persist';
import type { WorkflowPythonClient } from './python';
import { SANDBOX_PROFILE } from '../sandbox/contract';
import { SkillExecutorClient } from '../sandbox/client';
import { ARTIFACT_MIMES, artifactExtension } from '../artifacts/formats';
import { validateArtifactBytes } from '../artifacts/validate';
import { persistPrivateArtifact } from '../artifacts/persist';
import { assertSafeValue, WorkflowError } from './validation';
import { assertWorkflowPythonHealth } from './python';
import { readWorkflowSandboxHealth } from './sandboxHealth';

export type WorkflowToolFileRef = Pick<
  PrivateArtifactFile,
  'file_id' | 'filename' | 'type' | 'bytes'
> & { sha256: string };
export type WorkflowToolPackageResult = {
  result: WorkflowValue;
  artifacts: WorkflowToolFileRef[];
  files: PrivateArtifactFile[];
};
export type WorkflowToolPackageInput = {
  identity: WorkflowExecutionIdentity;
  workflowId: string;
  versionId: string;
  runId: string;
  nodeId: string;
  idempotencyKey?: string;
  imageId: string;
  signal: AbortSignal;
  authorize: () => Promise<void>;
  storage: PrivateArtifactStorage;
  package: { id: string; version: string; digest: string; files: SandboxFile[]; code: string };
  inputs: SandboxFile[];
  outputs: Array<{ path: string; filename: string }>;
  client?: WorkflowPythonClient;
  validateHealth?: (health: SandboxHealth) => void;
  validateResult?: (result: WorkflowValue) => void;
};

function checkFiles(files: SandboxFile[], maxBytes: number): void {
  const names = new Set<string>();
  let total = 0;
  if (files.length > 512) throw new WorkflowError('WORKFLOW_TOOL_PACKAGE_INVALID');
  for (const file of files) {
    if (
      !file.path ||
      file.path.length > 240 ||
      names.has(file.path) ||
      file.path.startsWith('/') ||
      /[\\:\x00-\x1f]/.test(file.path) ||
      file.path.split('/').some((part) => !part || part === '.' || part === '..')
    )
      throw new WorkflowError('WORKFLOW_TOOL_PACKAGE_INVALID');
    names.add(file.path);
    const bytes = Buffer.from(file.bytes, 'base64');
    total += bytes.length;
    if (
      bytes.toString('base64') !== file.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== file.sha256 ||
      total > maxBytes
    )
      throw new WorkflowError('WORKFLOW_TOOL_PACKAGE_INVALID');
  }
}

/** Common immutable Python package boundary for curated builtin documents and spreadsheets. */
export async function executeWorkflowToolPackage(
  input: WorkflowToolPackageInput,
): Promise<WorkflowToolPackageResult> {
  if (
    !input.identity.tenantId ||
    !input.identity.userId ||
    !input.identity.assistantId ||
    !input.identity.conversationId ||
    !input.identity.messageId ||
    !input.workflowId ||
    !input.versionId ||
    !input.runId ||
    !input.nodeId ||
    (input.idempotencyKey !== undefined &&
      (!input.idempotencyKey || input.idempotencyKey.length > 512))
  )
    throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  if (
    !/^[a-f0-9]{64}$/.test(input.package.digest) ||
    !input.package.id ||
    input.package.id.length > 100 ||
    !input.package.version ||
    input.package.version.length > 100 ||
    !input.package.code ||
    Buffer.byteLength(input.package.code) > 64000 ||
    !input.package.files.length
  )
    throw new WorkflowError('WORKFLOW_TOOL_PACKAGE_INVALID');
  checkFiles(input.package.files, 20 * 1024 * 1024);
  checkFiles(input.inputs, 30 * 1024 * 1024);
  if (
    input.outputs.length > 8 ||
    new Set(input.outputs.map((output) => output.path)).size !== input.outputs.length ||
    input.outputs.some(
      (output) =>
        !artifactExtension(output.path) ||
        !artifactExtension(output.filename) ||
        output.path.startsWith('/') ||
        /[\\:\x00-\x1f]/.test(output.path + output.filename) ||
        output.path.split('/').some((part) => !part || part === '.' || part === '..') ||
        /[\/]/.test(output.filename) ||
        output.filename.length > 200,
    )
  )
    throw new WorkflowError('WORKFLOW_TOOL_OUTPUT_INVALID');
  const client = input.client ?? new SkillExecutorClient();
  if (!client.configured()) throw new WorkflowError('WORKFLOW_SANDBOX_NOT_CONFIGURED', 503);
  const timeout = AbortSignal.timeout(105000);
  const signal = AbortSignal.any([input.signal, timeout]);
  const jobId = randomUUID();
  const check = async () => {
    signal.throwIfAborted();
    await input.authorize();
    signal.throwIfAborted();
  };
  const checkReadiness = async (stage: 'before-create' | 'before-execute') => {
    const health = await readWorkflowSandboxHealth(client, input.package.id, {
      signal,
      jobId,
      stage,
    });
    assertWorkflowPythonHealth(health, input.imageId);
    input.validateHealth?.(health);
  };
  await check();
  await checkReadiness('before-create');
  const packageKey = createHash('sha256')
    .update(JSON.stringify([input.workflowId, input.versionId, input.nodeId, input.idempotencyKey]))
    .digest('hex');
  const binding: SandboxBinding = {
    tenantId: input.identity.tenantId,
    userId: input.identity.userId,
    conversationId: input.identity.conversationId,
    messageId: input.identity.messageId,
    requestId: input.runId,
    installationId: `workflow-${createHash('sha256').update(input.workflowId).digest('hex')}`,
    packageId: input.package.id,
    version: input.package.version,
    digest: input.package.digest,
    profile: SANDBOX_PROFILE,
    imageId: input.imageId,
  };
  const toolCallId = `tool-${packageKey}`;
  let dispatched = false;
  let received = false;
  let failure: unknown;
  let result: WorkflowValue = null;
  const staged: Array<{ path: string; bytes: Buffer; sha256: string }> = [];
  try {
    await check();
    await client.create(
      {
        jobId,
        binding,
        profile: SANDBOX_PROFILE,
        packageFiles: input.package.files,
        inputs: input.inputs,
      },
      signal,
    );
    await check();
    await checkReadiness('before-execute');
    await check();
    dispatched = true;
    const response = await client.execute(
      jobId,
      {
        binding,
        toolCallId,
        code: input.package.code,
        inputs: [],
        outputs: input.outputs.map((output) => output.path),
      },
      signal,
    );
    received = true;
    if (
      response.jobId !== jobId ||
      response.toolCallId !== toolCallId ||
      response.profile !== SANDBOX_PROFILE
    )
      throw new WorkflowError('WORKFLOW_TOOL_EXECUTION_UNKNOWN', 503);
    if (response.exitCode === 124) throw new WorkflowError('WORKFLOW_TIMED_OUT');
    if (response.exitCode !== 0 || response.truncated || response.failures.length)
      throw new WorkflowError('WORKFLOW_TOOL_EXECUTION_FAILED');
    result = JSON.parse(response.stdout) as WorkflowValue;
    assertSafeValue(result, 16000);
    input.validateResult?.(result);
    if (response.files.length !== input.outputs.length)
      throw new WorkflowError('WORKFLOW_TOOL_OUTPUT_INVALID');
    for (const artifact of response.files) {
      if (
        !input.outputs.some((output) => output.path === artifact.path) ||
        staged.some((output) => output.path === artifact.path)
      )
        throw new WorkflowError('WORKFLOW_TOOL_OUTPUT_INVALID');
      const bytes = Buffer.from(artifact.bytes, 'base64');
      if (
        bytes.toString('base64') !== artifact.bytes ||
        bytes.length > 10 * 1024 * 1024 ||
        createHash('sha256').update(bytes).digest('hex') !== artifact.sha256
      )
        throw new WorkflowError('WORKFLOW_TOOL_OUTPUT_INVALID');
      await validateArtifactBytes(bytes, {
        mimeType: ARTIFACT_MIMES[artifactExtension(artifact.path)!],
        size: bytes.length,
        sha256: artifact.sha256,
      });
      staged.push({ path: artifact.path, bytes, sha256: artifact.sha256 });
    }
    await check();
  } catch (error) {
    failure =
      error instanceof WorkflowError
        ? error
        : new WorkflowError(
            dispatched && !received
              ? 'WORKFLOW_TOOL_EXECUTION_UNKNOWN'
              : input.signal.aborted
                ? 'WORKFLOW_CANCELLED'
                : timeout.aborted
                  ? 'WORKFLOW_TIMED_OUT'
                  : 'WORKFLOW_TOOL_EXECUTION_FAILED',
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
  const committed: PrivateArtifactFile[] = [];
  const files: PrivateArtifactFile[] = [];
  const storage: PrivateArtifactStorage = {
    ...input.storage,
    create: async (file) => {
      const stored = await input.storage.create(file);
      if (stored?.filepath === file.filepath) committed.push(stored);
      return stored;
    },
  };
  try {
    for (const artifact of staged) {
      await check();
      files.push(
        await persistPrivateArtifact({
          identity: input.identity,
          key: JSON.stringify([
            input.identity.tenantId,
            input.identity.userId,
            input.runId,
            input.nodeId,
            input.idempotencyKey,
            artifact.path,
          ]),
          filename: input.outputs.find((output) => output.path === artifact.path)!.filename,
          bytes: artifact.bytes,
          storage,
          authorize: check,
          metadata: {
            sandbox: {
              jobId,
              installationId: binding.installationId,
              packageId: binding.packageId,
              version: binding.version,
              digest: binding.digest,
              profile: SANDBOX_PROFILE,
              sourceToolCallId: toolCallId,
              sha256: artifact.sha256,
              importedAt: new Date().toISOString(),
            },
          },
        }),
      );
    }
    await check();
  } catch (error) {
    // Only records created by this attempt are rolled back; prior files are never removed.
    const cleanup = await Promise.allSettled(
      committed.map(async (file) => {
        await input.storage.removeRecord(file);
        await input.storage.removeStored(file);
      }),
    );
    if (cleanup.some((item) => item.status === 'rejected'))
      throw new WorkflowError('WORKFLOW_TOOL_ARTIFACT_ROLLBACK_UNKNOWN', 503);
    throw error;
  }
  return {
    result,
    artifacts: files.map((file) => ({
      file_id: file.file_id,
      filename: file.filename,
      type: file.type,
      bytes: file.bytes,
      sha256: file.metadata!.sandbox!.sha256,
    })),
    files,
  };
}
