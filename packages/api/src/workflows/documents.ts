import { createHash } from 'node:crypto';
import { z } from 'zod';
import JSZip from 'jszip';
import { load } from 'cheerio';
import path from 'node:path';
import type { WorkflowExecutionIdentity, WorkflowObject } from '@lorehelm/data-provider';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '../artifacts/persist';
import type { SandboxFile, SandboxHealth } from '../sandbox/contract';
import { validateArtifactBytes } from '../artifacts/validate';
import { ARTIFACT_MIMES } from '../artifacts/formats';
import { assertSafeZipSize } from '../files/documents/zipSafety';
import { assertSafeValue, WorkflowError } from './validation';
import { assertWorkflowPythonHealth } from './python';
import type { WorkflowPythonClient } from './python';
import { executeWorkflowToolPackage } from './toolExecutor';

const filename = z
  .string()
  .min(1)
  .max(180)
  .refine(
    (value) => !/[\\/]/.test(value) && !Array.from(value).some((char) => char.charCodeAt(0) < 32),
  );
const text = z.string().max(12000);
const scalar = z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null()]);
type WorkflowWordInput = {
  title: string;
  subtitle?: string;
  sections: Array<{
    heading?: string;
    paragraphs: string[];
    table?: {
      columns: Array<{ key: string; label: string }>;
      rows: Array<Record<string, string | number | boolean | null>>;
    };
  }>;
  format: 'docx' | 'docx+pdf';
  filename: string;
};
export const workflowWordInputSchema: z.ZodType<WorkflowWordInput, z.ZodTypeDef, unknown> = z
  .object({
    title: z.string().trim().min(1).max(300),
    subtitle: z.string().max(1000).optional(),
    sections: z
      .array(
        z
          .object({
            heading: z.string().max(300).optional(),
            paragraphs: z.array(text).max(100).default([]),
            table: z
              .object({
                columns: z
                  .array(
                    z
                      .object({
                        key: z.string().min(1).max(160),
                        label: z.string().min(1).max(160),
                      })
                      .strict(),
                  )
                  .min(1)
                  .max(12),
                rows: z.array(z.record(scalar)).max(500),
              })
              .strict()
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(40),
    format: z.enum(['docx', 'docx+pdf']).default('docx+pdf'),
    filename: filename
      .refine(
        (value) => /\.(?:docx|pdf)$/i.test(value),
        'Use a .docx filename, or .pdf with format="docx+pdf".',
      )
      .default('report.docx'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (/\.pdf$/i.test(data.filename) && data.format !== 'docx+pdf')
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['filename'],
        message: 'A .pdf filename requires format="docx+pdf"; use .docx for Word-only output.',
      });
  })
  .transform((data) => ({ ...data, filename: data.filename.replace(/\.pdf$/i, '.docx') }));

export function documentInputError(error?: z.ZodError): WorkflowError {
  const failure = new WorkflowError('WORKFLOW_DOCUMENT_INPUT_INVALID');
  if (error)
    failure.message +=
      ': ' +
      error.issues
        .slice(0, 3)
        .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
        .join('; ');
  return failure;
}
export const workflowPdfInputSchema: z.ZodType<
  { fileId: string; filename: string },
  z.ZodTypeDef,
  unknown
> = z
  .object({
    fileId: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_-]+$/),
    filename: filename.refine((value) => /\.pdf$/i.test(value)).default('report.pdf'),
  })
  .strict();

export type WorkflowDocumentOperation = 'word.generate' | 'pdf.convert';
export type WorkflowDocumentFileRef = Pick<
  PrivateArtifactFile,
  'file_id' | 'filename' | 'type' | 'bytes'
> & { sha256: string };
export type WorkflowDocumentResult = {
  result: WorkflowObject;
  artifacts: WorkflowDocumentFileRef[];
  files: PrivateArtifactFile[];
};
export const WORKFLOW_DOCUMENT_VERSION = '1.0.0';

