import path from 'node:path';
import { execFileSync } from 'node:child_process';
test('actual CJS context upload, private File auth, callback and durable delivery audit', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'wiring.cjs')], {
    encoding: 'utf8',
    timeout: 90000,
    killSignal: 'SIGKILL',
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('PASS actual context upload preserves raw DOCX');
  expect(output).toContain('PASS actual callback + BaseClient + API model wrapper');
  expect(output).toContain('PASS owned fixture directories and ports cleaned');
}, 95000);
