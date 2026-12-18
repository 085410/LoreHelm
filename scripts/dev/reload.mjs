import { statSync } from 'node:fs';
import path from 'node:path';

export const REQUIRED_RUNTIME_FILES = [
  'packages/data-provider/dist/index.js',
  'packages/data-schemas/dist/index.cjs',
  'packages/data-schemas/dist/admin/capabilities.cjs',
  'packages/api/dist/index.cjs',
  'packages/api/dist/telemetry.cjs',
];

export function createBackendReloader({
  root,
  launch,
  onWaiting = () => {},
  onRestart = () => {},
  onFailure = () => {},
  requiredFiles = REQUIRED_RUNTIME_FILES,
  settleMilliseconds = 1000,
  pollMilliseconds = 100,
  runtimePollMilliseconds = 1000,
}) {
  let child;
  let timer;
  let started = false;
  let closed = false;
  let stopping = false;
  let changedPath;
  let lastChange = Date.now();
  let lastSnapshot;
  let stableSince = lastChange;
  let waitingNotice = false;

  function snapshot() {
    const missing = [];
    const versions = [];
    for (const file of requiredFiles) {
      try {
        const stat = statSync(path.join(root, file));
        if (!stat.isFile() || !stat.size) missing.push(file);
        versions.push([file, stat.size, stat.mtimeMs, stat.ino]);
      } catch {
        missing.push(file);
        versions.push([file]);
      }
    }
    return { missing, versions, version: JSON.stringify(versions) };
  }

  function schedule(milliseconds = pollMilliseconds) {
    if (!started || closed || stopping || timer) return;
    timer = setTimeout(tick, milliseconds);
  }

  function fail(error) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    onFailure(error);
  }

  function tick() {
    timer = undefined;
    if (closed || stopping) return;
    const current = snapshot();
    const now = Date.now();
    if (current.version !== lastSnapshot?.version) {
      if (child && lastSnapshot) {
        const previous = new Map(
          lastSnapshot.versions.map(([file, ...version]) => [file, version]),
        );
        changedPath ??= current.versions.find(
          ([file, ...version]) => JSON.stringify(version) !== JSON.stringify(previous.get(file)),
        )?.[0];
        lastChange = now;
      }
      lastSnapshot = current;
      stableSince = now;
    }
    if (current.missing.length) {
      if (!waitingNotice) onWaiting(current.missing);
      waitingNotice = true;
      schedule();
      return;
    }
    if (now - Math.max(stableSince, lastChange) < settleMilliseconds) {
      schedule();
      return;
    }
    waitingNotice = false;
    if (child) {
      if (!changedPath) {
        schedule(runtimePollMilliseconds);
        return;
      }
      stopping = true;
      const reason = changedPath;
      changedPath = undefined;
      onRestart(reason);
      child.kill('SIGTERM');
      return;
    }
    changedPath = undefined;
    try {
      child = launch();
    } catch (error) {
      fail(error);
      return;
    }
    const launchedChild = child;
    launchedChild.once('error', fail);
    launchedChild.once('exit', (code, signal) => {
      if (closed || child !== launchedChild) return;
      child = undefined;
      const expected = stopping;
      stopping = false;
      const current = snapshot();
      if (
        expected ||
        changedPath ||
        current.missing.length ||
        current.version !== lastSnapshot?.version
      ) {
        schedule();
        return;
      }
      fail(new Error(`Backend exited unexpectedly (${signal ?? `code ${code ?? 1}`}).`));
    });
    schedule(runtimePollMilliseconds);
  }

  return {
    start() {
      started = true;
      schedule();
    },
    change(file) {
      if (closed) return;
      changedPath = file;
      lastChange = Date.now();
      schedule();
    },
    shutdown(signal = 'SIGTERM') {
      closed = true;
      clearTimeout(timer);
      if (child && child.exitCode === null && child.signalCode === null) child.kill(signal);
    },
  };
}