// Fixed image-owned report helper; request JSON is data and never interpolated into Python.
export const WORKFLOW_DOCUMENT_CODE = `import json, sys, shutil, subprocess, uuid
from pathlib import Path
sys.path.insert(0, '/opt/lorehelm')
from docx.shared import Inches, Pt, RGBColor
from report import Report
request = json.loads(Path('/inputs/document.json').read_text(encoding='utf-8'))
output = Path('/workspace/output')
output.mkdir(parents=True, exist_ok=True)
if request['operation'] == 'word.generate':
    data = request['data']
    report = Report(data['title'])
    section = report.document.sections[0]
    section.page_width, section.page_height = Inches(8.5), Inches(11)
    report.width = 7.2
    report.document.styles['Normal'].font.size = Pt(11)
    for style in ('Normal', 'Title', 'Heading 1', 'Heading 2', 'Heading 3'):
        report.document.styles[style].font.color.rgb = RGBColor(0, 0, 0)
    if data.get('subtitle'):
        report.paragraph(data['subtitle'])
    for item in data['sections']:
        if item.get('heading'):
            report.paragraph(item['heading'], 'Heading 1')
        for paragraph in item.get('paragraphs', []):
            report.paragraph(paragraph)
        if item.get('table'):
            report.table(item['table']['columns'], item['table']['rows'])
    report.save(str(output / 'document.docx'), pdf=data['format'] == 'docx+pdf')
elif request['operation'] == 'pdf.convert':
    source = Path('/inputs/files/source.docx')
    converted = output / 'source.pdf'
    process = subprocess.run(['/usr/bin/libreoffice', '-env:UserInstallation=file:///tmp/lo-' + uuid.uuid4().hex,
        '--headless', '--convert-to', 'pdf:writer_pdf_Export', '--outdir', str(output), str(source)],
        capture_output=True, text=True, timeout=45)
    if process.returncode or not converted.is_file() or not converted.read_bytes().startswith(b'%PDF-'):
        raise RuntimeError('DOCUMENT_PDF_CONVERSION_FAILED')
    converted.rename(output / 'document.pdf')
else:
    raise RuntimeError('DOCUMENT_OPERATION_INVALID')
print(json.dumps({'generated': True, 'operation': request['operation']}, ensure_ascii=False))`;
export const WORKFLOW_DOCUMENT_DIGEST: string = createHash('sha256')
  .update(WORKFLOW_DOCUMENT_CODE)
  .digest('hex');

export function assertWorkflowDocumentHealth(
  health: SandboxHealth | undefined,
  imageId?: string,
): asserts health is SandboxHealth & { imageId: string } {
  assertWorkflowPythonHealth(health, imageId);
  if (
    !health.dependencies['python-docx'] ||
    !health.dependencies.libreoffice ||
    health.dependencies['lorehelm-report'] !== '3'
  )
    throw new WorkflowError('WORKFLOW_DOCUMENT_DEPENDENCIES_UNAVAILABLE', 503);
}

