import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { load } from 'cheerio';
import { skillReportCharts } from '../sandbox/charts';
import { ARTIFACT_MIMES } from '../artifacts/formats';
import { WorkflowError, assertSafeValue } from './validation';
import { executeWorkflowToolPackage } from './toolExecutor';
import {
  executeWorkflowDocument,
  validateWorkflowDocumentSource,
  assertWorkflowDocumentHealth,
  workflowWordInputSchema,
  documentInputError,
  WORKFLOW_DOCUMENT_DIGEST,
} from './documents';

export const WORKFLOW_TEMPLATE_VERSION = '1.0.0';
export const WORKFLOW_TEMPLATE_CODE = `import json, sys, re
from pathlib import Path
sys.path.insert(0, '/opt/lorehelm')
from docx import Document
from docx.oxml.ns import qn
from docx.text.paragraph import Paragraph
from docx.parts.hdrftr import HeaderPart, FooterPart
from report import Report
data = json.loads(Path('/inputs/document.json').read_text(encoding='utf-8'))
document = Document('/inputs/files/template.docx')
values = dict(data.get('replacements', {}))
values.setdefault('title', data['title'])
values.setdefault('subtitle', data.get('subtitle', ''))
def paragraphs(container):
    yield from container.paragraphs
    for table in container.tables:
        for row in table.rows:
            for cell in row.cells:
                yield from paragraphs(cell)
all_paragraphs = list(paragraphs(document))
for part in document.part.related_parts.values():
    if isinstance(part, (HeaderPart, FooterPart)):
        all_paragraphs.extend(Paragraph(element, document) for element in part.element.iter(qn('w:p')))
anchors = [p for p in document.paragraphs if p.text.strip() == '{{report}}']
if len(anchors) != 1:
    raise RuntimeError('DOCUMENT_TEMPLATE_REPORT_ANCHOR_REQUIRED')
for paragraph in all_paragraphs:
    runs = paragraph.runs
    original = ''.join(run.text for run in runs)
    for match in reversed(list(re.finditer(r'\\{\\{([A-Za-z][A-Za-z0-9_]{0,79})\\}\\}', original))):
        key = match.group(1)
        if key == 'report':
            continue
        if key not in values:
            raise RuntimeError('DOCUMENT_TEMPLATE_VALUE_MISSING: ' + key)
        start, end = match.span()
        offset = 0
        for run in runs:
            length = len(run.text)
            left, right = max(start - offset, 0), min(end - offset, length)
            if left < right:
                run.text = run.text[:left] + (str(values[key]) if start >= offset else '') + run.text[right:]
            offset += length
report = Report()
report.document = document
section = document.sections[0]
report.width = (section.page_width - section.left_margin - section.right_margin) / 914400
anchor = anchors[0]._p
body = document.element.body
for item in data['sections']:
    previous = set(body)
    if item.get('heading'):
        report.paragraph(item['heading'], 'Heading 1')
    for text in item.get('paragraphs', []):
        report.paragraph(text)
    if item.get('table'):
        report.table(item['table']['columns'], item['table']['rows'])
    for element in list(body):
        if element not in previous:
            anchor.addprevious(element)
anchor.getparent().remove(anchor)
output = Path('/workspace/output')
output.mkdir(parents=True, exist_ok=True)
report.save(str(output / 'document.docx'), pdf=data['format'] == 'docx+pdf')
print(json.dumps({'generated': True, 'operation': 'word.report', 'templateApplied': True}))`;
export const WORKFLOW_TEMPLATE_DIGEST: string = createHash('sha256')
  .update(WORKFLOW_TEMPLATE_CODE + WORKFLOW_DOCUMENT_DIGEST)
  .digest('hex');

