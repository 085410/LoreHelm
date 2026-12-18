import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('native configuration persistence and credential ownership use real isolated database methods', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, '../fixtures/native.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    cwd: path.resolve(__dirname, '../../../..'),
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED: native settings persistence');
  expect(output).toContain('native fixture test port released');
}, 65000);
