import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('account creation, validity, deletion, isolation and rollback use real registration and MongoDB', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/accounts.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
}, 65000);
