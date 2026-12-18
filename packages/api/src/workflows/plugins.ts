import type {
  WorkflowObject,
  WorkflowToolDescriptor,
  WorkflowToolReference,
} from '@lorehelm/data-provider';
import type { SandboxFile, SandboxHealth } from '../sandbox/contract';
import type { WorkflowPythonClient } from './python';
import type { WorkflowToolPackageResult } from './toolExecutor';
import { SkillExecutorClient } from '../sandbox/client';
import { WorkflowError } from './validation';
import { readWorkflowSandboxHealth } from './sandboxHealth';
import {
  assertWorkflowDocumentHealth,
  executeWorkflowDocument,
  WORKFLOW_DOCUMENT_DIGEST,
  WORKFLOW_DOCUMENT_VERSION,
} from './documents';
import { createBuiltinSpreadsheetTool, executeBuiltinSpreadsheet } from './spreadsheets';
import { createBuiltinComputationTool, executeBuiltinComputation } from './computation';
import { createBuiltinRadarTool, executeBuiltinRadar } from './radar';
import { createBuiltinPresentationTool, executeBuiltinPresentation } from './presentations';
import {
  executeWorkflowReport,
  WORKFLOW_TEMPLATE_VERSION,
  WORKFLOW_TEMPLATE_DIGEST,
  executeWorkflowVisualReport,
  WORKFLOW_VISUAL_DIGEST,
} from './templates';

const string = { type: 'string' };
const documentOutput: WorkflowObject = {
  type: 'object',
  required: ['result', 'artifacts'],
  properties: {
    result: {
      type: 'object',
      properties: {
        operation: string,
        generated: { type: 'boolean' },
        validated: { type: 'boolean' },
        stored: { type: 'boolean' },
        delivered: { type: 'boolean' },
      },
    },
    artifacts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['file_id', 'filename', 'type', 'bytes', 'sha256'],
        properties: {
          file_id: string,
          filename: string,
          type: string,
          bytes: { type: 'integer' },
          sha256: string,
        },
      },
    },
  },
};
export const workflowWordToolInput: WorkflowObject = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'sections'],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 300 },
    subtitle: { type: 'string', maxLength: 1000 },
    filename: {
      type: 'string',
      default: 'report.docx',
      pattern: '^[^/\\\\]+\\.(docx|pdf)$',
      description:
        '正式报告文件名，通常用 .docx；format="docx+pdf" 时也接受 .pdf，并生成同名的 Word 和 PDF。无需创建测试文档探测参数。',
    },
    format: {
      type: 'string',
      enum: ['docx', 'docx+pdf'],
      default: 'docx+pdf',
      description:
        'docx 仅生成 Word；docx+pdf 一次生成 Word 和 PDF，通常不需要再调用 pdf.convert。',
    },
    sections: {
      type: 'array',
      minItems: 1,
      maxItems: 40,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          heading: { type: 'string', maxLength: 300 },
          paragraphs: {
            type: 'array',
            default: [],
            maxItems: 100,
            items: { type: 'string', maxLength: 12000 },
          },
          table: {
            type: 'object',
            additionalProperties: false,
            required: ['columns', 'rows'],
            properties: {
              columns: {
                type: 'array',
                minItems: 1,
                maxItems: 12,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['key', 'label'],
                  properties: {
                    key: { type: 'string', minLength: 1, maxLength: 160 },
                    label: { type: 'string', minLength: 1, maxLength: 160 },
                  },
                },
              },
              rows: {
                type: 'array',
                maxItems: 500,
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
  },
};
export const workflowPdfToolInput: WorkflowObject = {
  type: 'object',
  additionalProperties: false,
  required: ['fileId'],
  properties: {
    fileId: { type: 'string', minLength: 1, maxLength: 100, pattern: '^[A-Za-z0-9_-]+$' },
    filename: { type: 'string', default: 'report.pdf', pattern: '^[^/\\\\]+\\.pdf$' },
  },
};

/** Fixed curated platform tools. No market lookup, installation, refresh or dependency download. */
export function createBuiltinWorkflowTools(options: {
  canExecute: boolean;
  health?: SandboxHealth;
}): WorkflowToolDescriptor[] {
  let reason: string | undefined;
  try {
    if (!options.canExecute) throw new WorkflowError('WORKFLOW_CODE_FORBIDDEN', 403);
    assertWorkflowDocumentHealth(options.health);
  } catch (error) {
    reason =
      error instanceof WorkflowError ? error.code : 'WORKFLOW_DOCUMENT_DEPENDENCIES_UNAVAILABLE';
  }
  const documents: WorkflowToolDescriptor[] = [
    {
      operation: 'word.generate',
      name: '创建 Word 报告',
      description: '将结构化章节、正文和表格确定性生成 Word，可同时导出 PDF。',
      schema: workflowWordToolInput,
    },
    {
      operation: 'pdf.convert',
      name: '将 Word 导出 PDF',
      description: '读取当前用户获授权的原始 DOCX 文件，在受控离线环境中转换为 PDF。',
      schema: workflowPdfToolInput,
    },
  ].map((tool) => ({
    ref: {
      source: 'builtin',
      resourceId: 'documents',
      operation: tool.operation,
      version: WORKFLOW_DOCUMENT_VERSION,
      digest: WORKFLOW_DOCUMENT_DIGEST,
      ...(options.health?.imageId ? { imageId: options.health.imageId } : {}),
    },
    resourceName: '文档处理',
    name: tool.name,
    description: tool.description,
    inputSchema: tool.schema,
    output: { kind: 'schema', schema: documentOutput },
    adapter: 'builtin.documents',
    dependency: reason ? { status: 'UNAVAILABLE', reason } : { status: 'READY' },
    network: 'local',
    effect: 'artifact',
  }));
  return [
    ...documents,
    ...(['word.report', 'word.visual'] as const).map(
      (operation): WorkflowToolDescriptor => ({
        ref: {
          source: 'builtin',
          resourceId: 'documents',
          operation,
          version: WORKFLOW_TEMPLATE_VERSION,
          digest: operation === 'word.visual' ? WORKFLOW_VISUAL_DIGEST : WORKFLOW_TEMPLATE_DIGEST,
          ...(options.health?.imageId ? { imageId: options.health.imageId } : {}),
        },
        resourceName: '文档处理',
        name:
          operation === 'word.visual'
            ? '生成图文报告（ECharts / 可选模板）'
            : '生成 Word / PDF 报告（可选模板）',
        description:
          '生成真实 Word / PDF；可绑定 DOCX 模板。模板正文须包含独立段落 {{report}}，支持 {{title}}、{{subtitle}} 和自定义占位符，保留原有页面、页眉页脚及样式。PDF 使用同一 DOCX 模板导出。',
        inputSchema: {
          ...workflowWordToolInput,
          ...(operation === 'word.visual' ? { required: ['title', 'markdown'] } : {}),
          properties: {
            ...(operation === 'word.visual'
              ? Object.fromEntries(
                  Object.entries(workflowWordToolInput.properties as WorkflowObject).filter(
                    ([key]) => key !== 'sections',
                  ),
                )
              : (workflowWordToolInput.properties as WorkflowObject)),
            templateFileId: {
              type: ['string', 'null'],
              description: '可选：当前用户上传的 DOCX 模板文件 ID。不传则使用默认排版。',
            },
            replacements: {
              type: 'object',
              additionalProperties: { type: 'string' },
              description: '可选：模板 {{字段名}} 的替换文本，不能包含代码。',
            },
            ...(operation === 'word.visual'
              ? {
                  markdown: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 128000,
                    description:
                      '与聊天展示相同的有序 Markdown 正文，原位包含合法 ratechart 代码块。图表复用原生 ECharts，最多8张；不接收 JS、URL 或图片路径。',
                  },
                }
              : {}),
          },
        },
        output: { kind: 'schema', schema: documentOutput },
        adapter: 'builtin.documents',
        dependency: reason ? { status: 'UNAVAILABLE', reason } : { status: 'READY' },
        network: 'local',
        effect: 'artifact',
      }),
    ),
    createBuiltinSpreadsheetTool(options),
    createBuiltinComputationTool(options),
    createBuiltinRadarTool(options),
    createBuiltinPresentationTool(options),
  ];
}