const visualBody = `class TemplateReport(Report):
    def __init__(self, title=None, charts=None):
        self.document = document
        self.width = (document.sections[0].page_width - document.sections[0].left_margin - document.sections[0].right_margin) / 914400
        self.charts = 0
        self.chart_files = {entry['source']: entry for entry in (charts or [])}
previous = set(body)
TemplateReport.from_markdown(data['markdown'], charts=data['charts'])
for element in list(body):
    if element not in previous:
        anchor.addprevious(element)
`;
export const WORKFLOW_VISUAL_CODE: string = WORKFLOW_TEMPLATE_CODE.replace(
  "document = Document('/inputs/files/template.docx')",
  `if data.get('useTemplate'):
    document = Document('/inputs/files/template.docx')
else:
    document = Report(data['title']).document
    if data.get('subtitle'):
        document.add_paragraph(data['subtitle'])
    document.add_paragraph('{{report}}')`,
)
  .replace(
    WORKFLOW_TEMPLATE_CODE.slice(
      WORKFLOW_TEMPLATE_CODE.indexOf("for item in data['sections']:"),
      WORKFLOW_TEMPLATE_CODE.indexOf('anchor.getparent().remove(anchor)'),
    ),
    visualBody,
  )
  .replace("'operation': 'word.report'", "'operation': 'word.visual'")
  .replace("'templateApplied': True", "'templateApplied': bool(data.get('useTemplate'))");
export const WORKFLOW_VISUAL_DIGEST: string = createHash('sha256')
  .update(WORKFLOW_VISUAL_CODE + ':RATECHART_V1')
  .digest('hex');

type ReportInput = Omit<Parameters<typeof executeWorkflowDocument>[0], 'operation'>;
type ReportMode = { code: string; digest: string; operation: 'word.report' | 'word.visual' };

/** A separate versioned operation preserves every existing word.generate publication. */
export async function executeWorkflowReport(
  input: ReportInput,
): ReturnType<typeof executeWorkflowDocument> {
  return executeReport(input, {
    code: WORKFLOW_TEMPLATE_CODE,
    digest: WORKFLOW_TEMPLATE_DIGEST,
    operation: 'word.report',
  });
}

export async function executeWorkflowVisualReport(
  input: ReportInput,
): ReturnType<typeof executeWorkflowDocument> {
  return executeReport(input, {
    code: WORKFLOW_VISUAL_CODE,
    digest: WORKFLOW_VISUAL_DIGEST,
    operation: 'word.visual',
  });
}

