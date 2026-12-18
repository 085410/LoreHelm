import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const developmentEnvironment = { ...process.env, NODE_ENV: 'development' };

if (!existsSync(path.join(projectRoot, 'node_modules'))) {
  console.error('[lorehelm:packages] node_modules is missing. Run `npm ci` first.');
  process.exit(1);
}

function runOnce(label, args) {
  console.log(`[lorehelm:packages] ${label}`);
  return new Promise((resolve, reject) => {
    const child = spawn(npmCommand, args, {
      cwd: projectRoot,
      env: developmentEnvironment,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${label} failed (${signal ?? `code ${code ?? 1}`})`));
    });
  });
}

try {
  await runOnce('Building workspace dist files...', ['run', 'build:packages']);
  if (!existsSync(path.join(projectRoot, 'client/dist/index.html'))) {
    await runOnce('Building the one-time backend HTML bootstrap...', ['run', 'build:client']);
  }
} catch (error) {
  console.error('[lorehelm:packages]', error.message);
  process.exit(1);
}

const watcherDefinitions = [
  ['data-provider', 'packages/data-provider'],
  ['data-provider-types', 'packages/data-provider', 'build:watch:types'],
  ['data-schemas', 'packages/data-schemas'],
  ['api', 'packages/api'],
  ['client', 'packages/client'],
];
const watcherProcesses = [];
let shuttingDown = false;

function shutdown(signal = 'SIGTERM', exitCode = 0) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  process.exitCode = exitCode;
  for (const child of watcherProcesses) {
    if (child.exitCode === null) {
      child.kill(signal);
    }
  }
}

for (const [name, directory, script = 'build:watch'] of watcherDefinitions) {
  console.log(`[lorehelm:packages] Watching ${directory}`);
  const child = spawn(npmCommand, ['run', script], {
    cwd: path.join(projectRoot, directory),
    env: developmentEnvironment,
    stdio: 'inherit',
  });
  child.once('error', (error) => {
    console.error(`[lorehelm:packages] Failed to start ${name} watcher:`, error);
    shutdown('SIGTERM', 1);
  });
  child.once('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(
        `[lorehelm:packages] ${name} watcher exited (${signal ?? `code ${code ?? 1}`}).`,
      );
      shutdown('SIGTERM', code || 1);
    }
  });
  watcherProcesses.push(child);
}

process.once('SIGINT', () => shutdown('SIGINT', 130));
process.once('SIGTERM', () => shutdown('SIGTERM', 143));
