import { CONTEXT_POLICY, logContextDiagnostics } from './budget';
import { compactResultText, TOOL_RESULT_POLICY } from './results';

type Content = string | Array<{ type: string; [key: string]: unknown }>;
export type ContextMessage = {
  role: string;
  content: Content;
  tool_calls?: unknown[];
  tool_call_id?: string;
  taskContext?: boolean;
  additional_kwargs?: { [key: string]: unknown };
};
const OMITTED_RESULT =
  '[Historical tool output omitted from model context. This is NOT a readable result reference or verified data. Re-query an authorized tool before using its values; task state and old assistant answers are not current evidence.]';
const count = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
function chartText(text: string): string {
  return text.replace(/```ratechart\s*\n([\s\S]*?)```/gi, (_match, body: string) => {
    let title = '';
    try {
      const data = JSON.parse(body);
      if (typeof data.title === 'string') title = data.title;
    } catch {
      /* No inferred chart facts. */
    }
    return `[Historical chart${title ? `: ${title}` : ''}. Payload omitted; no numeric data can be recovered from this title.]`;
  });
}
function compactOutput(value: unknown, discard: boolean): unknown {
  if (count(value) <= TOOL_RESULT_POLICY.compactAfterBytes) return value;
  if (discard) return OMITTED_RESULT;
  if (typeof value === 'string') return compactResultText(value);
  return value;
}
type HistoryCounts = Record<
  | 'userTextBytes'
  | 'assistantTextBytes'
  | 'toolCallBytes'
  | 'toolResultBytes'
  | 'knowledgeEvidenceBytes'
  | 'chartPayloadBytes'
  | 'executionMetadataBytes'
  | 'otherBytes',
  number
