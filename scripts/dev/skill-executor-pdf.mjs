// Explicit operator check: real gVisor/Poppler, a supplied PDF and clearly named fixtures.
// This does not install/activate a market Skill or invoke a real LLM.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../packages/api/package.json', import.meta.url));
const { SkillExecutorClient } = require('../../packages/api/dist/skillExecutor.cjs');
const source = process.argv[2];
assert(source?.startsWith('/'), 'Supply an absolute, authorized PDF test-file path.');
const client = new SkillExecutorClient();
const health = await client.health();
assert(health?.ready && health.imageId && health.dependencies['lorehelm-pdf-inspection'] === '1');
const pack = (path, bytes) => ({
  path,
  bytes: bytes.toString('base64'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
});
// Valid one-page vector-only PDF fixture: intentionally no text/OCR.
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> /Contents 4 0 R >>',
  '<< /Length 20 >>\nstream\n0 0 30 30 re S\n     \nendstream',
];
let pdf = '%PDF-1.4\n';
const offsets = [0];
for (const [index, body] of objects.entries()) {
  offsets.push(Buffer.byteLength(pdf));
  pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
}
const xref = Buffer.byteLength(pdf);
pdf += 'xref\n0 5\n0000000000 65535 f \n';
for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
pdf += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
const originals = [
  pack('files/original.pdf', await readFile(source)),
  pack('files/no-text.pdf', Buffer.from(pdf)),
  pack('files/broken.pdf', Buffer.from('%PDF-not-readable')),
];
const inputs = [
  ...originals,
  pack(
    'manifest.json',
    Buffer.from(JSON.stringify({ files: originals.map(({ path, sha256 }) => ({ path, sha256 })) })),
  ),
];
const packageFiles = [
  pack(
    'SKILL.md',
    Buffer.from('---\nname: pdf-inspection-fixture\nlicense: MIT\n---\nOperator fixture.'),
  ),
];
const jobId = randomUUID();
const binding = {
  tenantId: 'pdf-inspection-fixture',
  userId: 'pdf-inspection-fixture',
  requestId: randomUUID(),
  conversationId: randomUUID(),
  messageId: randomUUID(),
  installationId: randomUUID(),
  packageId: randomUUID(),
  version: 'fixture-1',
  digest: packageFiles[0].sha256,
  profile: health.profile,
  imageId: health.imageId,
};
try {
  await client.create({ jobId, binding, profile: health.profile, packageFiles, inputs });
  const result = await client.execute(jobId, {
    binding,
    toolCallId: randomUUID(),
    inputs: [],
    outputs: [],
    code: `import json, subprocess
from pathlib import Path
def inspect(path, expected, extra=[]):
    value = subprocess.run(['python', '-I', '/opt/lorehelm/pdf.py', path, *extra], capture_output=True, text=True, timeout=30)
    assert value.returncode == expected, value.stdout + value.stderr
    return json.loads(value.stdout)
original = inspect('/inputs/files/original.pdf', 0, ['--max-pages', '1'])
assert original['quality']['status'] == 'TEXT_EXTRACTED'
assert len(Path(original['textFile']).read_text()) == original['quality']['characters']
assert len(original['preview']) <= 1200
assert original['partial'] == (original['totalPages'] > 1)
empty = inspect('/inputs/files/no-text.pdf', 2)
assert empty['quality']['status'] == 'NO_TEXT' and 'textFile' not in empty
broken = inspect('/inputs/files/broken.pdf', 1)
assert broken['error'] == 'PDF_EXTRACTION_FAILED'
foreign = inspect('/skill/foreign.pdf', 1)
assert foreign['error'] == 'PDF_INPUT_SCOPE_DENIED'
print(json.dumps({'sourceSha256': original['sourceSha256'], 'quality': original['quality'], 'totalPages': original['totalPages'], 'partial': original['partial'], 'noText': empty['quality']['status'], 'broken': broken['error'], 'foreign': foreign['error']}))`,
  });
  assert.equal(result.exitCode, 0, result.stderr + result.stdout);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.sourceSha256, originals[0].sha256);
  console.log(
    JSON.stringify({
      realSandbox: true,
      fixturePackage: true,
      imageId: health.imageId,
      ...receipt,
    }),
  );
} finally {
  await client.cancel(jobId, binding).catch(() => undefined);
}