async function executeReport(
  input: ReportInput,
  mode: ReportMode,
): ReturnType<typeof executeWorkflowDocument> {
  assertSafeValue(input.inputs, 512000);
  const { templateFileId, replacements, ...original } = input.inputs;
  const reportInput = { ...original };
  const markdown = mode.operation === 'word.visual' ? reportInput.markdown : undefined;
  if (mode.operation === 'word.visual') {
    if (typeof markdown !== 'string' || !markdown.trim() || markdown.length > 128000)
      throw new WorkflowError('WORKFLOW_REPORT_MARKDOWN_INVALID');
    delete reportInput.markdown;
    reportInput.sections = [{ paragraphs: [] }];
  }
  const parsed = workflowWordInputSchema.safeParse(reportInput);
  if (!parsed.success) throw documentInputError(parsed.error);
  const useTemplate =
    templateFileId !== undefined && templateFileId !== null && templateFileId !== '';
  if (!useTemplate && mode.operation === 'word.report')
    return executeWorkflowDocument({ ...input, inputs: reportInput, operation: 'word.generate' });
  if (
    (useTemplate &&
      (typeof templateFileId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(templateFileId))) ||
    (replacements !== undefined &&
      (!replacements ||
        typeof replacements !== 'object' ||
        Array.isArray(replacements) ||
        Object.entries(replacements).some(
          ([key, value]) =>
            !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(key) ||
            typeof value !== 'string' ||
            value.length > 12000,
        )))
  )
    throw new WorkflowError('WORKFLOW_DOCUMENT_INPUT_INVALID');
  if (useTemplate && (!input.loadFile || !input.authorizeFile))
    throw new WorkflowError('WORKFLOW_DOCUMENT_FILE_FORBIDDEN', 403);
  const authorizeFile = input.authorizeFile;
  const check = async () => {
    input.signal.throwIfAborted();
    await input.authorize();
    if (useTemplate && typeof templateFileId === 'string') await authorizeFile!(templateFileId);
  };
  await check();
  const source =
    useTemplate && typeof templateFileId === 'string'
      ? await input.loadFile!(templateFileId)
      : undefined;
  if (
    source &&
    (source.file.file_id !== templateFileId ||
      source.file.tenantId !== input.identity.tenantId ||
      String(source.file.user) !== input.identity.userId ||
      source.file.type !== ARTIFACT_MIMES.docx ||
      !/\.docx$/i.test(source.file.filename) ||
      source.file.bytes !== source.bytes.length ||
      source.bytes.length > 10 * 1024 * 1024 ||
      ((source.file.expiresAt ?? source.file.expiredAt) != null &&
        !(Date.parse(String(source.file.expiresAt ?? source.file.expiredAt)) > Date.now())))
  )
    throw new WorkflowError('WORKFLOW_DOCUMENT_FILE_FORBIDDEN', 403);
  if (source) {
    await validateWorkflowDocumentSource(source.bytes);
    const zip = await JSZip.loadAsync(source.bytes);
    const xml = await zip.file('word/document.xml')?.async('string');
    const $ = load(xml ?? '', { xmlMode: true });
    const anchors = $('*')
      .toArray()
      .filter(
        (element) =>
          element.type === 'tag' &&
          element.name.split(':').pop() === 'p' &&
          element.parent?.type === 'tag' &&
          element.parent.name.split(':').pop() === 'body' &&
          $(element).text().trim() === '{{report}}',
      );
    if (anchors.length !== 1) throw new WorkflowError('WORKFLOW_DOCUMENT_TEMPLATE_ANCHOR_REQUIRED');
  }
  const data = parsed.data;
  for (const section of data.sections) {
    if (!section.table) continue;
    const keys = section.table.columns.map((column) => column.key);
    if (
      new Set(keys).size !== keys.length ||
      section.table.rows.some((row) => keys.some((key) => !Object.hasOwn(row, key)))
    )
      throw new WorkflowError('WORKFLOW_DOCUMENT_TABLE_INVALID');
  }
  const file = (path: string, bytes: Buffer) => ({
    path,
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  const assets = await (async () => {
    if (typeof markdown !== 'string') return { charts: [], files: [] };
    try {
      return await skillReportCharts(
        { markdown, preserveCharts: false },
        [],
        useTemplate ? 'standard' : 'report',
      );
    } catch {
      throw new WorkflowError('WORKFLOW_REPORT_CHART_INVALID');
    }
  })();
  if (assets.charts.length > 4) throw new WorkflowError('WORKFLOW_REPORT_CHART_LIMIT');
  const generated = await executeWorkflowToolPackage({
    ...input,
    authorize: check,
    package: {
      id: 'builtin-report-template',
      version: WORKFLOW_TEMPLATE_VERSION,
      digest: mode.digest,
      files: [file('report-template.py', Buffer.from(mode.code))],
      code: "exec(compile(open('/skill/report-template.py', encoding='utf-8').read(), '/skill/report-template.py', 'exec'))",
    },
    inputs: [
      file(
        'document.json',
        Buffer.from(
          JSON.stringify({
            ...data,
            replacements,
            ...(mode.operation === 'word.visual'
              ? { useTemplate, markdown, charts: assets.charts }
              : {}),
          }),
        ),
      ),
      ...(source ? [file('files/template.docx', source.bytes)] : []),
      ...assets.files,
    ],
    outputs: (data.format === 'docx+pdf'
      ? ['document.docx', 'document.pdf']
      : ['document.docx']
    ).map((path) => ({
      path,
      filename: data.filename.replace(/\.docx$/i, '') + (path.endsWith('.pdf') ? '.pdf' : '.docx'),
    })),
    validateHealth: (health) => assertWorkflowDocumentHealth(health, input.imageId),
    validateResult: (result) => {
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        result.generated !== true ||
        result.templateApplied !== useTemplate ||
        result.operation !== mode.operation
      )
        throw new WorkflowError('WORKFLOW_DOCUMENT_GENERATION_FAILED');
    },
  });
  return {
    result: {
      operation: mode.operation,
      templateApplied: useTemplate,
      ...(mode.operation === 'word.visual' ? { chartCount: assets.charts.length } : {}),
      ...(typeof markdown === 'string'
        ? { presentationDigest: createHash('sha256').update(markdown).digest('hex') }
        : {}),
      generated: true,
      validated: true,
      stored: true,
      delivered: false,
    },
    artifacts: generated.artifacts,
    files: generated.files,
  };
}
