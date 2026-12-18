import { logger } from '@lorehelm/data-schemas';
import type { BusinessSkillInstructionComponent } from './composition';
import { relaxedDelivery } from '~/agents/experience';

export const RATECHART_PROTOCOL_ID: string = 'RATECHART_V1';
export const RATECHART_INSTRUCTION_MARKER: string = `RateChart protocol (${RATECHART_PROTOCOL_ID}).`;
const RATECHART_INSTRUCTION_END =
  'If there is not enough real data, skip the chart and answer in text.';
const LEGACY_RATECHART_FLAG_PATTERN: RegExp =
  /^[ \t]*visualization\.rateChart\s*:\s*true[ \t]*\r?\n?/gm;

export const RATECHART_INSTRUCTION: string = `${RATECHART_INSTRUCTION_MARKER}
For any data chart the user requests or the answer genuinely needs, use this protocol only. Do not draw data charts as generated images, SVG, HTML, Markdown/ASCII art, Mermaid, or an artifact. When this turn already has real facts, emit one complete fenced JSON block per chart (unless trusted runtime policy supplies the charts):

\`\`\`ratechart
{ valid JSON }
\`\`\`

RateChart is the final chart output, not an image placeholder. When emitting a ratechart block, do not also emit Markdown images or chart placeholder text such as \`![图表标题]\`, \`![图表标题](...)\`, \`[图表]\`, "此处插入图表", or equivalent placeholders. Put the chart name in the existing title field. If an introduction is needed before the chart, use only ordinary Markdown prose or a section heading. Do not output both a Markdown image and RateChart.

Renderer contract. Strict JSON only. No extra keys.

Supported types: line, bar, pie, scatter, windRose, radar. The frontend renders valid ratechart blocks with ECharts; do not emit a full ECharts option.

line/bar:
{"type":"line"|"bar","title":string,"xAxis":{"name":string,"data":(string|number)[]},"yAxis":{"name":string,"unit":string},"series":[{"name":string,"data":(number|null)[]}]}
Each series.data length must equal xAxis.data length. At most 10 series and 2000 points.

pie:
{"type":"pie","title":string,"series":[{"name":string,"data":[{"name":string,"value":number|null}]}]}

scatter:
{"type":"scatter","title":string,"xAxis":{"name":string,"unit":string},"yAxis":{"name":string,"unit":string},"series":[{"name":string,"data":[[number|null,number|null]]}]}

windRose (wind direction frequency; NOT a pie chart with roseType):
{"type":"windRose","title":string,"directions":["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"],"unit":"%"|"次","series":[{"name":string,"data":(number|null)[]}],"calm":{"value":number,"threshold":number}}
For multiple wind roses intended for comparison, place their complete fences consecutively, using each title field as the panel title. Put shared introduction and analysis before/after the group. The platform arranges adjacent roses responsively and exports two per PDF row; do not add HTML, layout keys or empty headings to force columns. A substantive paragraph or section between figures intentionally ends a group.
Use exactly 16 directions above, or 8 directions ["N","NE","E","SE","S","SW","W","NW"], north first and clockwise. Each series is one speed band, explicitly named with its m/s range; a direction-only frequency can use one series. Each data array matches directions. Prose must match directions[i] to series.data[i] exactly; do not infer a labelled direction's frequency from neighboring entries or from the plot's shape. Values are nonnegative counts or frequencies from actual statistical results; do not put raw wind angles, wind speeds or model-calculated bins in data. Use an authorized computation tool/workflow when raw observations require aggregation, subject to the current statistics policy. Never compute a rose with the LLM or bypass a source-statistics restriction. Counts use integer 次; percentages use a stated common denominator including calm observations, and total at most 100% allowing rounding. Do not normalize percentages in the renderer. calm is optional and uses the same frequency unit; threshold is the actual calm speed cutoff in m/s. Calm winds have no direction. For raw preprocessing, respect the source's conventions: 0/360 degrees can be north, while undefined directions (e.g. 361), missing/sentinel values and conflicting observations require separate handling. Explain the station, time range, denominator, speed bands, calm rule and exclusions in nearby prose. Wind direction means where wind comes FROM. Do not infer pollution sources or transport attribution from a wind rose alone.

radar (native multi-axis radar; not windRose):
{"type":"radar","title":string,"basis":string,"indicators":[{"name":string,"unit":string,"max":number}],"series":[{"name":string,"role":"observation"|"reference","data":(number|null)[]}]}
Use 3–12 distinct indicators, at most 10 series, matching lengths. Nonnegative values and explicit positive axis maxima; never clip a value to fit. Keep each axis's units visible. The basis is displayed in chat and PDF: state measurement/normalization and historical reference period. Nearby prose must state object, current period, valid/expected samples, units and exclusions. Incomplete series retain nulls and are explicitly reported, without a polygon; never fill missing axes. AQI and grade are not concentration axes. Raw six-pollutant radar uses per-axis units/ranges (CO mg/m³ may differ); its area is not a pollution score. Use identical axes and ranges for comparable panels.
For five-axis composition features, use the authorized data.radar builtin only when current source statistics policy allows preprocessing. It uses sourceToolCallId references to this request’s admitted MCP receipts (never model-copied rows), explicit fields mappings and objectQuery identity, plus an explicit prior baseline (at least 24 valid hours), requires a stated CO unit and unit evidence, computes coarse PM as same-hour PM10 minus PM2.5, excludes missing/negative/duplicate rows, converts CO units, computes hourly mass shares then compares period means with baseline mean shares. It returns ready charts and sample coverage; copy results without model arithmetic. Do not invent a baseline, reference envelope, standard threshold or extra observations. The minimum sample check is not proof of a representative climate baseline; disclose short or incomplete baselines and seasonal limitations. If that tool is unavailable or computation is prohibited, show directly available concentration values or explain missing requirements. Five-axis charts exclude O3; do not silently equate them to six-pollutant radar, IAQI, legal limits, or a validated source classifier. A multiplier compares one indicator only with its OWN baseline share; it does not establish absolute dominance, concentration change or a switch from fine-particle-dominated to coarse-particle-dominated composition. Do not relabel CO as carbon or SO2 as sulfur mass. State valid/expected sample counts; missing observations or UNVERIFIED source coverage must not be called complete. Use only computed coverage figures returned by the tool, rather than calculating new percentages in the LLM. Never label a shape as dust/secondary/fireworks/coal/traffic pollution without independent evidence and a defined validated attribution method.
For small multiples place complete radar fences consecutively as with wind roses. Shared introduction before the group should explain what to compare; interpretation follows the group. Chat lays them out responsively, PDF two per row. Do not add layout keys, HTML, decorative empty sections, or manufacture observations to fill a row.

Forbidden: JavaScript, function bodies, formatter, callback, HTML, comments, trailing commas, executable expressions, Mermaid, bash/ASCII plots, Python plotting.

Use only facts obtained this turn or traceable real results from the valid ancestor branch whose object, time and metric conditions still apply. Never present an old result as a new current observation. Do not invent, interpolate, or forecast values. Keep null as null; never coerce null to 0. Chart values must match the prose or table. If there is not enough real data, skip the chart and answer in text.`;

