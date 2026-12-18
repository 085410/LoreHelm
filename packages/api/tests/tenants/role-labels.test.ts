import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('tenant role labels isolate grants and update inherited access on membership changes', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, 'fixtures/role-labels.cjs')],
    {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED');
}, 65_000);
