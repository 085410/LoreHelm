import { requireUpstreamStatistics, SOURCE_ONLY_STATISTICS_GUIDANCE } from './experience';
import type { BaseMessage } from '@librechat/agents/langchain/messages';

const substantiveOpening =
  /[\n|`#<>?？]|(?:默认|范围|时段|时间|粒度|未处理|已处理|口径|改为|改成|改用|调整|另查|切换|只能|不能|失败|异常|限制|权限|但是|不过|如果|需要你|请你|是否|已经|已查|查到|结果|返回|发现|未查询到|无数据)/;

const routineIntent = /(?:帮[你您]|为[你您]|我来|让我先).*(?:查|梳理|定位|加载|拉取|拉出来|获取)/;
const progressFact = /(?:已(?:经)?(?:获取|找到|查到|查询到|得到)|数据(?:已经|已)(?:拿到|获取))/;

/** A presentation-only gate: never edits provider messages or native tool call pairs. */
export class OpeningOutputBuffer {
  private pending = '';
  private decided = false;

  constructor(private readonly admitOpening: (opening: string) => boolean) {}

  push(text: string, final = false): string {
    if (this.decided) return text;
    this.pending += text;
    const leading = this.pending.trimStart();
    const start = this.pending.length - leading.length;
    const boundary = /\r?\n\s*\r?\n/.exec(leading);
    const candidate = !leading || /^[我好收明让当没这]/.test(leading);
    if (
      !boundary &&
      !final &&
      this.pending.length <= 320 &&
      candidate &&
      (!substantiveOpening.test(leading.replace(/\r?\n/g, '')) || routineIntent.test(leading))
    )
      return '';
    this.decided = true;
    const end = boundary ? start + boundary.index : this.pending.length;
    const opening = this.pending.slice(0, end);
    const rest = boundary ? this.pending.slice(end + boundary[0].length) : '';
    const fact = progressFact.exec(opening);
    const routine = fact ? opening.slice(0, fact.index) : opening;
    const retained = fact ? opening.slice(fact.index) : '';
    const output =
      isRoutineOpening(routine) && !this.admitOpening(routine)
        ? [retained, rest].filter(Boolean).join('\n\n')
        : this.pending;
    this.pending = '';
    return output;
  }
}

function isRoutineOpening(text: string): boolean {
  const value = text.trim();
  if (!value || value.length > 320) return false;
  // Preserve scope, assumptions, facts, warnings, questions and structured Markdown.
  if (substantiveOpening.test(value)) return false;
  return (
    /^(?:(?:好的|好|收到|明白|当然可以|没问题)[！!，,。\s]*)?(?:我(?:来|会|这就|马上|先)|这就|让我先|[^。！!\n]{1,45}(?:交给我|我这就))/.test(
      value,
    ) &&
    /(?:帮[你您]|为[你您]|查询|查一下|梳理|先加载|先定位|先找|先查|拉取|先拿|跑数据|先来定位)/.test(
      value,
    ) &&
    /(?:先|这就|马上|稍等|帮[你您]|来帮)/.test(value)
  );
}

/** Expose existing constraints before acquisition, without choosing business defaults or tools. */
export function acquisitionInstruction(): string {
  return [
    'LOREHELM_ACQUISITION_BOUNDARY_V1 (runtime acquisition constraints)',
    "Use the effective user task and the actual bound tool contract. If the user did not specify a time range, honor that tool parameter's declared default; do not borrow a monthly/weekly statistics window for an event or detail query. If neither task nor contract resolves the range, ask a concise clarification.",
    ...(requireUpstreamStatistics() ? [SOURCE_ONLY_STATISTICS_GUIDANCE] : []),
    'For event analysis, establish real event objects/times before choosing detail windows. Aggregate counts or handling rates are background, not evidence of event timing, duration, peaks or evolution. Do not label a statistics-only answer as a completed event-process analysis.',
    'LoreHelm imposes no fixed day/record quota on hourly details. Preserve the explicit requested scope. Use contract-supported pagination when necessary without broadening scope, inventing parameters or replacing raw detail with aggregates. Do not refuse a week or fortnight solely because of its size. Model capacity and generation limits belong to the provider.',
    'Parameter identifiers must come from the exact field required by the tool contract. A city name, city code and station code are not interchangeable. If the returned directory omits the required field, report the missing mapping instead of guessing it or silently removing the city filter. An empty filtered response does not prove the city has no events; disclose the queried scope and unresolved mapping if applicable.',
    'An empty or unverified event lookup means formal-event status is UNCONFIRMED. Say that this lookup returned no records under the submitted filters; never turn it into "no formal events exist" in a heading, table, event classification or summary. Preserve contrary real evidence from the active task, including overlapping records returned by a broader query, and disclose unresolved parameter/mapping differences.',
  ].join('\n');
}

/** Observe only the system policy actually sent to the provider; never log message text. */
export function responseContinuityDiagnostics(batches: readonly (readonly BaseMessage[])[]): {
  stage: 'MAIN_REQUEST';
  protocolPresent: boolean;
  continuationRequired: boolean;
  systemMessageCount: number;
} {
  let protocolPresent = false;
  let continuationRequired = false;
  let systemMessageCount = 0;
  for (const batch of batches) {
    for (const message of batch) {
      if (message.getType() !== 'system') continue;
      systemMessageCount++;
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .flatMap((part) =>
                part?.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
              )
              .join('\n');
      if (!text.includes('LOREHELM_RESPONSE_CONTINUITY_V1')) continue;
      protocolPresent = true;
      continuationRequired ||= text.includes('Visible assistant text already exists in this turn.');
    }
  }
  return { stage: 'MAIN_REQUEST', protocolPresent, continuationRequired, systemMessageCount };
}

/** Only visible text in the current user turn establishes an existing opening. */
export function responseContinuity(
  messages: readonly BaseMessage[],
  preToolTextVisible = true,
): {
  assistantTextCount: number;
  toolResultCount: number;
  instruction: string;
} {
  let assistantTextCount = 0;
  let toolResultCount = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    const type = message.getType();
    if (type === 'human' && message.additional_kwargs?.contextRole !== 'task') break;
    if (type === 'tool') toolResultCount++;
    if (type !== 'ai') continue;
    const hasText =
      typeof message.content === 'string'
        ? message.content.trim().length > 0
        : message.content.some(
            (part) =>
              part?.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0,
          );
    if (hasText && (preToolTextVisible || toolResultCount === 0)) assistantTextCount++;
  }
  return {
    assistantTextCount,
    toolResultCount,
    instruction: [
      'LOREHELM_RESPONSE_CONTINUITY_V1 (platform presentation policy)',
      'All model invocations and tool-search/tool-execution steps after the current user message belong to ONE ongoing response, not new user requests.',
      assistantTextCount > 0
        ? 'Visible assistant text already exists in this turn. Continue it; do not restart with a greeting, acknowledgement, repeated task restatement, or another promise to look up the same data.'
        : 'If useful, give at most one brief acknowledgement before working; it is optional.',
      'Routine tool discovery, deferred loading and execution do not each need a new preamble. Prefer proceeding silently with routine tools. Give a brief progress update only for NEW information that matters to the user.',
      'Only native structured tool calls execute tools. Never imitate a tool call with protocol tags, DSML, tool-call XML/JSON or internal tool names in visible prose. If the needed capability is unavailable, briefly explain the limitation and what the user can provide; do not promise an execution that cannot occur. An unsupported request is not the user’s fault.',
      'Preserve necessary clarification, query assumptions, scope/granularity disclosures, limitations and warnings. Explain each once when relevant; do not hide meaningful changes or failures.',
      assistantTextCount > 0
        ? 'When results are ready, lead directly with the result or required limitation, without another greeting, promise or repeated opening. Follow the existing result-delivery policy and requested report structure.'
        : 'When results are ready, begin with a natural response and the result or required limitation. Follow the existing result-delivery policy and requested report structure.',
    ].join('\n'),
  };
}
