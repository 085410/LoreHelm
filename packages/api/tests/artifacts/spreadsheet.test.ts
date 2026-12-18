import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { ARTIFACT_MIMES, persistPrivateArtifact, validateArtifactBytes } from '../../src/artifacts';
import { loadSkillInputFiles } from '../../src/sandbox/inputs';
import { sandboxCall } from '../../src/sandbox/contract';
import { pluginExecutionReadiness } from '../../src/sandbox/readiness';
import { binding, health } from '../sandbox/fixtures';
import {
  inferMimeType,
  isDirectTextAttachment,
  XLSX_MIME_TYPE,
  WPS_XLSX_MIME_TYPE,
} from '@lorehelm/data-provider';

async function fixture(change?: (zip: JSZip) => void) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
  );
  zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="中文数据"/></sheets></workbook>');
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<Relationships><Relationship Target="worksheets/sheet1.xml"/></Relationships>',
  );
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><sheetData><row><c r="A1"><f>SUM(B1:C1)</f><v>7</v></c></row></sheetData></worksheet>',
  );
  change?.(zip);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
}
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const validate = (bytes: Buffer) =>
  validateArtifactBytes(bytes, {
    mimeType: ARTIFACT_MIMES.xlsx,
    size: bytes.length,
    sha256: digest(bytes),
  });

test('browser and server agree on XLSX context routing without admitting macros or spoofed MIME', () => {
  expect(isDirectTextAttachment('中文.xlsx', XLSX_MIME_TYPE)).toBe(true);
  expect(isDirectTextAttachment('中文.XLSX', '')).toBe(true);
  expect(isDirectTextAttachment('中文.XLSX', 'APPLICATION/WPS-OFFICE.XLSX')).toBe(true);
  expect(inferMimeType('中文.xlsx', WPS_XLSX_MIME_TYPE)).toBe(XLSX_MIME_TYPE);
  expect(inferMimeType('macro.xlsm', WPS_XLSX_MIME_TYPE)).toBe(WPS_XLSX_MIME_TYPE);
  expect(isDirectTextAttachment('macro.xlsm', WPS_XLSX_MIME_TYPE)).toBe(false);
  expect(isDirectTextAttachment('spoof.docx', WPS_XLSX_MIME_TYPE)).toBe(false);
  expect(isDirectTextAttachment('macro.xlsm', XLSX_MIME_TYPE)).toBe(false);
  expect(isDirectTextAttachment('spoof.xlsx', 'application/pdf')).toBe(false);
});

test.each([
  ['<c r="A1"><f>SUM(B1:C1)</f></c>', 'XLSX_FORMULA_RESULTS_MISSING'],
  ['<c r="A1"><f>SUM(B1:C1)</f><v/></c>', 'XLSX_FORMULA_RESULTS_MISSING'],
  ['<c r="A1" t="e"><f>1/0</f><v>#DIV/0!</v></c>', 'XLSX_FORMULA_ERROR'],
])(
  'generated formula result gate rejects %s without rejecting the same uploaded original',
  async (cell, reason) => {
    const bytes = await fixture((zip) =>
      zip.file(
        'xl/worksheets/sheet1.xml',
        '<worksheet><sheetData><row>' + cell + '</row></sheetData></worksheet>',
      ),
    );
    await expect(validate(bytes)).resolves.toBeUndefined();
    await expect(
      validateArtifactBytes(
        bytes,
        { mimeType: ARTIFACT_MIMES.xlsx, size: bytes.length, sha256: digest(bytes) },
        { requireFormulaResults: true },
      ),
    ).rejects.toThrow(reason);
  },
);

test.each([
  '<c r="A1"><f>SUM(B1:C1)</f><v>0</v></c>',
  '<c r="A1" t="str"><f>IF(B1=0,&quot;&quot;,B1)</f><v/></c>',
  '<c r="A1" t="inlineStr"><is><t>没有公式</t></is></c>',
])('formula result gate accepts valid zero, empty text, or plain data: %s', async (cell) => {
  const bytes = await fixture((zip) =>
    zip.file(
      'xl/worksheets/sheet1.xml',
      '<worksheet><sheetData><row>' + cell + '</row></sheetData></worksheet>',
    ),
  );
  await expect(
    validateArtifactBytes(
      bytes,
      { mimeType: ARTIFACT_MIMES.xlsx, size: bytes.length, sha256: digest(bytes) },
      { requireFormulaResults: true },
    ),
  ).resolves.toBeUndefined();
});

