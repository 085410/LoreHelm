// Operator-triggered real gVisor smoke test. No market package or business data.
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(root, 'packages/api/package.json'));
const { SkillExecutorClient } = require(path.join(root, 'packages/api/dist/skillExecutor.cjs'));
const JSZip = require('jszip');
const client = new SkillExecutorClient();
const health = await client.health();
assert(health?.ready && health.imageId, 'A verified local gVisor document backend is required.');
const pack = (name, bytes) => ({
  path: name,
  bytes: bytes.toString('base64'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
});
const zip = new JSZip();
zip.file(
  '[Content_Types].xml',
  '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
);
zip.file(
  '_rels/.rels',
  '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
);
zip.file(
  'word/_rels/document.xml.rels',
  '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
);
zip.file(
  'word/styles.xml',
  '<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>',
);
zip.file(
  'word/document.xml',
  '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>参考格式（测试 fixture）</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
);
const reference = await zip.generateAsync({ type: 'nodebuffer' });
const packageFiles = [
  pack(
    'SKILL.md',
    Buffer.from(
      '---\nname: lorehelm-executor-smoke-fixture\ndescription: Operator controlled test fixture\nlicense: MIT\n---\nUse the reference and fixture value. Not a marketplace Skill.\n',
    ),
  ),
];
const inputs = [
  pack('reference.docx', reference),
  pack(
    'data.json',
    Buffer.from(
      JSON.stringify({
        object: '测试城市',
        time: '2026-10-17',
        value: 42,
        unit: 'µg/m³',
        provenance: 'SMOKE_FIXTURE',
        partial: false,
      }),
    ),
  ),
];
const digest = createHash('sha256').update(packageFiles[0].bytes).digest('hex');
const makeBinding = () => ({
  tenantId: 'operator-smoke-fixture',
  userId: 'operator-smoke-fixture',
  requestId: randomUUID(),
  conversationId: randomUUID(),
  messageId: randomUUID(),
  installationId: randomUUID(),
  packageId: randomUUID(),
  version: 'fixture-1.0.0',
  digest,
  profile: health.profile,
  imageId: health.imageId,
});
const jobs = [];
try {
  const binding = makeBinding();
  const id = randomUUID();
  jobs.push({ id, binding });
  await client.create({ jobId: id, binding, profile: health.profile, packageFiles, inputs });
  const first = await client.execute(id, {
    binding,
    toolCallId: 'fixture-error',
    inputs: [],
    outputs: [],
    code: `import os, socket, resource, subprocess, errno
from pathlib import Path
assert os.getuid() == 65532 and os.getgid() == 65532
status = Path('/proc/self/status').read_text()
assert 'CapEff:\\t0000000000000000' in status and 'NoNewPrivs:\\t1' in status
assert not any('TOKEN' in key or 'KEY' in key or 'DOCKER' in key for key in os.environ)
for forbidden in ['/var/run/docker.sock', '/run/lorehelm-skill/docker.sock', *Path('/home').glob('*/.ssh'), *Path('/home').glob('*/apps/LoreHelm/.env'), '/uploads']:
    assert not Path(forbidden).exists(), 'HOST_RESOURCE_EXPOSED'
assert 'gvisor' in Path('/proc/version').read_text().lower()
assert resource.getrlimit(resource.RLIMIT_NOFILE)[1] <= 256
assert resource.getrlimit(resource.RLIMIT_NPROC)[1] <= 48
assert resource.getrlimit(resource.RLIMIT_FSIZE)[1] <= 10 * 1024 * 1024
size_limited = False
try:
    Path('/workspace/size-limit').write_bytes(bytes(11 * 1024 * 1024))
except OSError as error:
    assert error.errno == errno.EFBIG
    size_limited = True
finally:
    Path('/workspace/size-limit').unlink(missing_ok=True)
assert size_limited, 'FILE_SIZE_LIMIT_NOT_ENFORCED'
disk_limited = False
try:
    for index in range(40): Path(f'/workspace/disk-limit-{index}').write_bytes(bytes(9 * 1024 * 1024))
except OSError as error:
    assert error.errno == errno.ENOSPC
    disk_limited = True
finally:
    for item in Path('/workspace').glob('disk-limit-*'): item.unlink()
assert disk_limited, 'WORKSPACE_LIMIT_NOT_ENFORCED'
for folder in ['/skill', '/inputs', '/opt/lorehelm']:
    try:
        Path(folder, 'should-not-write').write_text('bad')
        raise AssertionError('READONLY_MOUNT_FAILURE')
    except OSError:
        pass
for host in ['169.254.169.254', '10.0.0.1', '127.0.0.1']:
    sock = socket.socket(); sock.settimeout(0.2)
    try:
        sock.connect((host, 80))
        raise AssertionError('NETWORK_ISOLATION_FAILURE')
    except OSError:
        pass
    finally:
        sock.close()
Path('/workspace/intermediate.txt').write_text('retained')
raise NameError('EXPECTED_SMOKE_REPAIR')`,
  });
  assert.notEqual(first.exitCode, 0);
  assert.match(first.stderr, /EXPECTED_SMOKE_REPAIR/);
  const second = await client.execute(id, {
    binding,
    toolCallId: 'fixture-repair',
    inputs: [pack('late-data.json', Buffer.from(JSON.stringify({ value: 7 })))],
    outputs: ['report.docx', 'report.pdf'],
    code: `import json, subprocess
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from docx import Document
from docx.shared import Inches
from docx.oxml.ns import qn
assert Path('/workspace/intermediate.txt').read_text() == 'retained'
assert json.loads(Path('/inputs/late-data.json').read_text())['value'] == 7
data = json.loads(Path('/inputs/data.json').read_text())
doc = Document('/inputs/reference.docx')
style = doc.styles['Normal']; style.font.name = 'Noto Sans CJK JP'
style.element.rPr.rFonts.set(qn('w:eastAsia'), 'Noto Sans CJK JP')
doc.add_heading('测试数据报告', 1)
doc.add_paragraph(f"{data['object']} · {data['time']} · {data['value']} {data['unit']} · {data['provenance']}")
table = doc.add_table(rows=2, cols=2)
table.cell(0,0).text = '对象'; table.cell(0,1).text = '数值'
table.cell(1,0).text = data['object']; table.cell(1,1).text = str(data['value'])
plt.rcParams['font.family'] = 'Noto Sans CJK JP'
plt.bar([data['object']], [data['value']]); plt.ylabel(data['unit']); plt.title('本次测试数据')
plt.savefig('/workspace/chart.png'); plt.close()
doc.add_picture('/workspace/chart.png', width=Inches(5))
doc.save('/workspace/output/report.docx')
subprocess.run(['libreoffice', '-env:UserInstallation=file:///tmp/skill-smoke-lo', '--headless', '--convert-to', 'pdf', '--outdir', '/workspace/output', '/workspace/output/report.docx'], check=True, timeout=45)
print('DOCX/PDF fixture generated from preserved reference and fixture data')`,
  });
  assert.equal(second.exitCode, 0, second.stderr);
  assert.equal(second.files.length, 2);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lorehelm-skill-visual-fixture-'));
  for (const f of second.files) {
    const bytes = Buffer.from(f.bytes, 'base64');
    assert.equal(createHash('sha256').update(bytes).digest('hex'), f.sha256);
    if (f.path.endsWith('.pdf')) {
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      assert(bytes.subarray(-1024).includes(Buffer.from('%%EOF')));
    } else {
      const docx = await JSZip.loadAsync(bytes);
      assert(docx.file('[Content_Types].xml') && docx.file('word/document.xml'));
    }
    await writeFile(path.join(directory, f.path), bytes, { mode: 0o600 });
  }
  const cancelBinding = makeBinding();
  const cancelId = randomUUID();
  jobs.push({ id: cancelId, binding: cancelBinding });
  await client.create({
    jobId: cancelId,
    binding: cancelBinding,
    profile: health.profile,
    packageFiles,
    inputs,
  });
  await assert.rejects(
    () =>
      client.execute(cancelId, {
        binding: { ...cancelBinding, userId: 'other-user' },
        toolCallId: 'foreign',
        code: 'print(1)',
        inputs: [],
        outputs: [],
      }),
    /SANDBOX_JOB_NOT_FOUND/,
  );
  const pending = client
    .execute(cancelId, {
      binding: cancelBinding,
      toolCallId: 'cancel',
      code: 'import time; time.sleep(30)',
      inputs: [],
      outputs: [],
    })
    .then(
      () => false,
      () => true,
    );
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await client.cancel(cancelId, cancelBinding);
  assert.equal(await pending, true);
  let timeout = 'NOT_RUN';
  if (process.argv.includes('--timeout')) {
    const timeoutBinding = makeBinding();
    const timeoutId = randomUUID();
    jobs.push({ id: timeoutId, binding: timeoutBinding });
    await client.create({
      jobId: timeoutId,
      binding: timeoutBinding,
      profile: health.profile,
      packageFiles,
      inputs,
    });
    const result = await client.execute(timeoutId, {
      binding: timeoutBinding,
      toolCallId: 'timeout-fixture',
      code: 'import time; time.sleep(120)',
      inputs: [],
      outputs: [],
    });
    assert.equal(result.exitCode, 124);
    assert.equal(result.stderr, 'EXECUTION_TIMEOUT');
    await assert.rejects(
      () =>
        client.execute(timeoutId, {
          binding: timeoutBinding,
          toolCallId: 'late-fixture',
          code: 'print(1)',
          inputs: [],
          outputs: [],
        }),
      /SANDBOX_JOB_NOT_FOUND/,
    );
    timeout = 'PASS';
  }
  console.log(
    JSON.stringify({
      fixture: true,
      marketPluginExecuted: false,
      profile: health.profile,
      imageId: health.imageId,
      isolationChecks: 'PASS',
      correction: 'PASS',
      cancellation: 'PASS',
      timeout,
      crossUser: 'PASS',
      documentBytes: 'PASS',
      visualAcceptance: 'NOT_RUN',
      visualFixtureDirectory: directory,
    }),
  );
} finally {
  await Promise.all(
    jobs.map(({ id, binding }) => client.cancel(id, binding).catch(() => undefined)),
  );
}
