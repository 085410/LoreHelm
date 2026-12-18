import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createBackendReloader, REQUIRED_RUNTIME_FILES } from './reload.mjs';

async function until(condition) {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'fixture condition timed out');
    await delay(10);
  }
}

function fixture(t, { shutdownDelay = 0, beforeLaunch = () => {} } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'lorehelm-reload-'));
  const children = [];
  const failures = [];
  const waiting = [];
  const restarted = [];
  const outputs = [];
  const errors = [];
  const write = (file, text = 'module.exports = true;') => {
    const destination = path.join(root, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, text);
  };
  const index = 'packages/api/dist/index.cjs';
  const chunk = 'packages/api/dist/chunk.cjs';
  const writeIndex = () => write(index, 'module.exports = require("./chunk.cjs");');
  const complete = () => {
    REQUIRED_RUNTIME_FILES.forEach((file) => write(file));
    write(chunk);
    writeIndex();
  };
  write(
    'runner.cjs',
    `${REQUIRED_RUNTIME_FILES.map((file) => `require('./${file}');`).join('\n')}
     console.log('READY');
     process.on('SIGTERM', () => {
       console.log('STOPPING');
       setTimeout(() => process.exit(0), ${shutdownDelay});
     });
     setInterval(() => {}, 100);`,
  );
  const reloader = createBackendReloader({
    root,
    settleMilliseconds: 40,
    pollMilliseconds: 10,
    runtimePollMilliseconds: 30,
    launch: () => {
      beforeLaunch({ count: children.length, root });
      const child = spawn(process.execPath, [path.join(root, 'runner.cjs')], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const position = children.length;
      outputs[position] = '';
      errors[position] = '';
      child.stdout.on('data', (data) => {
        outputs[position] += data;
      });
      child.stderr.on('data', (data) => {
        errors[position] += data;
      });
      children.push(child);
      return child;
    },
    onFailure: (error) => failures.push(error),
    onWaiting: (missing) => waiting.push(missing),
    onRestart: (file) => restarted.push(file),
  });
  const watcher = watch(root, { recursive: true }, (_event, filename) => {
    const file = String(filename ?? '').replaceAll('\\', '/');
    if (file.startsWith('packages/')) reloader.change(file);
  });
  t.after(async () => {
    watcher.close();
    reloader.shutdown();
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    write,
    writeIndex,
    complete,
    reloader,
    children,
    failures,
    waiting,
    restarted,
    outputs,
    errors,
    index,
    chunk,
    closeWatcher: () => watcher.close(),
    ready: (position) => outputs[position]?.includes('READY'),
  };
}

test('first launch waits for actual entries, not existing dist directories', async (t) => {
  const f = fixture(t);
  REQUIRED_RUNTIME_FILES.forEach((file) =>
    mkdirSync(path.dirname(path.join(f.root, file)), { recursive: true }),
  );
  f.write('packages/api/dist/telemetry.cjs');
  f.reloader.start();
  await delay(120);
  assert.equal(f.children.length, 0);
  assert.ok(f.waiting.some((missing) => missing.includes(f.index)));
  f.complete();
  await until(() => f.ready(0));
  assert.equal(f.children.length, 1);
  assert.deepEqual(f.failures, []);
  assert.deepEqual(f.errors, ['']);
});

test('telemetry event during clean does not restart into a missing index', async (t) => {
  const f = fixture(t);
  f.complete();
  f.reloader.start();
  await until(() => f.ready(0));
  rmSync(path.join(f.root, f.index));
  rmSync(path.join(f.root, f.chunk));
  f.write('packages/api/dist/telemetry.cjs', 'module.exports = 2;');
  await delay(650);
  assert.equal(f.children.length, 1);
  assert.equal(f.children[0].exitCode, null);
  f.write(f.chunk);
  f.writeIndex();
  await until(() => f.ready(1));
  assert.equal(f.children.length, 2);
  assert.equal(f.restarted.length, 1);
  assert.deepEqual(f.errors, ['', '']);
  assert.deepEqual(f.failures, []);
});

test('runtime snapshots restart changed output when filesystem events are missed', async (t) => {
  const f = fixture(t);
  f.closeWatcher();
  f.complete();
  f.reloader.start();
  await until(() => f.ready(0));
  f.write('packages/api/dist/telemetry.next', 'module.exports = "new output";');
  renameSync(
    path.join(f.root, 'packages/api/dist/telemetry.next'),
    path.join(f.root, 'packages/api/dist/telemetry.cjs'),
  );
  await until(() => f.ready(1));
  assert.deepEqual(f.restarted, ['packages/api/dist/telemetry.cjs']);
  await delay(200);
  assert.equal(f.children.length, 2);
  assert.deepEqual(f.errors, ['', '']);
  assert.deepEqual(f.failures, []);
});

test('runtime snapshots wait for cleaned entries to return without filesystem events', async (t) => {
  const f = fixture(t);
  f.closeWatcher();
  f.complete();
  f.reloader.start();
  await until(() => f.ready(0));
  rmSync(path.join(f.root, f.index));
  rmSync(path.join(f.root, f.chunk));
  f.write('packages/api/dist/telemetry.cjs', 'module.exports = "rebuilding";');
  await until(() => f.waiting.some((missing) => missing.includes(f.index)));
  await delay(120);
  assert.equal(f.children.length, 1);
  assert.equal(f.children[0].exitCode, null);
  f.write(f.chunk);
  f.writeIndex();
  await until(() => f.ready(1));
  assert.equal(f.restarted.length, 1);
  assert.deepEqual(f.errors, ['', '']);
  assert.deepEqual(f.failures, []);
});

test('another clean during graceful shutdown is checked before respawn', async (t) => {
  const f = fixture(t, { shutdownDelay: 170 });
  f.complete();
  f.reloader.start();
  await until(() => f.ready(0));
  f.write('packages/api/dist/telemetry.cjs', 'module.exports = 3;');
  await until(() => f.outputs[0].includes('STOPPING'));
  rmSync(path.join(f.root, f.index));
  await until(() => f.children[0].exitCode !== null);
  await delay(100);
  assert.equal(f.children.length, 1);
  f.writeIndex();
  await until(() => f.ready(1));
  assert.equal(f.children.length, 2);
  assert.deepEqual(f.failures, []);
});

test('preflight changes cannot launch a backend before start is authorized', async (t) => {
  const f = fixture(t);
  f.complete();
  f.reloader.change('packages/api/dist/index.cjs');
  await delay(100);
  assert.equal(f.children.length, 0);
  f.reloader.start();
  await until(() => f.ready(0));
});

test('a genuine backend failure is reported without an infinite restart loop', async (t) => {
  const f = fixture(t);
  f.complete();
  f.reloader.start();
  await until(() => f.ready(0));
  f.children[0].kill('SIGKILL');
  await until(() => f.failures.length === 1);
  await delay(100);
  assert.match(f.failures[0].message, /Backend exited unexpectedly/);
  assert.equal(f.children.length, 1);
});

test('shutdown cancels a pending launch even when output arrives later', async (t) => {
  const f = fixture(t);
  f.reloader.start();
  await until(() => f.waiting.length > 0);
  f.reloader.shutdown();
  f.complete();
  await delay(120);
  assert.equal(f.children.length, 0);
});

test('a clean between readiness and child import recovers when entries return', async (t) => {
  const f = fixture(t, {
    beforeLaunch: ({ count, root }) => {
      if (count === 0) rmSync(path.join(root, 'packages/api/dist/index.cjs'));
    },
  });
  f.complete();
  f.reloader.start();
  await until(() => f.children[0]?.exitCode === 1);
  assert.match(f.errors[0], /MODULE_NOT_FOUND/);
  f.writeIndex();
  await until(() => f.ready(1));
  assert.equal(f.children.length, 2);
  assert.deepEqual(f.failures, []);
});
