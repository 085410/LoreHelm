import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.error || result.status !== 0) process.exit(result.status || 1);
}

if (!process.argv.includes('--prepared')) run(npm, ['run', 'build:packages']);

for (const workspace of [
  'packages/data-provider',
  'packages/data-schemas',
  'packages/api',
  'packages/client',
  'client',
]) {
  console.log(`[lorehelm:typecheck] ${workspace}`);
  run(process.execPath, [
    'node_modules/typescript/bin/tsc',
    '--noEmit',
    '-p',
    `${workspace}/tsconfig.json`,
    '--pretty',
    'false',
  ]);
}
