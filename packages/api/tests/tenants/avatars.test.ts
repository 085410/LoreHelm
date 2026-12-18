import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('avatar HTTP authorization preserves tenant and platform boundaries with real MongoDB', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/avatars.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
}, 65000);
