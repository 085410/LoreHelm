import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import type { SandboxBinding, SandboxFile, SandboxHealth } from '../../src/sandbox/contract';
export const file = (path: string, bytes: Buffer): SandboxFile => ({
  path,
  bytes: bytes.toString('base64'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
});
export const binding: SandboxBinding = {
  tenantId: 'fixture-tenant',
  userId: 'fixture-user',
  requestId: 'fixture-request',
  conversationId: 'fixture-chat',
  messageId: 'fixture-message',
  installationId: 'a'.repeat(24),
  packageId: 'b'.repeat(24),
  digest: 'c'.repeat(64),
  version: '1.0.0',
  profile: 'python-doc-v1',
  imageId: 'sha256:' + 'a'.repeat(64),
};
// This manifest is a contract fixture, never evidence of an installed/healthy backend.
export const rootlessDockerInfo = {
  Runtimes: { runsc: {} },
  SecurityOptions: ['name=rootless'],
  CgroupVersion: '2',
  CgroupDriver: 'systemd',
  MemoryLimit: true,
  CpuCfsQuota: true,
  PidsLimit: true,
};
export const health: SandboxHealth = {
  protocol: 'lorehelm-skill-executor/v1',
  ready: true,
  reason: 'SANDBOX_READY',
  profile: 'python-doc-v1',
  isolation: 'gvisor',
  imageId: 'sha256:' + 'a'.repeat(64),
  dependencies: { 'python-docx': '1.2.0', matplotlib: '3.10.7', libreoffice: 'fixture' },
  checkedAt: new Date().toISOString(),
};
export async function docxFixture() {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/document.xml',
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Fixture 中文报告</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr/></w:body></w:document>',
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

export async function xlsxFixture() {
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
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData/></worksheet>');
  return zip.generateAsync({ type: 'nodebuffer' });
}
