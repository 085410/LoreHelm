import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('platform MCP catalog identifiers stay exact, unique and immutable across real authoring paths', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, 'fixtures/mcp-catalogs.cjs')],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED');
  expect(output).toContain('all fixture ports released');
}, 65000);