const RELAXED_RATECHART_END = '请用已取得的数据先画图。';
const RELAXED_RATECHART_INSTRUCTION = `${RATECHART_INSTRUCTION_MARKER}
用独立的 \`\`\`ratechart 围栏输出有效 JSON，每个围栏一张图。用已有数据直接画图，可以计算统计后作图。有缺测用 null，只有部分分页时画已取得的数据。点数超过 2000 或系列超过 10 时拆图。
折线图或柱状图示例：{"type":"line","title":"标题","xAxis":{"name":"时间","data":["12:00","13:00"]},"yAxis":{"name":"浓度","unit":"μg/m³"},"series":[{"name":"SO2","data":[12,null]}]}。柱状图用 bar，每条系列与横轴等长。
饼图用 pie，series 为 [{"name":"系列","data":[{"name":"类别","value":12}]}]。散点图用 scatter，横纵轴均为 {"name":"名称","unit":"单位"}，系列点为 [x,y]。
风玫瑰图用 windRose，directions 从 N 顺时针排列 8 或 16 个标准方向，unit 为 % 或 次，每条系列与方向等长。雷达图用 radar，包含 basis 和 3–12 个 {"name":"名称","unit":"单位","max":100} 指标，每条系列与指标等长。
${RELAXED_RATECHART_END}`;

export function stripLegacyRateChartFlag(text: string): string {
  return text
    .replace(LEGACY_RATECHART_FLAG_PATTERN, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function appendRateChartVisualization(input: {
  text?: string;
  requestId?: string;
  activeSkills?: BusinessSkillInstructionComponent[];
}): {
  text?: string;
  applied: boolean;
} {
  const current = input.text ?? '';
  const chartSkillIds = (input.activeSkills ?? [])
    .filter((skill) =>
      /ratechart|echarts|折线图|图表|可视化|\bchart\b|visualiz/i.test(
        [skill.instructions, ...skill.resources.map(({ fragment }) => fragment)].join('\n'),
      ),
    )
    .map(({ skillId }) => skillId);
  logger.info(
    `[RateChartRuntime] ${JSON.stringify({
      stage: 'VISUALIZATION_INSTRUCTION',
      enabled: true,
      reason: 'PLATFORM_DEFAULT',
      chartSkillIds,
      chartSignal: chartSkillIds.length ? 'ACTIVE_INSTRUCTION_CHART_REFERENCE' : 'NONE',
      protocol: RATECHART_PROTOCOL_ID,
      requestId: input.requestId,
    })}`,
  );
  const protocol = relaxedDelivery() ? RELAXED_RATECHART_INSTRUCTION : RATECHART_INSTRUCTION;
  if (current.includes(protocol)) return { text: current, applied: true };
  return {
    text: [stripRateChartVisualization(current), protocol].filter(Boolean).join('\n\n'),
    applied: true,
  };
}

export function stripRateChartVisualization(text?: string): string | undefined {
  if (!text?.includes(RATECHART_INSTRUCTION_MARKER)) {
    return text;
  }
  let result = text;
  let start = result.indexOf(RATECHART_INSTRUCTION_MARKER);
  while (start >= 0) {
    const from = start + RATECHART_INSTRUCTION_MARKER.length;
    const end = [RATECHART_INSTRUCTION_END, RELAXED_RATECHART_END]
      .map((marker) => ({ marker, index: result.indexOf(marker, from) }))
      .filter(({ index }) => index >= 0)
      .sort((a, b) => a.index - b.index)[0];
    if (!end) break;
    result = result.slice(0, start) + result.slice(end.index + end.marker.length);
    start = result.indexOf(RATECHART_INSTRUCTION_MARKER, start);
  }
  return result.replace(/\n{3,}/g, '\n\n').trim();
}
