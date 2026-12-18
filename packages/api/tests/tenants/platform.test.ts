import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('platform bootstrap, singleton grants, login and registration use real MongoDB and HTTP', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, 'fixtures/platform.cjs')], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
  });
  expect(output).toContain('VERIFIED');
  expect(output).toContain('LorePier provisioning recovery');
  expect(output).toContain('temporary ports released');
}, 65000);

test('tenant admin quota is atomic across role assignment routes and excludes the platform admin', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, 'fixtures/platform.cjs'), '--tenant-admin-limit'],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('Tenant admin limit verified');
  expect(output).toContain('temporary ports released');
}, 65000);
