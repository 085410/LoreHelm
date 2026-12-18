import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('assistant fallback uses published capability members and rechecks real tenant ACL before loading', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, '../fixtures/fallback.cjs')],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED: assistant fallback real resolver and Mongo ACL');
  expect(output).toContain('temporary Mongo stopped and port released');
}, 65000);
