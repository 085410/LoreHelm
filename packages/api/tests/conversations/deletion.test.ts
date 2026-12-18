import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('deletion releases a slot before Meili responds and resumes persisted cleanup after process restart', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/deletion.cjs')], {
    encoding: 'utf8',
    timeout: 45_000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('DELETE_LATENCY_MS');
  expect(output).toContain('RESTART_CLEANUP_VERIFIED');
  console.log(output.trim());
}, 50_000);
