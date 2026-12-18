import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('tenant account and role endpoints protect platform administrators with real JWT and MongoDB', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/protection.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
}, 65000);
