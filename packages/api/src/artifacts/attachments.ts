import type { PrivateArtifactFile } from './persist';

export type ArtifactExecution = {
  tenantId: string;
  userId: string;
  conversationId: string;
  messageId: string;
  toolCallId: string;
};
type Receipt = { execution: ArtifactExecution; files: PrivateArtifactFile[]; emitted: boolean };
const requests = new WeakMap<object, Map<string, Receipt>>();

export async function collectArtifactAttachments(
  scope: object,
  toolCallId: string,
  metadata: { thread_id?: string; run_id?: string },
  artifactPromises: Promise<unknown>[],
  emit: (file: PrivateArtifactFile) => void | Promise<void>,
): Promise<void> {
  const receipt = requests.get(scope)?.get(toolCallId);
  if (
    !receipt ||
    receipt.emitted ||
    metadata.thread_id !== receipt.execution.conversationId ||
    metadata.run_id !== receipt.execution.messageId
  )
    return;
  receipt.emitted = true;
  for (const file of receipt.files) {
    const attachment = { ...file, toolCallId };
    artifactPromises.push(Promise.resolve(attachment));
    try {
      await emit(attachment);
    } catch {
      // Private files remain persistable when the SSE consumer disconnects.
    }
  }
}

export function registerPrivateArtifactAttachments(
  scope: object,
  execution: ArtifactExecution,
  files: PrivateArtifactFile[],
): void {
  if (
    files.some(
      (file) =>
        file.tenantId !== execution.tenantId ||
        String(file.user) !== execution.userId ||
        file.conversationId !== execution.conversationId ||
        file.messageId !== execution.messageId,
    )
  )
    throw new Error('ARTIFACT_SCOPE_MISMATCH');
  const request = requests.get(scope) ?? new Map<string, Receipt>();
  if (request.has(execution.toolCallId)) throw new Error('ARTIFACT_CALL_ID_REUSED');
  request.set(execution.toolCallId, { execution, files: [...files], emitted: false });
  requests.set(scope, request);
}
