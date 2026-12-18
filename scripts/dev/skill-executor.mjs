import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const { SkillDockerDriver, createSkillExecutorApp } = require(
  process.env.SKILL_EXECUTOR_BUNDLE || path.join(root, 'packages/api/dist/skillExecutor.cjs'),
);
const mode = process.env.SKILL_EXECUTOR_BOUNDARY || 'rootless';
if (!['rootless', 'userns-remap'].includes(mode)) throw new Error('SANDBOX_CONFIGURATION_INVALID');
const boundary =
  mode === 'rootless'
    ? { mode }
    : {
        mode,
        daemonRoot: process.env.SKILL_EXECUTOR_DAEMON_ROOT || '',
        runtimePath: process.env.SKILL_EXECUTOR_RUNTIME_PATH || '',
        cgroupRoot: process.env.SKILL_EXECUTOR_CGROUP_ROOT || '',
        uidStart: Number(process.env.SKILL_EXECUTOR_UID_START),
        gidStart: Number(process.env.SKILL_EXECUTOR_GID_START),
      };
const driver = new SkillDockerDriver(
  process.env.SKILL_EXECUTOR_WORKDIR ||
    path.join(
      process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'),
      'lorehelm-skill/tasks',
    ),
  process.env.SKILL_EXECUTOR_IMAGE || '',
  undefined,
  boundary,
);
const health = await driver.probe();
if (process.argv.includes('--check')) {
  process.stdout.write(JSON.stringify(health) + '\n');
  process.exitCode = health.ready ? 0 : 1;
} else {
  const app = createSkillExecutorApp(driver, process.env.SKILL_EXECUTOR_TOKEN || '');
  const server = app.listen(8096, '127.0.0.1', () =>
    process.stdout.write(JSON.stringify(health) + '\n'),
  );
  server.maxConnections = 24;
  const refresh = setInterval(() => {
    void driver.probe();
  }, 120000);
  const stop = async () => {
    clearInterval(refresh);
    const closed = new Promise((resolve) => server.close(resolve));
    await driver.close();
    server.closeAllConnections();
    await closed;
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}
