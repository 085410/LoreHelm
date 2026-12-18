import type { BaseMessage } from '@librechat/agents/langchain/messages';
import { auditEvent } from './audit';
import { reportDeliveryError } from './recovery';
import { relaxedDelivery } from './experience';

export class ModelTextToolCallError extends Error {
  readonly code = 'MODEL_TEXT_TOOL_CALL';
  constructor() {
    super(
      '模型在回答正文中输出了工具调用协议，这段文本不会作为工具请求执行。正文中的取数或执行宣称不能作为真实调用成功的证据。本次回答未完成，已保留此前可用内容；请重试或联系管理员核实当前可用能力。',
    );
    this.name = 'ModelTextToolCallError';
  }
}

type ProtocolKind = 'DSML' | 'TOOL_XML' | 'TOOL_JSON';
const states = new WeakMap<object, { examples: boolean; rejected?: ProtocolKind }>();
const discussion =
  /(?:解释|介绍|讨论|引用|示例|例子|语法|格式|含义|区别|什么|explain|describe|example|syntax|what).{0,80}(?:DSML|工具调用协议|tool.?calls?|function.?calls?)|(?:DSML|工具调用协议|tool.?calls?|function.?calls?).{0,80}(?:解释|介绍|讨论|引用|示例|例子|语法|格式|含义|区别|什么|explain|describe|example|syntax|what)/i;
export function setToolProtocolContext(scope: object, messages: readonly BaseMessage[]): void {
  const latest = [...messages]
    .reverse()
    .find(
      (message) =>
        message.getType() === 'human' && message.additional_kwargs.contextRole !== 'task',
    );
  const text =
    typeof latest?.content === 'string'
      ? latest.content
      : (latest?.content ?? [])
          .flatMap((part) =>
            part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
          )
          .join('');
  const previous = states.get(scope);
  states.set(scope, { examples: discussion.test(text), rejected: previous?.rejected });
}
export function protocolExamplesAllowed(scope: object): boolean {
  return relaxedDelivery() || (states.get(scope)?.examples ?? false);
}
export function rejectedToolProtocol(scope: object): ProtocolKind | undefined {
  return states.get(scope)?.rejected;
}
export function recordToolProtocolRejection(
  scope: object,
  kind: ProtocolKind,
  hasContent: boolean,
): void {
  const state = states.get(scope) ?? { examples: false };
  if (state.rejected) return;
  state.rejected = kind;
  states.set(scope, state);
  reportDeliveryError(scope, new ModelTextToolCallError(), 'MODEL_TOOL_PROTOCOL', hasContent);
  auditEvent(scope, {
    type: 'MODEL',
    title: '正文工具协议校验',
    status: 'FAILED',
    shortSummary: '模型用正文模拟工具调用；该文本请求未执行、未派发，本次回答未完成',
    responsibilityHint: 'MODEL_OUTPUT',
    facts: [
      { key: 'reason', value: 'MODEL_TEXT_TOOL_CALL' },
      { key: 'protocol', value: kind },
      { key: 'executed', value: false },
      { key: 'remoteDispatched', value: false },
    ],
  });
}

