import { watch } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackendReloader } from './reload.mjs';
import {
  checkDevelopmentInfrastructure,
  createBackendEnvironment,
  formatTopology,
} from './backend-config.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const backendEnvironment = createBackendEnvironment();

const runtimeFilePattern = /\.(?:[cm]?js|json)$/;
const watchTargets = [
  {
    directory: 'api',
    accepts: (relativePath) => runtimeFilePattern.test(relativePath),
  },
  ...['packages/data-provider', 'packages/data-schemas', 'packages/api'].map((directory) => ({
    directory,
    accepts: (relativePath) =>
      relativePath === 'dist' ||
      (relativePath.startsWith('dist/') && runtimeFilePattern.test(relativePath)),
  })),
];

let shuttingDown = false;
const fileWatchers = [];

function closeFileWatchers() {
  for (const fileWatcher of fileWatchers) {
    fileWatcher.close();
  }
}

const reloader = createBackendReloader({
  root: projectRoot,
  launch: () =>
    spawn(process.execPath, ['api/server/index.js'], {
      cwd: projectRoot,
      env: backendEnvironment,
      stdio: 'inherit',
    }),
  onWaiting: (missing) => {
    console.log('[lorehelm:backend] Waiting for workspace runtime files:');
    for (const file of missing) console.log(`  - ${file}`);
    console.log(
      '[lorehelm:backend] Keep `npm run packages:dev:lorehelm` running; startup resumes when files are stable.',
    );
  },
  onRestart: (changedPath) => {
    console.log(
      `[lorehelm:backend] Change detected in ${changedPath}; restarting after build output settled...`,
    );
  },
  onFailure: (error) => {
    console.error('[lorehelm:backend]', error.message);
    closeFileWatchers();
    process.exitCode = 1;
  },
});

for (const target of watchTargets) {
  const absoluteDirectory = path.join(projectRoot, target.directory);
  const fileWatcher = watch(absoluteDirectory, { recursive: true }, (_eventType, filename) => {
    const relativePath = filename ? String(filename).replaceAll('\\', '/') : '';
    if (!relativePath || target.accepts(relativePath)) {
      reloader.change(path.posix.join(target.directory, relativePath));
    }
  });
  fileWatcher.on('error', (error) => {
    console.error(`[lorehelm:backend] Watcher failed for ${target.directory}:`, error);
  });
  fileWatchers.push(fileWatcher);
}

function shutdown(signal) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  reloader.shutdown(signal);
  closeFileWatchers();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

for (const line of formatTopology(backendEnvironment)) {
  console.log(line);
}
const infrastructure = await checkDevelopmentInfrastructure(backendEnvironment);
const unavailable = infrastructure.filter((target) => !target.available);
if (unavailable.length > 0) {
  console.error('[lorehelm:backend] LoreHelm dev infrastructure unavailable:');
  for (const target of unavailable) {
    console.error(`  - ${target.name} (${target.host}:${target.port})`);
  }
  console.error('[lorehelm:backend] Run `npm run infra:dev:lorehelm`, then retry.');
  closeFileWatchers();
  process.exitCode = 1;
} else {
  reloader.start();
}