export function resolveBuiltinWorkflowTool(
  ref: WorkflowToolReference,
  options: { canExecute: boolean; health?: SandboxHealth },
): WorkflowToolDescriptor {
  if (ref.source === 'skill')
    throw new WorkflowError('WORKFLOW_LEGACY_PLUGIN_REQUIRES_REPAIR', 409);
  const descriptor = createBuiltinWorkflowTools(options).find(
    (tool) =>
      ref.source === 'builtin' &&
      tool.ref.resourceId === ref.resourceId &&
      tool.ref.operation === ref.operation,
  );
  if (!descriptor) throw new WorkflowError('WORKFLOW_BUILTIN_TOOL_NOT_FOUND', 404);
  if (
    (ref.version && ref.version !== descriptor.ref.version) ||
    (ref.digest && ref.digest !== descriptor.ref.digest)
  )
    throw new WorkflowError('WORKFLOW_BUILTIN_VERSION_CHANGED', 409);
  return descriptor;
}

export async function prepareBuiltinWorkflowTool(
  ref: WorkflowToolReference,
  authorize: () => Promise<void>,
  client: WorkflowPythonClient = new SkillExecutorClient(),
): Promise<WorkflowToolReference> {
  await authorize();
  const health = await readWorkflowSandboxHealth(client, ref.operation);
  const descriptor = resolveBuiltinWorkflowTool(ref, { canExecute: true, health });
  if (descriptor.dependency.status !== 'READY')
    throw new WorkflowError(descriptor.dependency.reason ?? 'WORKFLOW_BUILTIN_UNAVAILABLE', 503);
  await authorize();
  return descriptor.ref;
}

export async function executeBuiltinWorkflowTool(
  ref: WorkflowToolReference,
  input: Omit<Parameters<typeof executeWorkflowDocument>[0], 'operation' | 'imageId'> & {
    evidence?: SandboxFile[];
  },
): Promise<WorkflowToolPackageResult> {
  if (!ref.version || !ref.digest || !ref.imageId)
    throw new WorkflowError('WORKFLOW_BUILTIN_SNAPSHOT_REQUIRED', 409);
  resolveBuiltinWorkflowTool(ref, { canExecute: true });
  if (ref.resourceId === 'spreadsheets')
    return executeBuiltinSpreadsheet({ ...input, imageId: ref.imageId });
  if (ref.resourceId === 'python' && ref.operation === 'data.radar')
    return executeBuiltinRadar({ ...input, imageId: ref.imageId });
  if (ref.resourceId === 'python')
    return executeBuiltinComputation({ ...input, imageId: ref.imageId });
  if (ref.resourceId === 'presentations')
    return executeBuiltinPresentation({ ...input, imageId: ref.imageId });
  if (ref.operation === 'word.report')
    return executeWorkflowReport({ ...input, imageId: ref.imageId });
  if (ref.operation === 'word.visual')
    return executeWorkflowVisualReport({ ...input, imageId: ref.imageId });
  return executeWorkflowDocument({
    ...input,
    operation: ref.operation as 'word.generate' | 'pdf.convert',
    imageId: ref.imageId,
  });
}