const dsml = '<[｜|]{1,2}DSML[｜|]{1,2}\\s+';
const dsmlOpen = new RegExp(`^${dsml}(?:calls|function_calls|invoke)\\b[^>]*>`, 'i');
const dsmlInvoke = new RegExp(`${dsml}invoke\\s+[^>]*\\bname\\s*=\\s*["'][^"']+["']`, 'i');
const xmlOpen = /^<(?:tool_?calls?|function_calls)\b[^>]*>/i;
const xmlInvoke =
  /<(?:invoke|function|tool_?call)\s+[^>]*\bname\s*=\s*["'][^"']+["']|<tool_?call>\s*\{\s*"name"\s*:/i;
const starts = [
  ...['｜｜DSML｜｜', '｜DSML｜', '||DSML||', '|DSML|'].flatMap((marker) =>
    ['calls', 'function_calls', 'invoke'].map((tag) => `<${marker}${tag}`),
  ),
  '<tool_call',
  '<tool_calls',
  '<toolcall',
  '<toolcalls',
  '<function_calls',
  '{"tool_calls"',
  '{"function_call"',
];
const MAX_PROTOCOL_BUFFER = 8192;

/** Quarantines only a potential call, preserves Markdown examples, and never dispatches anything. */
export class ToolProtocolOutputBuffer {
  private pending = '';
  private candidate?: ProtocolKind;
  private fence?: string;
  private inline?: string;
  private linePrefix = '';
  private quoted = false;
  private escaped = false;
  rejected?: ProtocolKind;
  constructor(private readonly examples = false) {}

  private ordinary(text: string): void {
    for (const char of text) {
      if (char === '\n') {
        this.linePrefix = '';
        this.quoted = false;
        this.escaped = false;
        continue;
      }
      if (/^ {0,3}$/.test(this.linePrefix) && char === '>') this.quoted = true;
      this.linePrefix = (this.linePrefix + char).slice(0, 5);
      this.escaped = char === '\\' && !this.escaped;
    }
  }

  private jsonCall(): boolean {
    try {
      let depth = 0,
        end = 0;
      let quoted = false,
        escaped = false;
      for (let index = 0; index < this.pending.length; index++) {
        const char = this.pending[index];
        if (quoted) {
          if (char === '"' && !escaped) quoted = false;
          escaped = char === '\\' && !escaped;
          continue;
        }
        if (char === '"') quoted = true;
        else if (char === '{') depth++;
        else if (char === '}' && --depth === 0) {
          end = index + 1;
          break;
        }
      }
      if (!end) return false;
      const parsed: {
        tool_calls?: Array<{
          type?: string;
          function?: { name?: string; arguments?: object | string };
        }>;
        function_call?: { name?: string; arguments?: object | string };
      } = JSON.parse(this.pending.slice(0, end));
      const calls = parsed.tool_calls?.map((call) =>
        call.type === 'function' ? call.function : undefined,
      ) ?? [parsed.function_call];
      return calls.some(
        (call) =>
          typeof call?.name === 'string' &&
          call.name.length > 0 &&
          (typeof call.arguments === 'string' ||
            (call.arguments != null && typeof call.arguments === 'object')),
      );
    } catch {
      return false;
    }
  }

  push(text: string, final = false): string {
    if (this.rejected) return '';
    if (this.examples) return text;
    this.pending += text;
    let output = '';
    while (this.pending) {
      if (this.candidate) {
        let attempted = this.pending.length > MAX_PROTOCOL_BUFFER;
        if (!attempted && this.candidate === 'DSML') attempted = dsmlInvoke.test(this.pending);
        if (!attempted && this.candidate === 'TOOL_XML') attempted = xmlInvoke.test(this.pending);
        if (!attempted && this.candidate === 'TOOL_JSON') attempted = this.jsonCall();
        if (attempted || this.pending.length > MAX_PROTOCOL_BUFFER) {
          this.rejected = this.candidate;
          this.pending = '';
          return output;
        }
        if (!final) break;
        output += this.pending;
        this.pending = '';
        break;
      }
      const first = this.pending[0];
      if ((first === '`' || first === '~') && !this.escaped) {
        const run = new RegExp(`^${first === '`' ? '`' : '~'}+`).exec(this.pending)![0];
        if (run.length === this.pending.length && !final) break;
        const atStart = /^ {0,3}$/.test(this.linePrefix);
        if (this.fence) {
          if (atStart && run[0] === this.fence[0] && run.length >= this.fence.length)
            this.fence = undefined;
        } else if (atStart && run.length >= 3) this.fence = run;
        else if (first === '`')
          this.inline = this.inline === run ? undefined : (this.inline ?? run);
        output += run;
        this.ordinary(run);
        this.pending = this.pending.slice(run.length);
        continue;
      }
      if (
        !this.fence &&
        !this.inline &&
        !this.quoted &&
        !this.escaped &&
        (first === '<' || first === '{')
      ) {
        if (dsmlOpen.test(this.pending) || dsmlInvoke.test(this.pending)) {
          this.candidate = 'DSML';
          continue;
        }
        if (xmlOpen.test(this.pending)) {
          this.candidate = 'TOOL_XML';
          continue;
        }
        const compact = this.pending.replace(/\s/g, '');
        if (/^\{"(?:tool_calls|function_call)"\s*:/.test(compact)) {
          this.candidate = 'TOOL_JSON';
          continue;
        }
        if (
          !final &&
          (starts.some((prefix) => prefix.toLowerCase().startsWith(compact.toLowerCase())) ||
            /^<(?:tool_?calls?|function_calls)\b[^>]*$/i.test(this.pending) ||
            new RegExp(`^${dsml}(?:calls|function_calls|invoke)\\b[^>]*$`, 'i').test(this.pending))
        ) {
          if (this.pending.length > MAX_PROTOCOL_BUFFER) {
            this.rejected = 'TOOL_XML';
            if (first === '{') this.rejected = 'TOOL_JSON';
            else if (/^<DSML/i.test(this.pending.replace(/[｜|]+/g, ''))) this.rejected = 'DSML';
            this.pending = '';
            return output;
          }
          break;
        }
      }
      output += first;
      this.ordinary(first);
      this.pending = this.pending.slice(1);
    }
    return output;
  }
}

export function inspectToolProtocol(text: string, examples = false): ProtocolKind | undefined {
  const buffer = new ToolProtocolOutputBuffer(examples);
  buffer.push(text, true);
  return buffer.rejected;
}

/** Adjacent text parts may split a tag; native tool/reasoning parts retain their original identity. */
export function guardToolProtocolParts<T extends { type: string; text?: unknown }>(
  parts: readonly T[],
  scope: object,
): Array<T | { type: 'text'; text: string }> {
  const output: Array<T | { type: 'text'; text: string }> = [];
  let buffer = new ToolProtocolOutputBuffer(protocolExamplesAllowed(scope));
  let group: T[] = [];
  let safeLength = 0;
  const flush = () => {
    safeLength += buffer.push('', true).length;
    if (!buffer.rejected) output.push(...group);
    else {
      for (const part of group) {
        const text = (part.text as string).slice(0, safeLength);
        if (text) output.push({ ...part, text });
        safeLength -= text.length;
        if (!safeLength) break;
      }
      recordToolProtocolRejection(
        scope,
        buffer.rejected,
        output.some((part) => typeof part.text === 'string' && part.text.trim().length > 0),
      );
    }
    buffer = new ToolProtocolOutputBuffer(protocolExamplesAllowed(scope));
    group = [];
    safeLength = 0;
  };
  for (const part of parts) {
    if (part.type !== 'text' || typeof part.text !== 'string') {
      flush();
      output.push(part);
      continue;
    }
    group.push(part);
    safeLength += buffer.push(part.text).length;
  }
  flush();
  return output;
}
