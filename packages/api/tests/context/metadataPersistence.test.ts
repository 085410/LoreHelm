import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('model discovery metadata respects real persistence, credentials and tenant ownership', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, '../fixtures/metadata.cjs')],
    {
      encoding: 'utf8',
      timeout: 60000,
      cwd: path.resolve(__dirname, '../../../..'),
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED: real catalog fetch');
  expect(output).toContain('test port released');
}, 65000);
