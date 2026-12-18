import { createHash, randomUUID } from 'node:crypto';
import { EModelEndpoint, workflowValueSchema } from '@lorehelm/data-provider';
import type {
  AgentWorkbenchDebugResult,
  OriginalFileMetadata,
  WorkflowValue,
} from '@lorehelm/data-provider';
import type { MessageMethods, ConversationMethods } from '@lorehelm/data-schemas';
import type { ServerRequest } from '~/types';
import type { NormalChatKnowledgeBaseDependencies } from '~/knowledgeBases/chat';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '~/artifacts/persist';
import {
  resolveNormalChatKnowledgeBaseAccess,
  resolveNormalChatKnowledgeContext,
} from '~/knowledgeBases/chat';
import { WorkflowError } from './validation';

export function createWorkflowKnowledge(deps: NormalChatKnowledgeBaseDependencies): {
  checkKnowledge: (req: ServerRequest, ids: string[]) => Promise<void>;
  knowledge: (
    req: ServerRequest,
    ids: string[],
    query: string,
    signal: AbortSignal,
  ) => Promise<WorkflowValue>;
} {
  const checkKnowledge = async (req: ServerRequest, ids: string[]) => {
    if (!req.user?.tenantId || !req.user.id)
      throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
    for (const knowledgeBaseId of ids) {
      const access = await resolveNormalChatKnowledgeBaseAccess(deps, {
        tenantId: req.user.tenantId,
        userId: req.user.id,
        knowledgeBaseId,
      });
      if (!access) throw new WorkflowError('WORKFLOW_KNOWLEDGE_FORBIDDEN', 403);
    }
  };
  return {
    checkKnowledge,
    knowledge: async (
      req: ServerRequest,
      ids: string[],
      query: string,
      signal: AbortSignal,
    ): Promise<WorkflowValue> => {
      await checkKnowledge(req, ids);
      const evidence = [];
      for (const knowledgeBaseId of ids) {
        signal.throwIfAborted();
        const result = await resolveNormalChatKnowledgeContext(deps, {
          tenantId: req.user!.tenantId!,
          userId: req.user!.id,
          knowledgeBaseId,
          query,
          signal,
        });
        await checkKnowledge(req, [knowledgeBaseId]);
        evidence.push({ knowledgeBaseId, ...result });
      }
      return workflowValueSchema.parse(JSON.parse(JSON.stringify(evidence)));
    },
  };
}

export function createWorkflowFileAccess(input: {
  req: ServerRequest;
  storage: PrivateArtifactStorage;
  open: (file: PrivateArtifactFile) => Promise<AsyncIterable<Buffer | Uint8Array>>;
}) {
  const find = async (fileId: string) => {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(fileId))
      throw new WorkflowError('WORKFLOW_FILE_FORBIDDEN', 403);
    const file = await input.storage.find(fileId);
    const expiry = file?.expiredAt || file?.expiresAt;
    const expiryTime = expiry instanceof Date ? expiry.getTime() : Date.parse(String(expiry));
    if (
      !file ||
      file.tenantId !== input.req.user?.tenantId ||
      String(file.user) !== input.req.user?.id ||
      (expiry != null && (!Number.isFinite(expiryTime) || expiryTime <= Date.now()))
    )
      throw new WorkflowError('WORKFLOW_FILE_FORBIDDEN', 403);
    return file;
  };
  const source = (file: PrivateArtifactFile) => {
    const original = (
      file.metadata as PrivateArtifactFile['metadata'] & { original?: OriginalFileMetadata }
    )?.original;
    const admitted =
      file.source === 'text' && original
        ? {
            ...file,
            source: original.source,
            filepath: original.filepath,
            bytes: original.bytes,
            type: original.type,
          }
        : file;
    const digest =
      file.source === 'text' && original ? original.sha256 : file.metadata?.sandbox?.sha256;
    if (
      admitted.source !== 'local' ||
      typeof admitted.filepath !== 'string' ||
      !admitted.filepath ||
      !Number.isSafeInteger(admitted.bytes) ||
      admitted.bytes < 0 ||
      admitted.bytes > 10 * 1024 * 1024 ||
      typeof admitted.type !== 'string' ||
      (file.source === 'text' && (!digest || !/^[a-f0-9]{64}$/.test(digest))) ||
      (digest !== undefined && !/^[a-f0-9]{64}$/.test(digest))
    )
      throw new WorkflowError('WORKFLOW_DOCUMENT_ORIGINAL_REQUIRED', 409);
    return {
      file: admitted,
      digest,
      fingerprint: JSON.stringify([
        admitted.filename,
        admitted.filepath,
        admitted.type,
        admitted.bytes,
        digest,
      ]),
    };
  };
  return {
    authorizeFile: async (fileId: string): Promise<void> => {
      await find(fileId);
    },
    loadFile: async (fileId: string): Promise<{ file: PrivateArtifactFile; bytes: Buffer }> => {
      const admitted = source(await find(fileId));
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of await input.open(admitted.file)) {
        size += chunk.length;
        if (size > 10 * 1024 * 1024) throw new WorkflowError('WORKFLOW_FILE_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
      }
      const bytes = Buffer.concat(chunks);
      if (
        size !== admitted.file.bytes ||
        (admitted.digest && createHash('sha256').update(bytes).digest('hex') !== admitted.digest)
      )
        throw new WorkflowError('WORKFLOW_FILE_DIGEST_MISMATCH');
      if (source(await find(fileId)).fingerprint !== admitted.fingerprint)
        throw new WorkflowError('WORKFLOW_FILE_CHANGED', 409);
      return { file: admitted.file, bytes };
    },
  };
}

export function createWorkflowDebugPersistence(
  deps: Pick<MessageMethods, 'saveMessage'> & Pick<ConversationMethods, 'saveConvo'>,
) {
  return async (
    req: ServerRequest,
    result: AgentWorkbenchDebugResult,
    messageId: string,
    assistantId: string,
  ): Promise<void> => {
    if (!req.user?.tenantId || !req.user.id)
      throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
    const conversation = await deps.saveConvo(
      { userId: req.user.id },
      {
        tenantId: req.user.tenantId,
        conversationId: result.conversationId,
        title: '智能体草稿调试',
        endpoint: EModelEndpoint.agents,
        agent_id: assistantId,
      },
    );
    if (!conversation || !('conversationId' in conversation))
      throw new WorkflowError('WORKBENCH_DEBUG_PERSISTENCE_FAILED', 500);
    const parentMessageId = randomUUID();
    await deps.saveMessage(
      { userId: req.user.id, tenantId: req.user.tenantId },
      {
        messageId: parentMessageId,
        conversationId: result.conversationId,
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        text: String((req.body as { text?: string }).text || ''),
        sender: 'User',
        isCreatedByUser: true,
        user: req.user.id,
      },
    );
    const saved = await deps.saveMessage(
      { userId: req.user.id, tenantId: req.user.tenantId },
      {
        messageId,
        conversationId: result.conversationId,
        parentMessageId,
        text: result.text,
        sender: '智能体调试',
        isCreatedByUser: false,
        user: req.user.id,
        endpoint: EModelEndpoint.agents,
        attachments: result.files,
        metadata: {
          workflowRun: { runId: result.runId, versionId: result.versionId, status: result.status },
        },
      },
    );
    if (!saved) throw new WorkflowError('WORKBENCH_DEBUG_PERSISTENCE_FAILED', 500);
  };
}
