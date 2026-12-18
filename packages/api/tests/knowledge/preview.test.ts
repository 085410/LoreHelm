import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('PDF preview enforces knowledge base management and tenant boundaries through real HTTP and MongoDB', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/preview.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
}, 65000);
