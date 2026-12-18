import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('password login enforces single-use CAPTCHA and preserves tenant-scoped cooldowns', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/login.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
  expect(output).toContain('temporary ports released');
}, 65000);
