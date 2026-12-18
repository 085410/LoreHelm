import { createHash } from 'node:crypto';
import { readExecutionTrace } from '@lorehelm/data-provider';
import type { PluginOwner } from '~/plugins/service';
import type { SandboxFile } from './contract';
import { parseResultJson } from '~/agents/normalization';
import { redactSkillData } from './evidence';

type Message = {
  messageId: string;
  parentMessageId?: string | null;
  conversationId?: string;
  tenantId?: string;
  user?: string | { toString(): string } | null;
  isCreatedByUser?: boolean;
  addedConvo?: boolean;
  metadata?: { executionTrace?: unknown };
  content?: Array<{ tool_call?: { id?: string; args?: unknown; output?: unknown } }>;
};
type Identity = { owner: PluginOwner; conversationId: string; parentMessageId?: string | null };
const snapshots = new WeakMap<object, Identity & { data: SandboxFile[] }>();

/** Only called with authenticated, server-loaded messages, never client history. */
export function recordSkillConversationData(
  input: Identity & { scope: object; messages: Message[] },
): void {
  snapshots.delete(input.scope);
  const messages = new Map(input.messages.map((message) => [message.messageId, message]));
  const visited = new Set<string>();
  let id = input.parentMessageId;
  while (id && !visited.has(id) && visited.size < 1000) {
    visited.add(id);
    const message = messages.get(id);
    if (
      !message ||
      message.addedConvo ||
      message.tenantId !== input.owner.tenantId ||
      String(message.user) !== input.owner.userId ||
      message.conversationId !== input.conversationId
    )
      return;
    const trace = readExecutionTrace(message.metadata?.executionTrace);
    if (
      message.isCreatedByUser === false &&
      trace?.messageId === message.messageId &&
      trace.conversationId === input.conversationId
    ) {
      const data: SandboxFile[] = [];
      let size = 0;
      for (const part of message.content ?? []) {
        const call = part.tool_call;
        if (
          !call?.id ||
          typeof call.output !== 'string' ||
          Buffer.byteLength(call.output) > 8 * 1024 * 1024
        )
          continue;
        const event = trace.events.find(
          (entry) =>
            entry.type === 'TOOL' &&
            entry.executed === true &&
            entry.toolCallId === call.id &&
            entry.serverId,
        );
        if (!event || ['FAILED', 'BLOCKED', 'CANCELLED', 'TIMEOUT'].includes(event.status))
          continue;
        const separator = '\n\n{"lorehelmResultPolicy":';
        const split = call.output.lastIndexOf(separator);
        if (split < 0) continue;
        const tail = parseResultJson(call.output.slice(split + 2));
        const policy = tail && !Array.isArray(tail) ? tail.lorehelmResultPolicy : undefined;
        if (
          !policy ||
          typeof policy !== 'object' ||
          Array.isArray(policy) ||
          policy.policyAppliedBy !== 'LOREHELM' ||
          policy.toolCallId !== call.id ||
          policy.failed !== false ||
          policy.upstreamIsError === true ||
          !['FULL', 'COMPACTED', 'PARTIAL_WINDOW'].includes(String(policy.state))
        )
          continue;
        const result = parseResultJson(call.output.slice(0, split));
        if (!result) continue;
        const bytes = Buffer.from(
          redactSkillData({
            historical: true,
            sourceMessageId: message.messageId,
            source: event.serverName ?? event.serverId,
            toolKey: event.toolName,
            toolCallId: call.id,
            query: typeof call.args === 'string' ? parseResultJson(call.args) : call.args,
            admission: policy.state,
            coverage: policy.coverage ?? 'UNVERIFIED',
            upstreamCoverage: policy.upstreamCoverage ?? 'UNVERIFIED',
            partial: policy.state === 'PARTIAL_WINDOW' || policy.upstreamCoverage === 'PARTIAL',
            completeness: 'NOT_VERIFIED',
            notice:
              'Owned historical tool output, not a fresh MCP query, current authorization grant or proof of complete/correct business data. Preserve original query time, units, scope and missing fields. New dates/data require a current authorized query.',
            result: { content: [{ type: 'text', text: JSON.stringify(result) }] },
          }),
        );
        size += bytes.length;
        if (size > 8 * 1024 * 1024 || data.length >= 20) return;
        data.push({
          path:
            'data/history-' +
            createHash('sha256')
              .update(message.messageId + ':' + call.id)
              .digest('hex')
              .slice(0, 32) +
            '.json',
          bytes: bytes.toString('base64'),
          sha256: createHash('sha256').update(bytes).digest('hex'),
        });
      }
      if (data.length) {
        snapshots.set(input.scope, {
          owner: { ...input.owner },
          conversationId: input.conversationId,
          parentMessageId: input.parentMessageId,
          data,
        });
        return;
      }
    }
    id = message.parentMessageId;
  }
}

export function skillConversationData(input: Identity & { scope: object }): SandboxFile[] {
  const saved = snapshots.get(input.scope);
  if (!saved) return [];
  if (
    saved.owner.tenantId !== input.owner.tenantId ||
    saved.owner.userId !== input.owner.userId ||
    saved.conversationId !== input.conversationId ||
    saved.parentMessageId !== input.parentMessageId
  )
    throw new Error('SKILL_DATA_SCOPE_DENIED');
  return saved.data.map((file) => ({ ...file }));
}
