import { parseMCPToolKey } from '@lorehelm/data-provider';
import type { ContextMessage } from './history';
import type { ResultJson } from './normalization';
import { parseResultJson, resultRecords } from './normalization';

export const DEEPSEEK_FLASH_CONTEXT = 1_048_576;
export const MODEL_INPUT_LIMIT = 900_000;
export const MODEL_INPUT_MARGIN = 20_000;
export const DEFAULT_OUTPUT_RESERVE = 128_000;

export const LIMITED_TOOL_SCOPE =
  '原始查询结果过大，本次仅展示裁剪后保留的部分明细。要查看具体数据，请指定起止日期，必要时指定城市或站点。';
export const OMITTED_TOOL_SCOPE =
  '原始查询结果过大，本次未带入该工具的明细。要查看具体数据，请指定起止日期，必要时指定城市或站点。';
const omitted = JSON.stringify({ partial: true, retainedRecords: 0, message: OMITTED_TOOL_SCOPE });

function toolRecords(value: ResultJson, depth = 0): ResultJson[] | undefined {
  const records = resultRecords(value);
  if (records) return records.rows;
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth >= 3) return;
  for (const key of ['data', 'result', 'records', 'rows', 'list', 'items']) {
    const child = value[key];
    if (!child || typeof child !== 'object') continue;
    const rows = toolRecords(child, depth + 1);
    if (rows) return rows;
  }
}

function shortenToolContent(
  message: ContextMessage,
  allowance: number,
  originalCost: number,
  cost: (message: ContextMessage) => number,
): string {
  if (typeof message.content !== 'string' || allowance <= 0) return omitted;
  // MCP joins separate text parts with a blank line, including LoreHelm's policy metadata.
  const body = message.content.split(/\n\n(?=\{"lorehelmResultPolicy":)/, 1)[0];
  const json = parseResultJson(body);
  const rows = json && toolRecords(json);
  if (!rows?.length) return omitted;
  const sample = (count: number) =>
    JSON.stringify({
      partial: true,
      retainedRecords: count,
      recordsInResponse: rows.length,
      message: LIMITED_TOOL_SCOPE,
      records: rows.slice(0, count),
    });
  // Size a prefix with the same counter as the request, without tokenizing the raw result again.
  let count = Math.min(rows.length, Math.floor((allowance / originalCost) * rows.length));
  for (let attempt = 0; count > 0 && attempt < 4; attempt++) {
    const content = sample(count);
    const units = cost({ ...message, content });
    if (units <= allowance) return content;
    count = Math.floor((count * allowance * 0.98) / units);
  }
  return omitted;
}

/** Reduce only the request's model view and retain every tool call/result pair. */
export function fitMCPMessages(
  messages: ContextMessage[],
  historyBudget: number,
  count: (text: string) => number,
) {
  const historyCost = (items: ContextMessage[]) => count(JSON.stringify(items));
  const mcpCalls = new Set(
    messages.flatMap((message) =>
      (message.tool_calls ?? []).flatMap((call) => {
        const { id, name } = call as { id?: string; name?: string };
        return id && parseMCPToolKey(name) ? [id] : [];
      }),
    ),
  );
  const cost = (message: ContextMessage) => count(JSON.stringify(message));
  const candidates = messages
    .flatMap((message, index) => {
      const id = message.tool_call_id;
      return message.role === 'tool' && id && mcpCalls.has(id)
        ? [{ index, id, message, units: cost(message) }]
        : [];
    })
    .sort((a, b) => a.units - b.units);
  if (!candidates.length) return;

  const fitted = [...messages];
  for (const { index, message } of candidates) fitted[index] = { ...message, content: omitted };
  let remaining = Math.max(0, historyBudget - historyCost(fitted));
  const retained: number[] = [];
  for (const { index, message, units } of candidates) {
    const placeholderCost = cost(fitted[index]);
    const allowance = remaining + placeholderCost;
    fitted[index] =
      units <= allowance
        ? message
        : { ...message, content: shortenToolContent(message, allowance, units, cost) };
    if (fitted[index].content === omitted) continue;
    retained.push(index);
    remaining = Math.max(
      0,
      remaining - (fitted[index] === message ? units : cost(fitted[index])) + placeholderCost,
    );
  }

  // Tokenization at JSON boundaries can differ from per-message estimates.
  let after = historyCost(fitted);
  while (retained.length && after > historyBudget) {
    const index = retained.pop()!;
    fitted[index] = { ...messages[index], content: omitted };
    after = historyCost(fitted);
  }
  const changed = candidates.filter(({ index, message }) => fitted[index] !== message);
  if (!changed.length) return;
  const bytes = (content: ContextMessage['content']) => Buffer.byteLength(JSON.stringify(content));
  return {
    messages: fitted,
    trimmed: changed.length,
    removedBytes: changed.reduce(
      (total, { index, message }) => total + bytes(message.content) - bytes(fitted[index].content),
      0,
    ),
    omittedIds: new Set(
      changed.filter(({ index }) => fitted[index].content === omitted).map(({ id }) => id),
    ),
  };
}
