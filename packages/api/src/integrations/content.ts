import type { Tokens } from 'marked';
import { marked } from 'marked';
import { buildRateChartOption, parseRateChartSpec } from '@lorehelm/data-provider';
import type { IntegrationBlock, IntegrationResult, WorkflowValue } from '@lorehelm/data-provider';

/** Persisted message parts are a JSON boundary; only explicit visible text is projected. */
export function visibleText(content: unknown[] | undefined, fallback = ''): string {
  const parts: string[] = [];
  for (const raw of content ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const part = raw as { type?: string; text?: string | { value?: string } };
    if (part.type !== 'text') continue;
    const text = typeof part.text === 'string' ? part.text : part.text?.value;
    if (typeof text === 'string') parts.push(text);
  }
  return content?.length ? parts.join('\n') : fallback;
}

/** Never stream partial chart JSON, even while the closing fence is still arriving. */
export function streamText(text: string): string {
  return text.replace(
    /(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g,
    (match: string) =>
      /^\n?[ \t]*(?:`{3,}|~{3,})(?:ratechart|chart|echarts)\b/i.test(match) ? '' : match,
  );
}

export function projectContent(text: string): IntegrationResult {
  const blocks: IntegrationBlock[] = [];
  const reply: string[] = [];
  let index = 0;
  for (const token of marked.lexer(text, { gfm: true })) {
    if (token.type === 'code' && /^(ratechart|chart|echarts)$/i.test(token.lang?.trim() ?? '')) {
      const spec = parseRateChartSpec(token.text);
      if (!spec) {
        blocks.push({
          type: 'notice',
          code: 'CHART_INVALID',
          content: '该图表结构无效，未补造数据；其余回答已保留。',
        });
        continue;
      }
      const option: WorkflowValue = JSON.parse(
        JSON.stringify(buildRateChartOption(spec, false), (_key, value) =>
          typeof value === 'function' ? undefined : value,
        ),
      );
      const title = spec.title || '图表';
      blocks.push({ type: 'chart', id: `chart-${++index}`, title, spec, option });
      reply.push(`\n[图表：${title}]\n`);
      continue;
    }
    if (token.type === 'table') {
      const table = token as Tokens.Table;
      blocks.push({
        type: 'table',
        id: `table-${++index}`,
        title: '',
        columns: table.header.map((cell, i) => ({
          key: String(i),
          label: cell.text,
          align: table.align[i],
        })),
        rows: table.rows.map((row) => row.map((cell) => cell.text)),
        rowCount: table.rows.length,
        offset: 0,
        hasMore: false,
      });
      reply.push(token.raw);
      continue;
    }
    const previous = blocks.at(-1);
    if (previous?.type === 'markdown') previous.content += token.raw;
    else blocks.push({ type: 'markdown', content: token.raw });
    reply.push(token.raw);
  }
  return { reply: reply.join('').trim(), blocks, files: [] };
}