function file(path: string, bytes: Buffer): SandboxFile {
  return {
    path,
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

/** A conservative offline DOCX admission gate, in addition to existing ZIP/byte validation. */
export async function validateWorkflowDocumentSource(bytes: Buffer): Promise<void> {
  await validateArtifactBytes(bytes, {
    mimeType: ARTIFACT_MIMES.docx,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  const names = new Set<string>();
  await assertSafeZipSize(bytes, {
    maxEntries: 1024,
    maxEntryBytes: 10 * 1024 * 1024,
    maxTotalBytes: 40 * 1024 * 1024,
    timeoutMs: 8000,
    checkEntry: (name, mode) => {
      const canonical = name.replace(/\/$/, '').toLowerCase();
      if (
        names.has(canonical) ||
        name.startsWith('/') ||
        /[\\:]/.test(name) ||
        Array.from(name).some((char) => char.charCodeAt(0) < 32) ||
        name.split('/').some((part) => part === '.' || part === '..') ||
        (mode & 0o170000) === 0o120000
      )
        throw new WorkflowError('WORKFLOW_DOCUMENT_ACTIVE_CONTENT_REJECTED');
      names.add(canonical);
    },
  });
  const zip = await JSZip.loadAsync(bytes);
  for (const [name, entry] of Object.entries(zip.files)) {
    if (/(?:vbaProject|activeX|embeddings|customUI)(?:\/|\.|$)/i.test(name))
      throw new WorkflowError('WORKFLOW_DOCUMENT_ACTIVE_CONTENT_REJECTED');
    if (entry.dir || !/\.(xml|rels)$/i.test(name)) continue;
    const xml = await entry.async('string');
    if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml))
      throw new WorkflowError('WORKFLOW_DOCUMENT_ACTIVE_CONTENT_REJECTED');
    const $ = load(xml, { xmlMode: true });
    for (const element of $('*').toArray()) {
      if (element.type !== 'tag') continue;
      const node = $(element);
      const tag = element.name.split(':').pop();
      if (
        tag === 'altChunk' ||
        /macroEnabled|vbaProject|oleObject|activeX/i.test(node.attr('ContentType') ?? '') ||
        (tag === 'Relationship' &&
          (/^external$/i.test(node.attr('TargetMode') ?? '') ||
            /attachedTemplate|oleObject|vbaProject/i.test(node.attr('Type') ?? '')))
      )
        throw new WorkflowError('WORKFLOW_DOCUMENT_ACTIVE_CONTENT_REJECTED');
      if (tag === 'Relationship') {
        let target: string;
        try {
          target = decodeURIComponent((node.attr('Target') ?? '').split('#')[0]);
        } catch {
          throw new WorkflowError('WORKFLOW_DOCUMENT_ACTIVE_CONTENT_REJECTED');
        }
        const part = path.posix.normalize(
          target.startsWith('/')
            ? target.slice(1)
            : path.posix.join(path.posix.dirname(path.posix.dirname(name)), target),
        );
        if (
          !target ||
          /[\\:]/.test(target) ||
          target.startsWith('//') ||
          part.startsWith('../') ||
          !zip.file(part)
        )
          throw new WorkflowError('WORKFLOW_DOCUMENT_ACTIVE_CONTENT_REJECTED');
      }
      if (
        (tag === 'instrText' || tag === 'fldSimple') &&
        /\b(?:DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|DATABASE|LINK|MACROBUTTON)\b/i.test(
          node.text() + ' ' + (node.attr('w:instr') ?? ''),
        )
      )
        throw new WorkflowError('WORKFLOW_DOCUMENT_ACTIVE_CONTENT_REJECTED');
    }
  }
}

export async function executeWorkflowDocument(input: {
  identity: WorkflowExecutionIdentity;
  workflowId: string;
  versionId: string;
  runId: string;
  nodeId: string;
  idempotencyKey?: string;
  operation: WorkflowDocumentOperation;
  imageId: string;
  inputs: WorkflowObject;
  signal: AbortSignal;
  authorize: () => Promise<void>;
  storage: PrivateArtifactStorage;
  client?: WorkflowPythonClient;
  loadFile?: (fileId: string) => Promise<{ file: PrivateArtifactFile; bytes: Buffer }>;
  authorizeFile?: (fileId: string) => Promise<void>;
}): Promise<WorkflowDocumentResult> {
  if (
    !input.identity.tenantId ||
    !input.identity.userId ||
    !input.identity.assistantId ||
    !input.identity.conversationId ||
    !input.identity.messageId ||
    !input.workflowId ||
    !input.versionId ||
    !input.runId ||
    !input.nodeId
  )
    throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  assertSafeValue(input.inputs, 512000);
  let schema: typeof workflowWordInputSchema | typeof workflowPdfInputSchema | undefined;
  if (input.operation === 'word.generate') schema = workflowWordInputSchema;
  else if (input.operation === 'pdf.convert') schema = workflowPdfInputSchema;
  const parsed = schema?.safeParse(input.inputs);
  if (!parsed?.success) throw documentInputError(parsed?.error);
  const data = parsed.data;
  if ('sections' in data)
    for (const section of data.sections)
      if (section.table) {
        const keys = section.table.columns.map((column) => column.key);
        if (
          new Set(keys).size !== keys.length ||
          section.table.rows.some((row) => keys.some((key) => !Object.hasOwn(row, key)))
        )
          throw new WorkflowError('WORKFLOW_DOCUMENT_TABLE_INVALID');
      }
  const timeout = AbortSignal.timeout(105000);
  const signal = AbortSignal.any([input.signal, timeout]);
  const sourceId = 'fileId' in data ? data.fileId : undefined;
  const check = async () => {
    signal.throwIfAborted();
    await input.authorize();
    if (sourceId) {
      if (!input.authorizeFile) throw new WorkflowError('WORKFLOW_DOCUMENT_FILE_FORBIDDEN', 403);
      await input.authorizeFile(sourceId);
    }
    signal.throwIfAborted();
  };
  await check();
  const inputs = [
    file('document.json', Buffer.from(JSON.stringify({ operation: input.operation, data }))),
  ];
  if (sourceId) {
    if (!input.loadFile) throw new WorkflowError('WORKFLOW_DOCUMENT_FILE_FORBIDDEN', 403);
    const source = await input.loadFile(sourceId);
    if (
      source.file.file_id !== sourceId ||
      source.file.tenantId !== input.identity.tenantId ||
      String(source.file.user) !== input.identity.userId ||
      !/\.docx$/i.test(source.file.filename) ||
      source.file.type !== ARTIFACT_MIMES.docx ||
      source.file.bytes !== source.bytes.length ||
      source.bytes.length > 10 * 1024 * 1024 ||
      ((source.file.expiresAt ?? source.file.expiredAt) &&
        new Date((source.file.expiresAt ?? source.file.expiredAt) as string).getTime() <=
          Date.now())
    )
      throw new WorkflowError('WORKFLOW_DOCUMENT_FILE_FORBIDDEN', 403);
    await validateWorkflowDocumentSource(source.bytes);
    const admitted = file('files/source.docx', source.bytes);
    if (
      source.file.metadata?.sandbox?.sha256 &&
      source.file.metadata.sandbox.sha256 !== admitted.sha256
    )
      throw new WorkflowError('WORKFLOW_DOCUMENT_FILE_CHANGED', 409);
    inputs.push(admitted);
  }
  let outputs = ['document.docx'];
  if (input.operation === 'pdf.convert') outputs = ['document.pdf'];
  else if ('format' in data && data.format === 'docx+pdf')
    outputs = ['document.docx', 'document.pdf'];
  const generated = await executeWorkflowToolPackage({
    ...input,
    signal,
    authorize: check,
    package: {
      id: 'builtin-documents',
      version: WORKFLOW_DOCUMENT_VERSION,
      digest: WORKFLOW_DOCUMENT_DIGEST,
      files: [file('workflow-document.py', Buffer.from(WORKFLOW_DOCUMENT_CODE))],
      code: "exec(compile(open('/skill/workflow-document.py', encoding='utf-8').read(), '/skill/workflow-document.py', 'exec'))",
    },
    inputs,
    outputs: outputs.map((path) => ({
      path,
      filename:
        data.filename.replace(/\.(?:docx|pdf)$/i, '') + (path.endsWith('.pdf') ? '.pdf' : '.docx'),
    })),
    validateHealth: (health) => assertWorkflowDocumentHealth(health, input.imageId),
    validateResult: (value) => {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        value.generated !== true ||
        value.operation !== input.operation
      )
        throw new WorkflowError('WORKFLOW_DOCUMENT_GENERATION_FAILED');
    },
  });
  return {
    result: {
      operation: input.operation,
      generated: true,
      validated: true,
      stored: true,
      delivered: false,
    },
    artifacts: generated.artifacts,
    files: generated.files,
  };
}