>;
export type HistoryDiagnostics = HistoryCounts & {
  estimateMethod: string;
  beforeCompactionUnits: number;
  afterCompactionUnits: number;
  removedKnowledgeBytes: number;
  removedToolResultBytes: number;
  removedChartBytes: number;
  removedTextBytes: number;
  removedExecutionMetadataBytes: number;
  historyTurnCount: number;
  hotTurnCount: number;
  retainedTurnCount: number;
  removedTurns: number;
  utilization: number;
  compactionMode: string;
  softWarning: boolean;
  capacityKnown: boolean;
};
export function classifyHistory(messages: readonly ContextMessage[]): HistoryCounts {
  const counts = {
    userTextBytes: 0,
    assistantTextBytes: 0,
    toolCallBytes: 0,
    toolResultBytes: 0,
    knowledgeEvidenceBytes: 0,
    chartPayloadBytes: 0,
    executionMetadataBytes: 0,
    otherBytes: 0,
  };
  for (const m of messages) {
    if (m.tool_calls) counts.toolCallBytes += count(m.tool_calls);
    if (m.role === 'tool') {
      counts.toolResultBytes += count(m.content);
      continue;
    }
    const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    for (const part of parts) {
      if (part.type === 'tool_call') {
        const call = part.tool_call as { output?: unknown } | undefined;
        counts.toolResultBytes += count(call?.output ?? '');
        counts.toolCallBytes += count({ ...call, output: undefined });
      } else if (part.type === 'think' || part.type === 'reasoning')
        counts.executionMetadataBytes += count(part);
      else if (part.type === 'knowledge_context') counts.knowledgeEvidenceBytes += count(part);
      else if (typeof part.text === 'string') {
        const charts = part.text.match(/```ratechart\s*\n[\s\S]*?```/gi) ?? [];
        const chartBytes = charts.reduce((sum, text) => sum + Buffer.byteLength(text), 0);
        counts.chartPayloadBytes += chartBytes;
        counts[m.role === 'user' ? 'userTextBytes' : 'assistantTextBytes'] +=
          Buffer.byteLength(part.text) - chartBytes;
      } else counts.otherBytes += count(part);
    }
  }
  return counts;
}
/** Request-local copies only. Prune complete user turns, never individual call/result messages. */
export function compactConversation(input: {
  messages: readonly ContextMessage[];
  contextWindow: number;
  reserved: number;
  countTokens?: (text: string) => number;
}): { messages: ContextMessage[]; diagnostics: HistoryDiagnostics } {
  const counter = input.countTokens ?? ((text: string) => Buffer.byteLength(text));
  const cost = (items: readonly ContextMessage[]) => counter(JSON.stringify(items));
  const before = cost(input.messages);
  const capacityKnown = Number.isFinite(input.contextWindow) && input.contextWindow > 0;
  const startsTurn = (m: ContextMessage) =>
    m.role === 'user' &&
    !m.taskContext &&
    !(typeof m.content === 'string' && m.content.startsWith('Effective business task context ('));
  const turnStarts = input.messages.flatMap((m, i) => (startsTurn(m) ? [i] : []));
  const currentStart = turnStarts.at(-1) ?? 0;
  const groups: ContextMessage[][] = [];
  const prefix: ContextMessage[] = [];
  const pressure = (tokens: number) =>
    capacityKnown ? (tokens + input.reserved) / input.contextWindow : 0;
  const discard = pressure(before) >= CONTEXT_POLICY.normal;
  const classification = classifyHistory(input.messages);
  let removedKnowledgeBytes = 0;
  input.messages.forEach((original, i) => {
    const m = structuredClone(original);
    if (capacityKnown && i < currentStart && m.role !== 'system') {
      if (discard && m.additional_kwargs) {
        delete m.additional_kwargs.reasoning_content;
        delete m.additional_kwargs.reasoning;
      }
      if (m.role === 'tool') m.content = compactOutput(m.content, discard) as Content;
      else if (typeof m.content === 'string') {
        if (discard) m.content = chartText(m.content);
      } else
        m.content = m.content.flatMap((part) => {
          if (discard && (part.type === 'think' || part.type === 'reasoning')) return [];
          if (part.type === 'knowledge_context') {
            removedKnowledgeBytes += count(part);
            return [];
          }
          if (part.type === 'tool_call' && part.tool_call && typeof part.tool_call === 'object') {
            const call = part.tool_call as { output?: unknown };
            return [
              {
                ...part,
                tool_call: {
                  ...call,
                  ...(call.output !== undefined
                    ? { output: compactOutput(call.output, discard) }
                    : {}),
                },
              },
            ];
          }
          if (discard && typeof part.text === 'string')
            return [{ ...part, text: chartText(part.text) }];
          return [part];
        });
    }
    if (startsTurn(m)) groups.push([m]);
    else if (groups.length) groups[groups.length - 1].push(m);
    else prefix.push(m);
  });
  const outputIds = new Set(
    input.messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id),
  );
  const pending = (group: ContextMessage[]) =>
    group.some((m) =>
      m.tool_calls?.some((call) => {
        const id = (call as { id?: string }).id;
        return id != null && !outputIds.has(id);
      }),
    );
  let removedTurns = 0;
  const removeOldest = () => {
    const index = groups.findIndex(
      (group, i) =>
        i < groups.length - 1 && !pending(group) && !group.some((m) => m.role === 'system'),
    );
    if (index < 0) return false;
    groups.splice(index, 1);
    removedTurns++;
    return true;
  };
  const flattened = () => [...prefix, ...groups.flat()];
  while (
    groups.length > CONTEXT_POLICY.minRecentTurns &&
    pressure(cost(flattened())) >= CONTEXT_POLICY.aggressive
  ) {
    if (!removeOldest()) break;
  }
  while (groups.length > 1 && pressure(cost(flattened())) > CONTEXT_POLICY.critical) {
    if (!removeOldest()) break;
  }
  const messages = flattened();
  const after = cost(messages);
  const utilization = pressure(after);
  if (utilization > CONTEXT_POLICY.critical) {
    const required = cost([...prefix, ...(groups.at(-1) ?? [])]);
    logContextDiagnostics('[ContextCapacityEstimate]', {
      decision: 'DEFER_TO_PROVIDER',
      modelContextLimit: input.contextWindow,
      reservedUnits: input.reserved,
      beforeCompactionUnits: before,
      afterCompactionUnits: after,
      requiredMessageUnits: required,
      historyTurnCount: turnStarts.length,
      retainedTurnCount: groups.length,
      estimateMethod: input.countTokens ? 'CONFIGURED_COUNTER' : 'UTF8_BYTES_UPPER_BOUND',
    });
  }
  const afterClassification = classifyHistory(messages);
  const normalMode = discard ? 'NORMAL' : 'NONE';
  return {
    messages,
    diagnostics: {
      estimateMethod: input.countTokens ? 'CONFIGURED_COUNTER' : 'UTF8_BYTES_UPPER_BOUND',
      capacityKnown,
      beforeCompactionUnits: before,
      afterCompactionUnits: after,
      ...classification,
      removedKnowledgeBytes,
      removedToolResultBytes: Math.max(
        0,
        classification.toolResultBytes - afterClassification.toolResultBytes,
      ),
      removedChartBytes: Math.max(
        0,
        classification.chartPayloadBytes - afterClassification.chartPayloadBytes,
      ),
      removedTextBytes: Math.max(
        0,
        classification.userTextBytes +
          classification.assistantTextBytes -
          afterClassification.userTextBytes -
          afterClassification.assistantTextBytes,
      ),
      removedExecutionMetadataBytes: Math.max(
        0,
        classification.executionMetadataBytes - afterClassification.executionMetadataBytes,
      ),
      historyTurnCount: turnStarts.length,
      hotTurnCount: Math.min(groups.length, CONTEXT_POLICY.minRecentTurns),
      retainedTurnCount: groups.length,
      removedTurns,
      utilization,
      compactionMode: removedTurns ? 'AGGRESSIVE' : normalMode,
      softWarning:
        turnStarts.length >= CONTEXT_POLICY.warningTurns && utilization >= CONTEXT_POLICY.warning,
    },
  };
}
