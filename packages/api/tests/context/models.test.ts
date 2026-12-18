import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('shared custom models use bound credentials behind real tenant and assistant access checks', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, '../fixtures/models.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    cwd: path.resolve(__dirname, '../../../..'),
    killSignal: 'SIGKILL',
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED: real primary initialization');
  expect(output).toContain('test port released');
}, 65000);
