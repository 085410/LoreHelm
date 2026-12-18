import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('personal MCP directory reuses real ACL, preferences and workflow dispatch boundaries', () => {
  const output = execFileSync(
    process.execPath,
    [path.resolve(__dirname, '../../../../scripts/mcp/directory.mjs')],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('DIRECTORY_VERIFIED');
  expect(output).toContain('DIRECTORY_FIXTURE_PORT_RELEASED');
}, 65000);
