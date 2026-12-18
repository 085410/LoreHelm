import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('peer administrators share assistant configuration and live updates within their tenant', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/assistants.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
}, 65000);
