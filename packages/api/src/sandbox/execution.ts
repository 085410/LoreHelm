import { createHash, randomUUID } from 'node:crypto';
import { sanitizeExecutionText } from '@lorehelm/data-provider';
import type { ExecutionStatus, PluginAudit } from '@lorehelm/data-provider';
import type { PluginOwner, PluginSnapshot, PersonalPluginService } from '~/plugins/service';
import type { SandboxFile, SandboxBinding } from './contract';
import type { PrivateArtifactStorage, PrivateArtifactFile } from '~/artifacts/persist';
import { auditEvent, executionTrace } from '~/agents/audit';
import { registerPrivateArtifactAttachments } from '~/artifacts/attachments';
import { persistPrivateArtifact } from '~/artifacts/persist';
import { SkillExecutorClient } from './client';
import { pluginExecutionReadiness } from './readiness';
import { skillEvidence, redactSkillOutput } from './evidence';
import { SANDBOX_PROFILE } from './contract';
import { skillExecutionEnvironment } from './environment';
import { registerSkillDelivery, revokeSkillDeliveries } from './delivery';

export type SkillExecutionDependencies = {
  allowed: () => Promise<boolean>;
  inputs: () => Promise<SandboxFile[]>;
  storage: PrivateArtifactStorage;
  client?: SkillExecutorClient;
  attachmentScope: object;
};
type Task = {
  jobId: string;
  owner: PluginOwner;
  binding: SandboxBinding;
  client: SkillExecutorClient;
  abort: AbortController;
  snapshot: PluginSnapshot;
  scope: object;
  steps: number;
  timer: ReturnType<typeof setTimeout>;
  unsubscribe?: () => void;
  closedReason?: string;
};
const scopes = new WeakMap<object, Map<string, Task>>();
const tasks = new Set<Task>();
export function skillExecutionEvent(
  task: Task,
  tc: string,
  stage: PluginAudit['stage'],
  status: ExecutionStatus,
  reason: string,
  executed: boolean | undefined,
  facts: Array<{ key: string; value: string | number | boolean }> = [],
  details: {
    errorSummary?: string;
    phase?: PluginAudit['executionPhase'];
    at?: string;
    outputs?: PrivateArtifactFile[];
  } = {},
): void {
  const { phase, at, errorSummary, outputs } = details;
  auditEvent(task.scope, {
    id: `plugin:${tc}:${stage}${phase && phase !== 'FINISHED' ? ':' + phase : ''}`,
    timestamp: at,
    type: 'PLUGIN',
    toolCallId: tc,
    title: task.snapshot.name,
    status,
    executed,
    shortSummary: reason,
    facts: [
      { key: 'codeExecutionAllowed', value: true },
      { key: 'executionBackendReady', value: 'READY' },
      { key: 'pluginDependenciesReady', value: true },
      ...facts,
    ],
    plugin: {
      source: 'PERSONAL_PLUGIN',
      profile: task.binding.profile,
      imageId: task.binding.imageId,
      outputs: outputs?.map((file) => ({
        fileId: file.file_id,
        filename: sanitizeExecutionText(file.filename, 200),
      })),
      installationId: task.snapshot.installationId,
      packageId: task.snapshot.packageId,
      version: task.snapshot.version,
      digest: task.snapshot.digest,
      jobId: task.jobId,
      stage,
      reason,
      executionPhase: phase,
      errorSummary: errorSummary
        ? sanitizeExecutionText(
            errorSummary.replace(/\/(?:[^\s:/]+\/)+[^\s:]+/g, '[路径已隐藏]'),
            1200,
          )
        : undefined,
    },
  });
}
async function close(task: Task, reason = 'SANDBOX_TASK_CLOSED'): Promise<void> {
  if (!tasks.has(task)) return;
  task.closedReason = reason;
  task.abort.abort();
  tasks.delete(task);
  // Retain a request-scoped tombstone. A sealed/exhausted task must not be
  // recreated by another tool call for the same installation in this request.
  clearTimeout(task.timer);
  task.unsubscribe?.();
  await task.client.cancel(task.jobId, task.binding).catch(() => undefined);
}
export async function cancelSkillTasks(owner: PluginOwner, id: string): Promise<void> {
  revokeSkillDeliveries(owner, id);
  await Promise.all(
    [...tasks]
      .filter(
        (task) =>
          task.owner.tenantId === owner.tenantId &&
          task.owner.userId === owner.userId &&
          task.snapshot.installationId === id,
      )
      .map((task) => close(task, 'PLUGIN_DISABLED')),
  );
}
export async function closeSkillExecutionScope(scope: object): Promise<void> {
  await Promise.all([...(scopes.get(scope)?.values() ?? [])].map((task) => close(task)));
}
async function executePersonalSkillCore(input: {
  service: PersonalPluginService;
  owner: PluginOwner;
  snapshot: PluginSnapshot;
  scope: object;
  dependencies: SkillExecutionDependencies;
  toolCallId: string;
  code: string;
  outputs: string[];
  signal?: AbortSignal;
}): Promise<{ content: string; files: PrivateArtifactFile[]; exitCode: number }> {
  const { owner, snapshot, scope, service, dependencies: deps, toolCallId: tc, signal } = input;
  const client = deps.client ?? new SkillExecutorClient();
  const authorize = async () => {
    signal?.throwIfAborted();
    const row = await service.installation(owner, snapshot.installationId);
    if (!row.enabled) throw new Error('PLUGIN_DISABLED');
    if (!(await deps.allowed())) throw new Error('SKILL_EXECUTION_DENIED');
  };
  await authorize();
  const pack = await service.executionPackage(owner, snapshot);
  const health = await client.health();
  const readiness = pluginExecutionReadiness(pack.files, pack.requirements, health);
  if (!readiness.ready) throw new Error(readiness.reasons[0]);
  if (!health?.imageId || !/^sha256:[a-f0-9]{64}$/.test(health.imageId))
    throw new Error('SANDBOX_PROFILE_MISMATCH');
  const trace = executionTrace(scope);
  if (!trace?.requestId || !trace.conversationId || !trace.messageId)
    throw new Error('SKILL_EXECUTION_IDENTITY_REQUIRED');
  const map = scopes.get(scope) ?? new Map<string, Task>();
  scopes.set(scope, map);
  let task = map.get(snapshot.installationId);
  if (task?.closedReason) throw new Error(task.closedReason);
  const inputs = [...(await deps.inputs()), ...skillEvidence(scope)];
  if (!task) {
    const launches = launched.get(scope) ?? 0;
    if (launches >= 4) throw new Error('SANDBOX_JOB_LIMIT');
    launched.set(scope, launches + 1);
    const binding: SandboxBinding = {
      ...owner,
      requestId: trace.requestId,
      conversationId: trace.conversationId,
      messageId: trace.messageId,
      parentMessageId: trace.parentMessageId,
      installationId: snapshot.installationId,
      packageId: snapshot.packageId,
      digest: snapshot.digest,
      version: snapshot.version,
      profile: SANDBOX_PROFILE,
      imageId: health.imageId,
    };
    const abort = new AbortController();
    const timer = setTimeout(() => {
      if (task) void close(task);
    }, 900000);
    timer.unref();
    task = { jobId: randomUUID(), binding, owner, snapshot, client, abort, scope, steps: 0, timer };
    map.set(snapshot.installationId, task);
    tasks.add(task);
    const abortTask = () => {
      if (task) void close(task);
    };
    signal?.addEventListener('abort', abortTask, { once: true });
    task.unsubscribe = () => signal?.removeEventListener('abort', abortTask);
    try {
      await client.create(
        {
          jobId: task.jobId,
          binding,
          profile: SANDBOX_PROFILE,
          packageFiles: [...pack.files].map(([path, bytes]) => ({
            path,
            bytes: bytes.toString('base64'),
            sha256: createHash('sha256').update(bytes).digest('hex'),
          })),
          inputs,
        },
        AbortSignal.any([abort.signal, ...(signal ? [signal] : [])]),
      );
    } catch (error) {
      await close(task);
      throw error;
    }
  }
  const selected = task;
  const combined = AbortSignal.any([selected.abort.signal, ...(signal ? [signal] : [])]);
  let requested = false;
  let started = false;
  let finished = false;
  try {
    await authorize();
    combined.throwIfAborted();
    if (++selected.steps > 6) throw new Error('SANDBOX_JOB_LIMIT');
    skillExecutionEvent(
      selected,
      tc,
      'EXECUTION',
      'DISCOVERED',
      'SKILL_EXECUTION_REQUESTED',
      false,
      [
        {
          key: 'historicalDataInputs',
          value: inputs.filter((file) => file.path.startsWith('data/history-')).length,
        },
        {
          key: 'currentDataInputs',
          value: inputs.filter(
            (file) => file.path.startsWith('data/') && !file.path.startsWith('data/history-'),
          ).length,
        },
      ],
      { phase: 'REQUESTED' },
    );
    requested = true;
    const result = await client.execute(
      selected.jobId,
      {
        binding: selected.binding,
        toolCallId: tc,
        code: input.code,
        inputs,
        outputs: input.outputs,
      },
      combined,
    );
    started = true;
    await authorize();
    combined.throwIfAborted();
    skillExecutionEvent(
      selected,
      tc,
      'EXECUTION',
      'SUCCESS_NO_DATA',
      'SKILL_EXECUTION_STARTED',
      true,
      [],
      { phase: 'STARTED', at: result.startedAt },
    );
    let executionReason = 'SKILL_EXECUTION_FAILED';
    if (result.exitCode === 0) executionReason = 'SKILL_EXECUTION_FINISHED';
    if (result.exitCode === 124) executionReason = 'SKILL_EXECUTION_TIMEOUT';
    skillExecutionEvent(
      selected,
      tc,
      'EXECUTION',
      result.exitCode === 0 ? 'SUCCESS_WITH_DATA' : 'FAILED',
      executionReason,
      true,
      [
        { key: 'exitCode', value: result.exitCode },
        { key: 'outputTruncated', value: result.truncated },
      ],
      {
        errorSummary: result.exitCode === 0 ? undefined : result.stderr,
        phase: 'FINISHED',
        at: result.finishedAt,
      },
    );
    finished = true;
    const files: PrivateArtifactFile[] = [];
    const timedOut = result.exitCode === 124;
    const executionFailed = result.exitCode !== 0;
    const failures = [
      ...result.failures,
      ...(executionFailed ? [timedOut ? 'EXECUTION_TIMEOUT' : 'EXECUTION_FAILED'] : []),
    ];
    // A file left by a failing script is scratch, even if its ZIP/MIME is valid.
    // Keep the task open for correction, but publish only a successful call's outputs.
    // Exit-zero partial exports (e.g. DOCX available, PDF absent) remain supported.
    for (const file of executionFailed ? [] : result.files) {
      try {
        if (!input.outputs.includes(file.path)) throw new Error('UNDECLARED_OUTPUT');
        const bytes = Buffer.from(file.bytes, 'base64');
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        if (sha256 !== file.sha256 || bytes.toString('base64') !== file.bytes)
          throw new Error('FILE_DIGEST_MISMATCH');
        files.push(
          await persistPrivateArtifact({
            identity: selected.binding,
            key: JSON.stringify([selected.binding, selected.jobId, tc, file.path]),
            filename: file.path.split('/').pop()!,
            bytes,
            authorize: async () => {
              await authorize();
              combined.throwIfAborted();
            },
            storage: deps.storage,
            metadata: {
              sandbox: {
                jobId: selected.jobId,
                installationId: snapshot.installationId,
                packageId: snapshot.packageId,
                version: snapshot.version,
                digest: snapshot.digest,
                profile: SANDBOX_PROFILE,
                sourceToolCallId: tc,
                sha256,
                importedAt: new Date().toISOString(),
              },
            },
          }),
        );
      } catch (error) {
        const reason =
          error instanceof Error &&
          ['XLSX_FORMULA_RESULTS_MISSING', 'XLSX_FORMULA_ERROR'].includes(error.message)
            ? error.message
            : 'ARTIFACT_VALIDATION_FAILED';
        failures.push(file.path + ':' + reason);
      }
    }
    if (input.outputs.length) {
      await authorize();
      combined.throwIfAborted();
      let artifactStatus: ExecutionStatus = 'FAILED';
      if (files.length) artifactStatus = failures.length ? 'PARTIAL' : 'SUCCESS_WITH_DATA';
      skillExecutionEvent(
        selected,
        tc,
        'ARTIFACT',
        artifactStatus,
        files.length ? 'SKILL_ARTIFACT_PERSISTED' : 'SKILL_ARTIFACT_FAILED',
        false,
        [{ key: 'savedFiles', value: files.length }],
        { outputs: files, errorSummary: failures.length ? failures.join('\n') : undefined },
      );
      if (files.length) {
        registerPrivateArtifactAttachments(
          deps.attachmentScope,
          {
            ...selected.binding,
            toolCallId: tc,
          },
          files,
        );
        registerSkillDelivery(
          scope,
          selected.binding,
          selected.jobId,
          tc,
          snapshot.name,
          files,
          signal,
        );
      }
      if (result.exitCode === 0 && !failures.length && files.length === input.outputs.length)
        await close(selected);
    }
    if (timedOut) await close(selected, 'SKILL_EXECUTION_TIMEOUT');
    else if (selected.steps >= 6 && tasks.has(selected)) await close(selected, 'SANDBOX_JOB_LIMIT');
    return {
      files,
      exitCode: result.exitCode,
      content: JSON.stringify({
        jobId: selected.jobId,
        profile: result.profile,
        exitCode: result.exitCode,
        stdout: redactSkillOutput(result.stdout),
        stderr: redactSkillOutput(result.stderr),
        truncated: result.truncated,
        files: files.map((file) => ({ file_id: file.file_id, filename: file.filename })),
        failures,
        taskState: tasks.has(selected) ? 'OPEN_FOR_REPAIR' : 'CLOSED',
        callsRemaining: tasks.has(selected) ? Math.max(0, 6 - selected.steps) : 0,
        delivery: files.length ? 'PRIVATE_FILES_SAVED_ATTACHMENT_PENDING' : 'NO_FILES_DELIVERED',
        // A real error should guide bounded repair, rather than consuming the
        // remaining calls guessing libraries in a different Python interpreter.
        executionEnvironment: result.exitCode !== 0 ? skillExecutionEnvironment(health) : undefined,
      }),
    };
  } catch (error) {
    const cancelled = combined.aborted;
    let executed: boolean | undefined = false;
    if (!finished && started) executed = true;
    else if (!started && requested) executed = undefined;
    const reason =
      error instanceof Error && /^SANDBOX_[A-Z_0-9]+$/.test(error.message)
        ? error.message
        : 'SKILL_EXECUTION_FAILED';
    skillExecutionEvent(
      selected,
      tc,
      finished ? 'ARTIFACT' : 'EXECUTION',
      requested ? 'FAILED' : 'BLOCKED',
      cancelled ? 'PLUGIN_CANCELLED' : reason,
      executed,
      requested && !started ? [{ key: 'executionState', value: 'UNKNOWN' }] : [],
    );
    await close(selected, cancelled ? 'PLUGIN_CANCELLED' : reason);
    throw error;
  }
}

const locks = new WeakMap<object, Set<string>>();
const launched = new WeakMap<object, number>();
export async function executePersonalSkill(
  input: Parameters<typeof executePersonalSkillCore>[0],
): Promise<{ content: string; files: PrivateArtifactFile[]; exitCode: number }> {
  const active = locks.get(input.scope) ?? new Set<string>();
  locks.set(input.scope, active);
  if (active.has(input.snapshot.installationId)) throw new Error('SANDBOX_JOB_BUSY');
  active.add(input.snapshot.installationId);
  try {
    return await executePersonalSkillCore(input);
  } finally {
    active.delete(input.snapshot.installationId);
  }
}
