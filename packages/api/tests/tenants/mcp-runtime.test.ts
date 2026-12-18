import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('MCP runtime uses each execution account ACL and preference with creator ownership and no platform bypass', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, 'fixtures/mcp-runtime.cjs')],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED');
}, 65000);
