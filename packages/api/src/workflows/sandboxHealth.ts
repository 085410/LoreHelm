import { setTimeout as delay } from 'node:timers/promises';
import { logger } from '@lorehelm/data-schemas';
import type { SkillExecutorClient } from '../sandbox/client';
import { isTransientSandboxHealth, type SandboxHealth } from '../sandbox/contract';

const retryDelays = [0, 500, 1500, 3000, 5000, 6000, 7000];
const transientRequests = new Set([
  'SANDBOX_REQUEST_TIMEOUT',
  'SANDBOX_UNAVAILABLE',
  'SANDBOX_HTTP_502',
  'SANDBOX_HTTP_503',
  'SANDBOX_HTTP_504',
]);

/** Retry only the read-only readiness check. Never replay a job or accept an old success. */
export async function readWorkflowSandboxHealth(
  client: Pick<SkillExecutorClient, 'health' | 'configured'>,
  operation: string,
  options: {
    signal?: AbortSignal;
    onRecovery?: () => Promise<void>;
    callId?: string;
    jobId?: string;
    stage?: 'before-create' | 'before-execute';
  } = {},
): Promise<SandboxHealth | undefined> {
  const { signal, onRecovery, callId } = options;
  signal?.throwIfAborted();
  if (!client.configured()) return undefined;
  const started = Date.now();
  const deadline = AbortSignal.timeout(24000);
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let lastHealth: SandboxHealth | undefined;
  let requestError: string | undefined;
  let attempts = 0;
  let lastIssue: string | undefined;
  const record = (outcome: string) => {
    const checked = Date.parse(lastHealth?.checkedAt ?? '');
    logger.warn('[WorkflowSandboxHealth]', {
      event: 'workflow_sandbox_health',
      operation: /^[a-zA-Z0-9_.-]{1,100}$/.test(operation) ? operation : undefined,
      callId: callId && /^[a-zA-Z0-9_.-]{1,200}$/.test(callId) ? callId : undefined,
      jobId: options.jobId,
      stage: options.stage,
      outcome,
      attempts,
      observedAt: new Date().toISOString(),
      elapsedMs: Date.now() - started,
      requestError,
      probeReason:
        lastHealth && /^[A-Z0-9_]{1,100}$/.test(lastHealth.reason) ? lastHealth.reason : undefined,
      probeCheckedAt: Number.isFinite(checked) ? new Date(checked).toISOString() : undefined,
    });
  };
  for (const wait of retryDelays) {
    let health: SandboxHealth | undefined;
    try {
      if (wait) await delay(wait, undefined, { signal: bounded });
      bounded.throwIfAborted();
      attempts++;
      health = await client.health(bounded, attempts > 1);
      bounded.throwIfAborted();
      lastHealth = health;
      requestError = undefined;
    } catch (error) {
      signal?.throwIfAborted();
      if (deadline.aborted) {
        if (!requestError && !lastHealth) requestError = 'SANDBOX_REQUEST_TIMEOUT';
        break;
      }
      requestError =
        error instanceof Error && /^SANDBOX_[A-Z0-9_]+$/.test(error.message)
          ? error.message
          : 'SANDBOX_RESPONSE_INVALID';
    }
    if (health?.ready) {
      if (attempts > 1) {
        record('recovered');
        await onRecovery?.();
        signal?.throwIfAborted();
      }
      return health;
    }
    const retry = requestError
      ? transientRequests.has(requestError)
      : health && isTransientSandboxHealth(health.reason);
    if (!retry) {
      record('unavailable');
      return health;
    }
    const issue = requestError ?? health?.reason;
    if (issue !== lastIssue) record('retrying');
    lastIssue = issue;
  }
  record('exhausted');
  return lastHealth;
}
