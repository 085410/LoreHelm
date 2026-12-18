import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('upstream-only statistics, raw details and audit persist consistently through the real message schema', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, '../fixtures/diurnal.cjs')], {
    cwd: path.resolve(__dirname, '../../../..'),
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      MONGOMS_RUNTIME_DOWNLOAD: 'false',
      LOREHELM_REQUIRE_UPSTREAM_STATISTICS: 'true',
    },
  });
  expect(output).toContain('VERIFIED: upstream statistics guard retains 744 source rows');
  expect(output).toContain('port released');
}, 65000);
