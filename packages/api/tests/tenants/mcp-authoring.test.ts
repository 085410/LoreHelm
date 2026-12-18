import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('MCP capability authoring shares validated catalog tools with all tenant administrators', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, 'fixtures/mcp-authoring.cjs')],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED');
}, 65000);
