import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('private MCP creation, usage and diagnostics enforce creator, tenant and network boundaries', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, 'fixtures/mcp-personal.cjs')],
    {
      encoding: 'utf8',
      timeout: 90000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('real HTTP checks; personal ownership');
  expect(output).toContain('all fixture ports released');
}, 95000);
