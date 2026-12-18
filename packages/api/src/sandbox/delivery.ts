import type { ExecutionTrace, ExecutionEvent } from '@lorehelm/data-provider';
import { readExecutionTrace, sanitizeExecutionText } from '@lorehelm/data-provider';
import { auditEvent } from '~/agents/audit';
import type { PrivateArtifactFile } from '~/artifacts/persist';
import type { SandboxBinding } from './contract';

type Delivery = {
  scope: object;
  binding: SandboxBinding;
  jobId: string;
  toolCallId: string;
  name: string;
  files: PrivateArtifactFile[];
  signal?: AbortSignal;
};
const deliveries = new Map<string, Delivery[]>();
const key = (tenant: string, user: string, message: string) =>
  JSON.stringify([tenant, user, message]);
export function revokeSkillDeliveries(
  owner: { tenantId: string; userId: string },
  installationId: string,
): void {
  for (const [identity, receipts] of deliveries) {
    const remaining = receipts.filter(
      ({ binding }) =>
        binding.tenantId !== owner.tenantId ||
        binding.userId !== owner.userId ||
        binding.installationId !== installationId,
    );
    if (remaining.length) deliveries.set(identity, remaining);
    else deliveries.delete(identity);
  }
}
export function registerSkillDelivery(
  scope: object,
  binding: SandboxBinding,
  jobId: string,
  toolCallId: string,
  name: string,
  files: PrivateArtifactFile[],
  signal?: AbortSignal,
): void {
  const identity = key(binding.tenantId, binding.userId, binding.messageId);
  deliveries.set(identity, [
    ...(deliveries.get(identity) ?? []),
    { scope, binding, jobId, toolCallId, name, files, signal },
  ]);
  const registered = deliveries.get(identity);
  const timer = setTimeout(() => {
    if (deliveries.get(identity) === registered) deliveries.delete(identity);
  }, 900000);
  timer.unref();
}
type Message = {
  messageId?: string;
  conversationId?: string;
  user?: { toString(): string } | string;
  tenantId?: string;
  isCreatedByUser?: boolean;
  attachments?: Array<{ file_id?: string }>;
  metadata?: { executionTrace?: ExecutionTrace; [name: string]: unknown };
  [name: string]: unknown;
};
export async function saveWithSkillDelivery<T>(input: {
  tenantId: string;
  userId: string;
  message: Message;
  save: (message: Message) => Promise<T>;
}): Promise<T> {
  const message = input.message;
  if (
    !message.messageId ||
    message.isCreatedByUser !== false ||
    (message.user && message.user.toString() !== input.userId) ||
    (message.tenantId && message.tenantId !== input.tenantId)
  )
    return input.save(message);
  const identity = key(input.tenantId, input.userId, message.messageId);
  const pending = deliveries.get(identity);
  const trace = message.metadata?.executionTrace;
  if (
    !pending?.length ||
    !trace ||
    trace.messageId !== message.messageId ||
    trace.conversationId !== message.conversationId
  )
    return input.save(message);
  const attachments = new Set(message.attachments?.map((file) => file.file_id));
  const matched = pending.filter(
    (receipt) =>
      !receipt.signal?.aborted &&
      receipt.binding.requestId === trace.requestId &&
      receipt.binding.conversationId === message.conversationId &&
      (!receipt.binding.parentMessageId ||
        (receipt.binding.parentMessageId === trace.parentMessageId &&
          receipt.binding.parentMessageId === message.parentMessageId)) &&
      receipt.files.every((file) => attachments.has(file.file_id)),
  );
  if (!matched.length) return input.save(message);
  const events: ExecutionEvent[] = [...trace.events];
  for (const receipt of matched) {
    const id = `plugin:${receipt.toolCallId}:DELIVERY`;
    if (events.some((event) => event.id === id)) continue;
    if (events.length >= 512) continue;
    events.push({
      id,
      sequence: Math.max(0, ...events.map((event) => event.sequence)) + 1,
      timestamp: new Date().toISOString(),
      type: 'PLUGIN',
      title: sanitizeExecutionText(receipt.name),
      status: 'SUCCESS_WITH_DATA',
      executed: false,
      toolCallId: receipt.toolCallId,
      shortSummary: 'SKILL_ATTACHMENT_PERSISTED',
      responsibilityHint: 'LOREHELM_RUNTIME',
      entities: [],
      facts: [{ key: 'attachmentCount', value: receipt.files.length }],
      plugin: {
        source: 'PERSONAL_PLUGIN',
        profile: receipt.binding.profile,
        imageId: receipt.binding.imageId,
        outputs: receipt.files.map((file) => ({
          fileId: file.file_id,
          filename: sanitizeExecutionText(file.filename, 200),
        })),
        installationId: receipt.binding.installationId,
        packageId: receipt.binding.packageId,
        version: receipt.binding.version,
        digest: receipt.binding.digest,
        jobId: receipt.jobId,
        stage: 'DELIVERY',
        reason: 'SKILL_ATTACHMENT_PERSISTED',
      },
    });
  }
  const savedTrace = {
    ...trace,
    truncated: trace.truncated || events.length >= 512,
    revision: trace.revision + 1,
    events,
  };
  const decorated = { ...message, metadata: { ...message.metadata, executionTrace: savedTrace } };
  const result = await input.save(decorated);
  if (result == null) throw new Error('SKILL_MESSAGE_PERSISTENCE_FAILED');
  // A generation fence can return an existing terminal document without applying
  // this write. Confirm the actual database acknowledgement, never the proposal.
  const acknowledged = result as Message;
  const confirmed = readExecutionTrace(acknowledged.metadata?.executionTrace);
  const savedAttachments = new Set(acknowledged.attachments?.map((file) => file.file_id));
  if (
    acknowledged.messageId !== message.messageId ||
    acknowledged.conversationId !== message.conversationId ||
    acknowledged.user?.toString() !== input.userId ||
    acknowledged.tenantId !== input.tenantId ||
    !confirmed ||
    confirmed.requestId !== trace.requestId
  )
    return result;
  const accepted = matched.filter(
    (receipt) =>
      receipt.files.every((file) => savedAttachments.has(file.file_id)) &&
      confirmed.events.some(
        (event) =>
          event.id === `plugin:${receipt.toolCallId}:DELIVERY` &&
          event.status === 'SUCCESS_WITH_DATA' &&
          event.plugin?.jobId === receipt.jobId,
      ),
  );
  if (accepted.length !== matched.length) return result;
  if (message.metadata) message.metadata.executionTrace = confirmed;
  // Publish only after commit. Retain receipts through partial writes so a final
  // snapshot assembled before this acknowledgement cannot erase delivery history.
  for (const receipt of accepted) {
    const event = confirmed.events.find(
      (value) => value.id === `plugin:${receipt.toolCallId}:DELIVERY`,
    )!;
    auditEvent(receipt.scope, event);
  }
  if (message.unfinished !== true && trace.status !== 'RUNNING') {
    const remaining = (deliveries.get(identity) ?? []).filter(
      (receipt) => !accepted.includes(receipt),
    );
    if (remaining.length) deliveries.set(identity, remaining);
    else deliveries.delete(identity);
  }
  return result;
}