test('Sandbox import refuses a workbook saved after recalculation before saving a private File', async () => {
  const bytes = await fixture((zip) =>
    zip.file(
      'xl/worksheets/sheet1.xml',
      '<worksheet><sheetData><row><c r="A1"><f>SUM(B1:C1)</f><v/></c></row></sheetData></worksheet>',
    ),
  );
  const save = jest.fn();
  const create = jest.fn();
  await expect(
    persistPrivateArtifact({
      identity: binding,
      key: 'missing-cache-fixture',
      filename: '计算.xlsx',
      bytes,
      authorize: async () => {},
      metadata: {
        sandbox: {
          jobId: 'fixture',
          installationId: 'fixture',
          packageId: 'fixture',
          version: '1.0.0',
          digest: digest(bytes),
          profile: 'python-doc-v1',
          sourceToolCallId: 'fixture',
          sha256: digest(bytes),
          importedAt: new Date().toISOString(),
        },
      },
      storage: {
        find: async () => undefined,
        save,
        create,
        removeStored: async () => {},
        removeRecord: async () => {},
      },
    }),
  ).rejects.toThrow('XLSX_FORMULA_RESULTS_MISSING');
  expect(save).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

test('XLSX is a private artifact and an exact-byte, owned follow-up input, not extracted text', async () => {
  const bytes = await fixture();
  const identity = {
    tenantId: binding.tenantId,
    userId: binding.userId,
    conversationId: 'chat',
    messageId: 'msg',
  };
  const saved = await persistPrivateArtifact({
    identity,
    key: 'xlsx-fixture',
    filename: '中文报表.xlsx',
    bytes,
    metadata: {},
    authorize: async () => {},
    storage: {
      find: async () => undefined,
      save: async () => 'private.xlsx',
      create: async (file) => file,
      removeStored: async () => {},
      removeRecord: async () => {},
    },
  });
  expect(saved.type).toBe(ARTIFACT_MIMES.xlsx);
  const input = { ...saved, user: binding.userId };
  const args = {
    owner: identity,
    fileIds: [saved.file_id],
    find: async () => [input],
    read: async () => Readable.from(bytes),
  };
  const files = await loadSkillInputFiles(args);
  expect(Buffer.from(files[0].bytes, 'base64')).toEqual(bytes);
  expect(files[0].path.endsWith('.xlsx')).toBe(true);
  await expect(
    loadSkillInputFiles({ ...args, owner: { ...identity, userId: 'peer' } }),
  ).rejects.toThrow('SKILL_FILE_SCOPE_DENIED');
  await expect(
    loadSkillInputFiles({ ...args, owner: { ...identity, tenantId: 'foreign' } }),
  ).rejects.toThrow('SKILL_FILE_SCOPE_DENIED');
  await expect(
    loadSkillInputFiles({ ...args, find: async () => [{ ...input, source: 'text' }] }),
  ).rejects.toThrow('SKILL_ORIGINAL_MISSING');
});

test.each([
  ['macro', (z: JSZip) => z.file('xl/vbaProject.bin', 'code')],
  ['embedded', (z: JSZip) => z.file('xl/embeddings/object.bin', 'payload')],
  [
    'external relationship',
    (z: JSZip) =>
      z.file(
        'xl/_rels/workbook.xml.rels',
        '<Relationships><Relationship TargetMode="External" Target="file:///private"/></Relationships>',
      ),
  ],
  [
    'DTD',
    (z: JSZip) => z.file('xl/workbook.xml', '<!DOCTYPE w [<!ENTITY x "secret">]><workbook/>'),
  ],
] as const)('rejects %s before a workbook reaches execution or delivery', async (_name, change) => {
  await expect(validate(await fixture(change))).rejects.toThrow('XLSX_ACTIVE_CONTENT_REJECTED');
});
test.each([
  'WEBSERVICE("https://example.com")',
  "cmd|'/C calc'!A1",
  "'[private.xlsx]Sheet1'!A1",
  'HYPERLINK("file:///private")',
])('rejects active/external formula %s', async (formula) => {
  await expect(
    validate(
      await fixture((z) =>
        z.file('xl/worksheets/sheet1.xml', '<worksheet><f>' + formula + '</f></worksheet>'),
      ),
    ),
  ).rejects.toThrow('XLSX_EXTERNAL_FORMULA_REJECTED');
});
test('normal cross-sheet formulas and structured references remain valid', async () => {
  await validate(
    await fixture((z) =>
      z.file(
        'xl/worksheets/sheet1.xml',
        '<worksheet><f>SUM(明细!A1:A5)+SUM(Table1[数值])</f></worksheet>',
      ),
    ),
  );
});
test('OOXML Default content type is accepted when workbook has no explicit Override', async () => {
  await validate(
    await fixture((z) =>
      z.file(
        '[Content_Types].xml',
        '<Types><Default Extension="xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
      ),
    ),
  );
});
test('rejects case-conflicting paths, symlinks, disguised DOCX and missing worksheet', async () => {
  await expect(
    validate(await fixture((z) => z.file('XL/workbook.xml', 'collision'))),
  ).rejects.toThrow('XLSX_ENTRY_UNSAFE');
  await expect(
    validate(await fixture((z) => z.file('link', '/etc/passwd', { unixPermissions: 0o120777 }))),
  ).rejects.toThrow('XLSX_ENTRY_UNSAFE');
  await expect(
    validate(await fixture((z) => z.remove('xl/worksheets/sheet1.xml'))),
  ).rejects.toThrow('INVALID_XLSX');
  await expect(
    validate(await fixture((z) => z.file('[Content_Types].xml', '<Types/>'))),
  ).rejects.toThrow('INVALID_XLSX');
});
test('XLSX contract uses the existing execution and dependency boundary', () => {
  expect(
    sandboxCall.safeParse({
      binding,
      toolCallId: 'c',
      code: 'print(1)',
      inputs: [],
      outputs: ['中文.xlsx'],
    }).success,
  ).toBe(true);
  expect(
    sandboxCall.safeParse({
      binding,
      toolCallId: 'c',
      code: 'print(1)',
      inputs: [],
      outputs: ['macro.xlsm'],
    }).success,
  ).toBe(false);
  const files = new Map([
    [
      'SKILL.md',
      Buffer.from(
        '---\nname: fixture\nlicense: MIT-0\ndependencies: "pip install openpyxl xlwt"\n---\nFixture only',
      ),
    ],
  ]);
  const requirements = {
    mode: 'CODE' as const,
    compatible: true,
    dependencies: [],
    reasons: [],
    license: 'MIT-0',
  };
  expect(pluginExecutionReadiness(files, requirements, health).ready).toBe(false);
  expect(
    pluginExecutionReadiness(files, requirements, {
      ...health,
      dependencies: { ...health.dependencies, openpyxl: '3.1.5', xlwt: '1.3.0' },
    }).ready,
  ).toBe(true);
});
