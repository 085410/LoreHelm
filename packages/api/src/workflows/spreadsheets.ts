import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { WorkflowObject, WorkflowToolDescriptor } from '@lorehelm/data-provider';
import type { SandboxHealth, SandboxFile } from '../sandbox/contract';
import { assertWorkflowPythonHealth } from './python';
import { WorkflowError, assertSafeValue } from './validation';
import { executeWorkflowToolPackage } from './toolExecutor';
import type { WorkflowToolPackageInput, WorkflowToolPackageResult } from './toolExecutor';

const value = z.union([z.string().max(8000), z.number().finite(), z.boolean(), z.null()]);
type WorkflowSpreadsheetInput = {
  filename: string;
  sheets: Array<{
    name: string;
    columns: Array<{ key: string; label: string }>;
    rows: Array<Record<string, string | number | boolean | null>>;
  }>;
};
export const workflowSpreadsheetInputSchema: z.ZodType<
  WorkflowSpreadsheetInput,
  z.ZodTypeDef,
  unknown
> = z
  .object({
    filename: z
      .string()
      .min(1)
      .max(180)
      .regex(/^[^\\/]+\.xlsx$/i)
      .refine((name) => !Array.from(name).some((char) => char.charCodeAt(0) < 32))
      .default('report.xlsx'),
    sheets: z
      .array(
        z
          .object({
            name: z
              .string()
              .min(1)
              .max(31)
              .refine(
                (name) => !/[\\/?*:[\]]/.test(name) && !name.startsWith("'") && !name.endsWith("'"),
              ),
            columns: z
              .array(
                z
                  .object({ key: z.string().min(1).max(160), label: z.string().min(1).max(160) })
                  .strict(),
              )
              .min(1)
              .max(30),
            rows: z.array(z.record(value)).max(2000),
          })
          .strict(),
      )
      .min(1)
      .max(10),
  })
  .strict();

export const WORKFLOW_SPREADSHEET_VERSION = '1.0.0';
export const WORKFLOW_SPREADSHEET_CODE = `import json, subprocess
from pathlib import Path
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Border, Side, Alignment
from openpyxl.utils import get_column_letter
data = json.loads(Path('/inputs/spreadsheet.json').read_text(encoding='utf-8'))
book = Workbook()
book.remove(book.active)
border = Side(style='thin', color='D9D9D9')
for item in data['sheets']:
    sheet = book.create_sheet(item['name'])
    columns = item['columns']
    sheet.append([column['label'] for column in columns])
    for record in item['rows']:
        sheet.append([record[column['key']] for column in columns])
    for row in sheet:
        for cell in row:
            if isinstance(cell.value, str):
                cell.data_type = 's'
            cell.font = Font(name='Noto Sans CJK JP', size=11, bold=cell.row == 1, color='000000')
            cell.fill = PatternFill('solid', fgColor='EDF1F5' if cell.row == 1 else ('F8FAFC' if cell.row % 2 == 0 else 'FFFFFF'))
            cell.border = Border(left=border, right=border, top=border, bottom=border)
            cell.alignment = Alignment(vertical='center', wrap_text=True)
    for index, column in enumerate(columns, 1):
        samples = [column['label']] + [str(record[column['key']] or '') for record in item['rows']]
        width = max(sum(2 if ord(char) > 127 else 1 for char in sample) for sample in samples)
        sheet.column_dimensions[get_column_letter(index)].width = min(48, max(12, width + 3))
    sheet.freeze_panes = 'A2'
    sheet.auto_filter.ref = sheet.dimensions
    sheet.sheet_view.showGridLines = False
source = Path('/workspace/source.xlsx')
target = Path('/workspace/output/workbook.xlsx')
target.parent.mkdir(parents=True, exist_ok=True)
book.save(source)
result = subprocess.run(['/usr/bin/python3', '-I', '/opt/lorehelm/spreadsheet.py', str(source), str(target)], capture_output=True, text=True, timeout=70)
if result.returncode or not target.is_file():
    raise RuntimeError('WORKFLOW_XLSX_RENDER_FAILED')
receipt = json.loads(result.stdout)
if receipt.get('status') != 'RECALCULATED' or receipt.get('errors') or receipt.get('missingCachedResults'):
    raise RuntimeError('WORKFLOW_XLSX_RENDER_FAILED')
print(json.dumps({'generated': True, 'sheets': len(data['sheets']), 'rows': sum(len(item['rows']) for item in data['sheets']), 'formulas': 0}, ensure_ascii=False))`;
export const WORKFLOW_SPREADSHEET_DIGEST: string = createHash('sha256')
  .update(WORKFLOW_SPREADSHEET_CODE)
  .digest('hex');

