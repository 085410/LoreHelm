import { z } from 'zod';
import type { CloudTool } from '@lorehelm/data-provider';
import type { CloudRow } from './connection';
import { cloudSchemaRevision } from './connection';

/** Verified against AntV's numeric chart contracts, not publisher risk annotations.
 * https://github.com/antvis/mcp-server-chart/tree/main/src/charts
 * A personal endpoint remains user-configured; this policy grants no general export permission.
 */
const charts = {
  generate_radar_chart: {
    revision: 'ae0b6d673821f49d6ed429791997db6aa67fc77eb48d0218e845f976426c0af7',
    intent: /雷达图|radar\s*(?:chart|plot)/i,
  },
  generate_funnel_chart: {
    revision: '7843a0b0f5d2927dc27c4c65e2ad0f45028e38c1fa05d05e3ff4b5c604422bee',
    intent: /漏斗图|funnel\s*(?:chart|plot)/i,
  },
} as const;
const label = z
  .string()
  .min(1)
  .max(80)
  .refine(
    (value) =>
      !Array.from(value).some((character) => character.charCodeAt(0) < 32) &&
      !/[<>]|https?:|www\.|@|Bearer\s|sk-[A-Za-z0-9]{12}/i.test(value),
  );
const color = z.string().regex(/^(?:#[a-f0-9]{3,8}|[a-z]{1,20})$/i);
const value = z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const point = z.object({ name: label, value, group: label.optional() }).strict();
const category = z.object({ category: label, value }).strict();
const chartArguments = z
  .object({
    data: z
      .array(z.union([point, category]))
      .min(1)
      .max(120),
    theme: z.enum(['default', 'academy', 'dark']).optional(),
    width: z.number().int().min(100).max(1600).optional(),
    height: z.number().int().min(100).max(1600).optional(),
    title: label.optional(),
    style: z
      .object({
        backgroundColor: color.optional(),
        palette: z.array(color).max(20).optional(),
        texture: z.enum(['default', 'rough']).optional(),
        lineWidth: z.number().finite().min(0).max(20).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

function suppliedValue(request: string, name: string, value: number): boolean {
  let from = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    const position = request.indexOf(name, from);
    if (position < 0) return false;
    from = position + name.length;
    if (/^[a-z]/i.test(name) && /[a-z_]/i.test(request[position - 1] ?? '')) continue;
    if (/[a-z]$/i.test(name) && /[a-z_]/i.test(request[from] ?? '')) continue;
    const number = request
      .slice(from, from + 80)
      .match(/[+-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/i)?.[0];
    if (number && Number(number.replace(/,/g, '')) === value) return true;
  }
  return false;
}

export function requestedChartOperation(
  row: CloudRow,
  endpoint: URL,
  tool: CloudTool,
  args: Record<string, unknown>,
  scope: object,
): 'EXPLICIT_CHART_ARGUMENTS' | 'EXPLICIT_CHART_EXPORT' | undefined {
  if (
    row.listing.provider !== 'modelscope' ||
    row.listing.upstreamId !== 'antvis/mcp-server-chart' ||
    row.listing.sourceUrl !== 'https://modelscope.cn/mcp/servers/antvis/mcp-server-chart' ||
    endpoint.origin !== 'https://mcp.api-inference.modelscope.net' ||
    row.listing.transport !== 'streamable-http' ||
    ('files' in scope && Array.isArray(scope.files) && scope.files.length > 0)
  )
    return;
  if (!(tool.name in charts)) return;
  const policy = charts[tool.name as keyof typeof charts];
  if (cloudSchemaRevision([tool]) !== policy.revision) return;
  const request = 'text' in scope && typeof scope.text === 'string' ? scope.text : '';
  if (
    /(?:不要|禁止|别|不允许|不能|不可|不准|不用|无需)[^，。！？;\n]{0,24}(?:外发|发送|上传|公网|云端|远程|外部|antv|mcp|绘制|生成|画(?:图|雷达|漏斗))/i.test(
      request,
    ) ||
    /\b(?:do\s+not|don't|never|without)\b[^,.!;\n]{0,40}\b(?:send|export|upload|external|remote|cloud|mcp|antv|draw|generate|render|plot)\b/i.test(
      request,
    )
  )
    return;
  if (!policy.intent.test(request)) return;
  if (!/绘|画|生成|制作|做|\b(?:draw|generate|create|plot|render|make)\b/i.test(request)) return;
  if (/^(?:请)?(?:解释|说明|如何|怎么|为什么)|^\s*(?:explain|why|how)\b/i.test(request)) return;
  const parsed = chartArguments.safeParse(args);
  if (!parsed.success) return;
  if (
    parsed.data.data.some((item) =>
      tool.name === 'generate_radar_chart' ? !('name' in item) : !('category' in item),
    )
  )
    return;
  const supplied = parsed.data.data.every(
    (item) =>
      suppliedValue(request, 'name' in item ? item.name : item.category, item.value) &&
      (!('group' in item) || !item.group || request.includes(item.group)),
  );
  if (supplied) return 'EXPLICIT_CHART_ARGUMENTS';
  // A short follow-up can use previous private data. Absence of this turn's business trace is not consent.
  const externalTarget = /公网|云端|远程|外部|antv|mcp|external|remote|cloud/i.test(request);
  const dataScope =
    /上述|以上|这(?:些|组|份)|当前|刚才|数据|统计|汇总|above|these|data|summary/i.test(request);
  if (externalTarget && dataScope) return 'EXPLICIT_CHART_EXPORT';
}
