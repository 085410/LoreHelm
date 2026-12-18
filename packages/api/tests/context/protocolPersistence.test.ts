import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('real message persistence retains incomplete protocol delivery and zero dispatch facts', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, '../fixtures/protocol.cjs')],
    {
      encoding: 'utf8',
      timeout: 60000,
      cwd: path.resolve(__dirname, '../../../..'),
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED: actual message schema');
  expect(output).toContain('port released');
}, 65000);
