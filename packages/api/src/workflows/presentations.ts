import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { WorkflowObject, WorkflowToolDescriptor } from '@lorehelm/data-provider';
import type { SandboxHealth } from '../sandbox/contract';
import type { WorkflowToolPackageInput } from './toolExecutor';
import { executeWorkflowToolPackage } from './toolExecutor';
import { assertWorkflowPythonHealth } from './python';
import { assertSafeValue, WorkflowError } from './validation';

const text = (length: number) =>
  z
    .string()
    .min(1)
    .max(length)
    .refine((value) => !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value));
export const workflowPresentationInputSchema = z
  .object({
    filename: z
      .string()
      .max(180)
      .regex(/^[^\\/\x00-\x1f]+\.pptx$/i)
      .default('presentation.pptx'),
    title: text(80),
    slides: z
      .array(
        z
          .object({
            title: text(50),
            bullets: z
              .array(
                text(100).refine(
                  (value) =>
                    Array.from(value).reduce(
                      (size, char) => size + (char.codePointAt(0)! > 127 ? 2 : 1),
                      0,
                    ) <= 100,
                ),
              )
              .min(1)
              .max(5),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();

export const WORKFLOW_PRESENTATION_VERSION = '1.0.0';
export const WORKFLOW_PRESENTATION_CODE = `import json, zipfile
from pathlib import Path
from xml.etree import ElementTree as ET
data = json.loads(Path('/inputs/presentation.json').read_text(encoding='utf-8'))
P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
for prefix, namespace in [('p', P), ('a', A), ('r', R)]:
    ET.register_namespace(prefix, namespace)
def node(parent, namespace, tag, **attrs):
    return ET.SubElement(parent, '{' + namespace + '}' + tag, {key: str(value) for key, value in attrs.items()})
def root(namespace, tag, **attrs):
    return ET.Element('{' + namespace + '}' + tag, {key: str(value) for key, value in attrs.items()})
def group(parent):
    tree = node(parent, P, 'spTree')
    props = node(tree, P, 'nvGrpSpPr')
    node(props, P, 'cNvPr', id=1, name='')
    node(props, P, 'cNvGrpSpPr')
    node(props, P, 'nvPr')
    transform = node(node(tree, P, 'grpSpPr'), A, 'xfrm')
    for tag, values in [('off', {'x': 0, 'y': 0}), ('ext', {'cx': 0, 'cy': 0}), ('chOff', {'x': 0, 'y': 0}), ('chExt', {'cx': 0, 'cy': 0})]:
        node(transform, A, tag, **values)
    return tree
def textbox(tree, ident, label, content, x, y, width, height, size, color='18243B', bold=False):
    shape = node(tree, P, 'sp')
    props = node(shape, P, 'nvSpPr')
    node(props, P, 'cNvPr', id=ident, name=label)
    node(props, P, 'cNvSpPr', txBox=1)
    node(props, P, 'nvPr')
    shape_props = node(shape, P, 'spPr')
    transform = node(shape_props, A, 'xfrm')
    node(transform, A, 'off', x=int(x * 914400), y=int(y * 914400))
    node(transform, A, 'ext', cx=int(width * 914400), cy=int(height * 914400))
    node(node(shape_props, A, 'prstGeom', prst='rect'), A, 'avLst')
    node(shape_props, A, 'noFill')
    node(node(shape_props, A, 'ln'), A, 'noFill')
    body = node(shape, P, 'txBody')
    node(body, A, 'bodyPr', wrap='square', lIns=0, tIns=0, rIns=0, bIns=0, anchor='t')
    node(body, A, 'lstStyle')
    paragraph = node(body, A, 'p')
    run = node(paragraph, A, 'r')
    style = node(run, A, 'rPr', lang='zh-CN', sz=size * 100, b=int(bold))
    node(node(style, A, 'solidFill'), A, 'srgbClr', val=color)
    for kind in ['latin', 'ea', 'cs']:
        node(style, A, kind, typeface='Noto Sans CJK JP')
    node(run, A, 't').text = content
    node(paragraph, A, 'endParaRPr', lang='zh-CN', sz=size * 100)
def relations(items):
    value = root(REL, 'Relationships')
    for ident, kind, target in items:
        node(value, REL, 'Relationship', Id=ident, Type=R + '/' + kind, Target=target)
    return value
def colors(parent):
    node(parent, P, 'clrMap', bg1='lt1', tx1='dk1', bg2='lt2', tx2='dk2', accent1='accent1', accent2='accent2', accent3='accent3', accent4='accent4', accent5='accent5', accent6='accent6', hlink='hlink', folHlink='folHlink')
parts = {}
presentation = root(P, 'presentation')
node(node(presentation, P, 'sldMasterIdLst'), P, 'sldMasterId', id=2147483648, **{'{' + R + '}id': 'master'})
slide_list = node(presentation, P, 'sldIdLst')
node(presentation, P, 'sldSz', cx=12192000, cy=6858000, type='screen16x9')
node(presentation, P, 'notesSz', cx=6858000, cy=9144000)
presentation_links = [('master', 'slideMaster', 'slideMasters/slideMaster1.xml'), ('theme', 'theme', 'theme/theme1.xml'), ('properties', 'presProps', 'presProps.xml')]
for index, slide in enumerate(data['slides'], 1):
    node(slide_list, P, 'sldId', id=255 + index, **{'{' + R + '}id': 'slide' + str(index)})
    presentation_links.append(('slide' + str(index), 'slide', 'slides/slide' + str(index) + '.xml'))
    item = root(P, 'sld')
    common = node(item, P, 'cSld', name=slide['title'])
    tree = group(common)
    textbox(tree, 2, 'Slide title', slide['title'], 0.75, 0.48, 11.8, 1.1, 30, bold=True)
    for offset, bullet in enumerate(slide['bullets']):
        textbox(tree, 3 + offset, 'Body ' + str(offset + 1), str(offset + 1) + '. ' + bullet, 0.85, 1.75 + offset * 0.9, 11.4, 0.82, 20)
    textbox(tree, 20, 'Footer', str(index) + ' / ' + str(len(data['slides'])), 11.4, 7.0, 1.1, 0.25, 10, '59677A')
    node(node(item, P, 'clrMapOvr'), A, 'masterClrMapping')
    parts['ppt/slides/slide' + str(index) + '.xml'] = item
    parts['ppt/slides/_rels/slide' + str(index) + '.xml.rels'] = relations([('layout', 'slideLayout', '../slideLayouts/slideLayout1.xml')])
master = root(P, 'sldMaster')
group(node(master, P, 'cSld'))
colors(master)
node(node(master, P, 'sldLayoutIdLst'), P, 'sldLayoutId', id=2147483649, **{'{' + R + '}id': 'layout'})
styles = node(master, P, 'txStyles')
for name in ['titleStyle', 'bodyStyle', 'otherStyle']:
    node(styles, P, name)
parts['ppt/slideMasters/slideMaster1.xml'] = master
parts['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = relations([('layout', 'slideLayout', '../slideLayouts/slideLayout1.xml'), ('theme', 'theme', '../theme/theme1.xml')])
layout = root(P, 'sldLayout', type='blank', preserve=1)
group(node(layout, P, 'cSld', name='Blank'))
node(node(layout, P, 'clrMapOvr'), A, 'masterClrMapping')
parts['ppt/slideLayouts/slideLayout1.xml'] = layout
parts['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = relations([('master', 'slideMaster', '../slideMasters/slideMaster1.xml')])
theme = root(A, 'theme', name='LoreHelm')
elements = node(theme, A, 'themeElements')
scheme = node(elements, A, 'clrScheme', name='LoreHelm')
for name, value in [('dk1', '18243B'), ('lt1', 'FFFFFF'), ('dk2', '59677A'), ('lt2', 'F2F4F7'), ('accent1', '1E5F9C'), ('accent2', '297A6B'), ('accent3', '9A6A22'), ('accent4', '6B5797'), ('accent5', 'A95B5B'), ('accent6', '5F7B8C'), ('hlink', '1E5F9C'), ('folHlink', '6B5797')]:
    node(node(scheme, A, name), A, 'srgbClr', val=value)
fonts = node(elements, A, 'fontScheme', name='Noto')
for name in ['majorFont', 'minorFont']:
    family = node(fonts, A, name)
    for kind in ['latin', 'ea', 'cs']:
        node(family, A, kind, typeface='Noto Sans CJK JP')
formatting = node(elements, A, 'fmtScheme', name='LoreHelm')
fills = node(formatting, A, 'fillStyleLst')
for _ in range(3):
    node(node(fills, A, 'solidFill'), A, 'schemeClr', val='phClr')
lines = node(formatting, A, 'lnStyleLst')
for width in [9525, 25400, 38100]:
    line = node(lines, A, 'ln', w=width)
    node(node(line, A, 'solidFill'), A, 'schemeClr', val='phClr')
    node(line, A, 'prstDash', val='solid')
effects = node(formatting, A, 'effectStyleLst')
for _ in range(3):
    node(node(effects, A, 'effectStyle'), A, 'effectLst')
backgrounds = node(formatting, A, 'bgFillStyleLst')
for _ in range(3):
    node(node(backgrounds, A, 'solidFill'), A, 'schemeClr', val='phClr')
parts['ppt/theme/theme1.xml'] = theme
parts['ppt/presentation.xml'] = presentation
parts['ppt/presProps.xml'] = root(P, 'presentationPr')
parts['ppt/_rels/presentation.xml.rels'] = relations(presentation_links)
parts['_rels/.rels'] = relations([('document', 'officeDocument', 'ppt/presentation.xml')])
core = root('http://schemas.openxmlformats.org/package/2006/metadata/core-properties', 'coreProperties')
node(core, 'http://purl.org/dc/elements/1.1/', 'title').text = data['title']
parts['docProps/core.xml'] = core
node(parts['_rels/.rels'], REL, 'Relationship', Id='core', Type='http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', Target='docProps/core.xml')
types = root(CT, 'Types')
node(types, CT, 'Default', Extension='rels', ContentType='application/vnd.openxmlformats-package.relationships+xml')
node(types, CT, 'Default', Extension='xml', ContentType='application/xml')
for name in parts:
    if name.endswith('.rels'):
        continue
    if name == 'docProps/core.xml':
        node(types, CT, 'Override', PartName='/' + name, ContentType='application/vnd.openxmlformats-package.core-properties+xml')
        continue
    kind = 'presentation.main' if name == 'ppt/presentation.xml' else 'slideMaster' if name.startswith('ppt/slideMasters/') else 'slideLayout' if name.startswith('ppt/slideLayouts/') else 'slide' if name.startswith('ppt/slides/') else 'theme' if name.startswith('ppt/theme/') else 'presProps'
    mime = 'application/vnd.openxmlformats-officedocument.' + ('theme+xml' if kind == 'theme' else 'presentationml.' + kind + '+xml')
    node(types, CT, 'Override', PartName='/' + name, ContentType=mime)
parts['[Content_Types].xml'] = types
target = Path('/workspace/output/presentation.pptx')
target.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as archive:
    for name, value in parts.items():
        archive.writestr(name, ET.tostring(value, encoding='utf-8', xml_declaration=True))
with zipfile.ZipFile(target) as archive:
    assert archive.testzip() is None
    assert all(ET.fromstring(archive.read(name)) is not None for name in archive.namelist())
print(json.dumps({'generated': True, 'slides': len(data['slides']), 'format': 'pptx', 'preview': 'text-only'}))`;
export const WORKFLOW_PRESENTATION_DIGEST = createHash('sha256')
  .update(WORKFLOW_PRESENTATION_CODE)
  .digest('hex');

export function assertWorkflowPresentationHealth(
  health: SandboxHealth | undefined,
  imageId?: string,
): asserts health is SandboxHealth & { imageId: string } {
  assertWorkflowPythonHealth(health, imageId);
  if (
    health.dependencies['lorehelm-controller-pptx'] !== '1' ||
    !health.dependencies['lorehelm-output-formats']?.split(',').includes('pptx')
  )
    throw new WorkflowError('WORKFLOW_PRESENTATION_EXPORT_UNAVAILABLE', 503);
}

export function createBuiltinPresentationTool(options: {
  canExecute: boolean;
  health?: SandboxHealth;
}): WorkflowToolDescriptor {
  let reason: string | undefined;
  try {
    if (!options.canExecute) throw new WorkflowError('WORKFLOW_CODE_FORBIDDEN', 403);
    assertWorkflowPresentationHealth(options.health);
  } catch (error) {
    reason =
      error instanceof WorkflowError ? error.code : 'WORKFLOW_PRESENTATION_EXPORT_UNAVAILABLE';
  }
  return {
    ref: {
      source: 'builtin',
      resourceId: 'presentations',
      operation: 'pptx.generate',
      version: WORKFLOW_PRESENTATION_VERSION,
      digest: WORKFLOW_PRESENTATION_DIGEST,
      ...(options.health?.imageId ? { imageId: options.health.imageId } : {}),
    },
    resourceName: '演示文稿',
    name: '创建 PowerPoint',
    description:
      '将明确的标题和条目生成可编辑的结构化 PPTX，提供逐页文本预览。仅固定文本版式，不含图表、动画、模板编辑或版式预览；当前执行服务须明确支持 PPTX 导出。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'slides'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 80 },
        filename: { type: 'string', default: 'presentation.pptx', pattern: '^[^/\\\\]+\\.pptx$' },
        slides: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'bullets'],
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 50 },
              bullets: {
                type: 'array',
                minItems: 1,
                maxItems: 5,
                items: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 100,
                  description: '最多100个英文宽度字符，中文字符按2计。',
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
              slides: { type: 'integer' },
              preview: { type: 'string' },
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
    adapter: 'builtin.presentations',
    dependency: reason ? { status: 'UNAVAILABLE', reason } : { status: 'READY' },
    network: 'local',
    effect: 'artifact',
  };
}

export async function executeBuiltinPresentation(
  input: Omit<WorkflowToolPackageInput, 'package' | 'outputs' | 'inputs'> & {
    inputs: WorkflowObject;
  },
) {
  assertSafeValue(input.inputs, 256000);
  const parsed = workflowPresentationInputSchema.safeParse(input.inputs);
  if (!parsed.success) throw new WorkflowError('WORKFLOW_PRESENTATION_INPUT_INVALID');
  const packet = (path: string, bytes: Buffer) => ({
    path,
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  return executeWorkflowToolPackage({
    ...input,
    inputs: [packet('presentation.json', Buffer.from(JSON.stringify(parsed.data)))],
    outputs: [{ path: 'presentation.pptx', filename: parsed.data.filename }],
    package: {
      id: 'builtin-presentations',
      version: WORKFLOW_PRESENTATION_VERSION,
      digest: WORKFLOW_PRESENTATION_DIGEST,
      files: [packet('presentation.py', Buffer.from(WORKFLOW_PRESENTATION_CODE))],
      code: "exec(compile(open('/skill/presentation.py', encoding='utf-8').read(), '/skill/presentation.py', 'exec'))",
    },
    validateHealth: (health) => assertWorkflowPresentationHealth(health, input.imageId),
    validateResult: (result) => {
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        result.generated !== true ||
        result.slides !== parsed.data.slides.length ||
        result.format !== 'pptx' ||
        result.preview !== 'text-only'
      )
        throw new WorkflowError('WORKFLOW_PRESENTATION_GENERATION_FAILED');
    },
  });
}
