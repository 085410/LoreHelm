import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('daily MCP inspection, manual tenant checks and skill review use complete catalogs with tenant isolation', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/inspection.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
}, 65000);
