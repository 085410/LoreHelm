import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('platform knowledge sync acceptance, health and permissions use real MongoDB and HTTP routes', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/sync.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
}, 65000);
