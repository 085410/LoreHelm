import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { SandboxFile } from './contract';
import type { ReportChart } from './charts';

export function assertReportExportMode(outputs: string[], inputs: SandboxFile[]): void {
  if (!outputs.some((path) => /\.(?:docx|pdf)$/.test(path))) return;
  if (inputs.some((file) => file.path.startsWith('files/'))) return;
  if (inputs.some((file) => file.path === 'presentation.json'))
    throw new Error('REPORT_MODE_REQUIRED');
}

export const skillReportOptions = z.object({
  title: z.string().trim().min(1).max(300),
  markdown: z.string().min(1).max(128000).optional(),
  preserveCharts: z.boolean().default(true),
  tables: z
    .array(
      z.object({
        index: z.number().int().min(0).max(30),
        sourceToolCallId: z.string().min(1).max(200),
        columns: z
          .array(
            z.object({
              key: z.string().min(1).max(200),
              label: z.string().min(1).max(200),
            }),
          )
          .min(1)
          .max(30),
      }),
    )
    .max(30)
    .default([]),
});

/** Instructions become immutable input bytes, never interpolated executable Python. */
export function skillReportPlan(
  report: z.infer<typeof skillReportOptions>,
  outputs: string[],
  toolCallId: string,
  charts: ReportChart[] = [],
): { code: string; input: SandboxFile } {
  if (
    !outputs.length ||
    outputs.length > 2 ||
    outputs.some(
      (path) =>
        !/\.(?:docx|pdf)$/.test(path) ||
        path.startsWith('/') ||
        path.includes('\\') ||
        path.split('/').some((part) => !part || part === '..'),
    )
  )
    throw new Error('REPORT_OUTPUTS_INVALID');
  const stems = outputs.map((path) => path.replace(/\.(?:docx|pdf)$/, ''));
  if (new Set(stems).size !== 1 || new Set(outputs).size !== outputs.length)
    throw new Error('REPORT_OUTPUTS_INVALID');
  if (new Set(report.tables.map((table) => table.index)).size !== report.tables.length)
    throw new Error('REPORT_TABLE_BINDING_DUPLICATE');
  const path =
    'report-' + createHash('sha256').update(toolCallId).digest('hex').slice(0, 32) + '.json';
  const bytes = Buffer.from(
    JSON.stringify({
      ...report,
      charts,
      output: '/workspace/output/' + stems[0] + '.docx',
      pdf: outputs.some((path) => path.endsWith('.pdf')),
    }),
  );
  return {
    code: `import sys, json\nsys.path.insert(0, "/opt/lorehelm")\nfrom report import render_request\nprint(json.dumps(render_request("/inputs/${path}"), ensure_ascii=False))`,
    input: {
      path,
      bytes: bytes.toString('base64'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
  };
}