function assertSpreadsheetHealth(
  health: SandboxHealth | undefined,
  imageId?: string,
): asserts health is SandboxHealth & { imageId: string } {
  assertWorkflowPythonHealth(health, imageId);
  if (
    !health.dependencies.openpyxl ||
    !health.dependencies.libreoffice ||
    health.dependencies['lorehelm-spreadsheet'] !== '1'
  )
    throw new WorkflowError('WORKFLOW_SPREADSHEET_DEPENDENCIES_UNAVAILABLE', 503);
}

export function createBuiltinSpreadsheetTool(options: {
  canExecute: boolean;
  health?: SandboxHealth;
}): WorkflowToolDescriptor {
  let reason: string | undefined;
  try {
    if (!options.canExecute) throw new WorkflowError('WORKFLOW_CODE_FORBIDDEN', 403);
    assertSpreadsheetHealth(options.health);
  } catch (error) {
    reason =
      error instanceof WorkflowError ? error.code : 'WORKFLOW_SPREADSHEET_DEPENDENCIES_UNAVAILABLE';
  }
  return {
    ref: {
      source: 'builtin',
      resourceId: 'spreadsheets',
      operation: 'xlsx.generate',
      version: WORKFLOW_SPREADSHEET_VERSION,
      digest: WORKFLOW_SPREADSHEET_DIGEST,
      ...(options.health?.imageId ? { imageId: options.health.imageId } : {}),
    },
    resourceName: '表格处理',
    name: '创建 Excel 工作簿',
    description:
      '将结构化数据导出为具有中文表头的 XLSX。文本按字面值保存，不执行输入中的公式、宏或外部链接。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sheets'],
      properties: {
        filename: { type: 'string', default: 'report.xlsx' },
        sheets: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'columns', 'rows'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 31 },
              columns: {
                type: 'array',
                minItems: 1,
                maxItems: 30,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['key', 'label'],
                  properties: { key: { type: 'string' }, label: { type: 'string' } },
                },
              },
              rows: {
                type: 'array',
                maxItems: 2000,
                items: {
                  type: 'object',
                  additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
                },
              },
            },
          },
        },
      },
    },
    output: {
      kind: 'schema',
      schema: {
        type: 'object',
        required: ['result', 'artifacts'],
        properties: {
          result: {
            type: 'object',
            properties: {
              generated: { type: 'boolean' },
              sheets: { type: 'integer' },
              rows: { type: 'integer' },
              formulas: { type: 'integer' },
            },
          },
          artifacts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                file_id: { type: 'string' },
                filename: { type: 'string' },
                type: { type: 'string' },
                bytes: { type: 'integer' },
                sha256: { type: 'string' },
              },
            },
          },
        },
      },
    },
    adapter: 'builtin.spreadsheets',
    dependency: reason ? { status: 'UNAVAILABLE', reason } : { status: 'READY' },
    network: 'local',
    effect: 'artifact',
  };
}

export async function executeBuiltinSpreadsheet(
  input: Omit<WorkflowToolPackageInput, 'package' | 'outputs' | 'inputs'> & {
    inputs: WorkflowObject;
  },
): Promise<WorkflowToolPackageResult> {
  assertSafeValue(input.inputs, 512000);
  const parsed = workflowSpreadsheetInputSchema.safeParse(input.inputs);
  if (!parsed.success) throw new WorkflowError('WORKFLOW_SPREADSHEET_INPUT_INVALID');
  const data = parsed.data;
  if (
    new Set(data.sheets.map((sheet) => sheet.name.toLowerCase())).size !== data.sheets.length ||
    data.sheets.some(
      (sheet) =>
        new Set(sheet.columns.map((column) => column.key)).size !== sheet.columns.length ||
        sheet.rows.some((row) => sheet.columns.some((column) => !Object.hasOwn(row, column.key))),
    )
  )
    throw new WorkflowError('WORKFLOW_SPREADSHEET_INPUT_INVALID');
  const file = (path: string, bytes: Buffer): SandboxFile => ({
    path,
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  return executeWorkflowToolPackage({
    ...input,
    inputs: [file('spreadsheet.json', Buffer.from(JSON.stringify(data)))],
    package: {
      id: 'builtin-spreadsheets',
      version: WORKFLOW_SPREADSHEET_VERSION,
      digest: WORKFLOW_SPREADSHEET_DIGEST,
      files: [file('workflow-spreadsheet.py', Buffer.from(WORKFLOW_SPREADSHEET_CODE))],
      code: "exec(compile(open('/skill/workflow-spreadsheet.py', encoding='utf-8').read(), '/skill/workflow-spreadsheet.py', 'exec'))",
    },
    outputs: [{ path: 'workbook.xlsx', filename: data.filename }],
    validateHealth: (health) => assertSpreadsheetHealth(health, input.imageId),
    validateResult: (value) => {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        value.generated !== true ||
        value.sheets !== data.sheets.length ||
        value.formulas !== 0
      )
        throw new WorkflowError('WORKFLOW_SPREADSHEET_RESULT_INVALID');
    },
  });
}
