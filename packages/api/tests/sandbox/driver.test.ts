import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { SkillDockerDriver } from '../../src/sandbox/driver';
import type { DockerCommand } from '../../src/sandbox/driver';
import { createSkillExecutorApp } from '../../src/sandbox/server';
import { SkillExecutorClient } from '../../src/sandbox/client';
import { pluginExecutionReadiness } from '../../src/sandbox/readiness';
import { binding, file, health, rootlessDockerInfo } from './fixtures';

let root: string;
let driver: SkillDockerDriver;
let commands: string[][];
let command: jest.MockedFunction<DockerCommand>;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'skill-driver-fixture-'));
  commands = [];
  command = jest.fn(async (args) => {
    commands.push(args);
    if (args[0] === 'info') return JSON.stringify(rootlessDockerInfo);
    if (args[0] === 'image')
      return JSON.stringify({
        Id: health.imageId,
        Config: { Labels: { 'lorehelm.profile': 'python-doc-v1' } },
      });
    if (args[0] === 'run' && args.includes('/opt/lorehelm/probe.py'))
      return JSON.stringify({ ready: true, dependencies: health.dependencies });
    if (args[0] === 'exec')
      return JSON.stringify({
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        exitCode: 0,
        stdout: 'contract fixture only',
        stderr: '',
        truncated: false,
        files: [],
        failures: [],
      });
    return '';
  });
  driver = new SkillDockerDriver(root, health.imageId!, command);
  await driver.probe();
});
afterEach(async () => {
  await driver.close();
  await rm(root, { recursive: true, force: true });
});
const start = () => ({
  jobId: randomUUID(),
  binding,
  profile: 'python-doc-v1' as const,
  packageFiles: [file('SKILL.md', Buffer.from('fixture'))],
  inputs: [file('manifest.json', Buffer.from('{}'))],
});
test('updated controller advertises its protocol and admits declared PPTX without enabling macro formats', async () => {
  const app = createSkillExecutorApp(driver, 'x'.repeat(32));
  const healthResponse = await request(app)
    .get('/v1/health')
    .auth('x'.repeat(32), { type: 'bearer' })
    .expect(200);
  expect(healthResponse.body.dependencies['lorehelm-controller-pptx']).toBe('1');
  expect(healthResponse.body.dependencies['lorehelm-output-formats']).toBeUndefined();
  const job = start();
  await driver.create(job);
  const payload = {
    binding: job.binding,
    toolCallId: 'pptx-protocol-fixture',
    code: 'controlled Docker boundary fixture',
    inputs: [],
    outputs: ['presentation.pptx'],
  };
  await request(app)
    .post(`/v1/jobs/${job.jobId}/execute`)
    .auth('x'.repeat(32), { type: 'bearer' })
    .send(payload)
    .expect(200);
  await request(app)
    .post(`/v1/jobs/${job.jobId}/execute`)
    .auth('x'.repeat(32), { type: 'bearer' })
    .send({ ...payload, toolCallId: 'macro-rejected', outputs: ['presentation.pptm'] })
    .expect(409);
});
test('private staging stays private while mounted files remain readable under a restrictive service umask', async () => {
  const previous = process.umask(0o077);
  try {
    const job = start();
    job.packageFiles.push(file('references/input.txt', Buffer.from('fixture')));
    await driver.create(job);
    const run = commands.find((args) => args.includes('--detach'))!;
    const directory = run
      .find((arg) => arg.includes('target=/skill'))!
      .split('source=')[1]
      .split(',target=')[0];
    expect((await stat(path.dirname(directory))).mode & 0o777).toBe(0o700);
    expect((await stat(directory)).mode & 0o777).toBe(0o755);
    expect((await stat(path.join(directory, 'references'))).mode & 0o777).toBe(0o755);
    expect((await stat(path.join(directory, 'references/input.txt'))).mode & 0o777).toBe(0o444);
  } finally {
    process.umask(previous);
  }
});

test('authenticated refresh of a transient failure shares one full probe with the periodic check', async () => {
  command.mockRejectedValueOnce(new Error('temporary Docker error'));
  const failed = await driver.probe();
  expect(failed.reason).toBe('SANDBOX_UNAVAILABLE');
  const app = createSkillExecutorApp(driver, 'x'.repeat(32));
  const original = command.getMockImplementation()!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  command.mockImplementation(async (args) => {
    if (args[0] === 'info') await gate;
    return original(args);
  });
  command.mockClear();
  const get = (url: string) => request(app).get(url).auth('x'.repeat(32), { type: 'bearer' });
  await request(app).get('/v1/health?refresh=1').expect(401);
  expect((await get('/v1/health')).body).toMatchObject(failed);
  expect(command).not.toHaveBeenCalled();
  try {
    expect((await get('/v1/health?refresh=1')).body).toMatchObject(failed);
    await get('/v1/health?refresh=1').expect(200);
    expect(command.mock.calls.filter(([args]) => args[0] === 'info')).toHaveLength(1);
    const periodic = driver.probe();
    expect(driver.probe()).toBe(periodic);
    release();
    expect((await periodic).ready).toBe(true);
    expect((await get('/v1/health?refresh=1')).body).toMatchObject({
      ready: true,
      imageId: health.imageId,
    });
    expect(commands.filter((args) => args.includes('/opt/lorehelm/probe.py'))).toHaveLength(2);
  } finally {
    release();
  }
});

test('repeated refresh requests during a persistent failure are rate limited', async () => {
  command.mockRejectedValue(new Error('temporary Docker error'));
  await driver.probe();
  command.mockClear();
  expect(driver.health(true).reason).toBe('SANDBOX_UNAVAILABLE');
  await driver.probe();
  expect(driver.health(true).reason).toBe('SANDBOX_UNAVAILABLE');
  await new Promise((resolve) => setImmediate(resolve));
  expect(command).toHaveBeenCalledTimes(1);
});
test('userns mode must be explicitly pinned to the dedicated daemon and never accepts the business daemon', async () => {
  const remapped = {
    ...rootlessDockerInfo,
    SecurityOptions: ['name=userns'],
    DockerRootDir: '/var/lib/other-docker',
    DefaultRuntime: 'runsc',
  };
  const command = async () => JSON.stringify(remapped);
  const defaults = new SkillDockerDriver(root, health.imageId!, command);
  expect((await defaults.probe()).ready).toBe(false);
  const explicit = new SkillDockerDriver(root, health.imageId!, command, {
    mode: 'userns-remap',
    daemonRoot: '/var/lib/lorehelm-skill-docker/231072.231072',
    uidStart: 231072,
    gidStart: 231072,
    cgroupRoot: '/lorehelm.slice/lorehelm-skill.slice',
    runtimePath: '/opt/lorehelm-sandbox/gvisor/runsc',
  });
  expect((await explicit.probe()).reason).toBe('SANDBOX_ISOLATION_NOT_READY');
});
test('driver requires rootless gVisor, pinned profile and real profile probe before create', async () => {
  const absent = new SkillDockerDriver(root, 'latest', command);
  expect((await absent.probe()).reason).toBe('SANDBOX_IMAGE_NOT_PINNED');
  const ordinary = new SkillDockerDriver(root, health.imageId!, async () =>
    JSON.stringify({ Runtimes: { runc: {} }, SecurityOptions: ['seccomp'] }),
  );
  expect((await ordinary.probe()).reason).toBe('SANDBOX_ISOLATION_NOT_READY');
  const refresh = jest.spyOn(ordinary, 'probe');
  expect(ordinary.health(true).reason).toBe('SANDBOX_ISOLATION_NOT_READY');
  expect(refresh).not.toHaveBeenCalled();
  await expect(ordinary.create(start())).rejects.toThrow('SANDBOX_ISOLATION_NOT_READY');
});
test('a supervised timeout destroys the task and rejects subsequent operations', async () => {
  const original = command.getMockImplementation()!;
  command.mockImplementation(async (args) => {
    if (args[0] === 'exec')
      return JSON.stringify({
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        exitCode: 124,
        stdout: '',
        stderr: 'EXECUTION_TIMEOUT',
        truncated: false,
        files: [],
        failures: [],
      });
    return original(args);
  });
  const job = start();
  await driver.create(job);
  const call = {
    binding,
    toolCallId: 'timeout',
    code: 'controlled fixture',
    inputs: [],
    outputs: [],
  };
  expect((await driver.execute(job.jobId, call)).exitCode).toBe(124);
  await expect(driver.execute(job.jobId, { ...call, toolCallId: 'late' })).rejects.toThrow(
    'SANDBOX_JOB_NOT_FOUND',
  );
  expect(
    commands.some((args) => args[0] === 'rm' && args.includes('lorehelm-skill-' + job.jobId)),
  ).toBe(true);
});
test('rootless systemd resource-control failure remains not-ready and refuses tasks', async () => {
  const blocked = new SkillDockerDriver(root, health.imageId!, async (args) => {
    if (args.includes('/opt/lorehelm/probe.py'))
      throw new Error('SANDBOX_RESOURCE_CONTROL_UNAVAILABLE');
    return command(args);
  });
  expect(await blocked.probe()).toMatchObject({
    ready: false,
    reason: 'SANDBOX_RESOURCE_CONTROL_UNAVAILABLE',
  });
  await expect(blocked.create(start())).rejects.toThrow('SANDBOX_RESOURCE_CONTROL_UNAVAILABLE');
  expect(commands.some((args) => args.includes('--ignore-cgroups'))).toBe(false);
});
test('rootless without enforceable resource controllers cannot become ready', async () => {
  const blocked = new SkillDockerDriver(root, health.imageId!, async (args) => {
    if (args[0] === 'info')
      return JSON.stringify({ ...rootlessDockerInfo, CgroupDriver: 'none', MemoryLimit: false });
    return command(args);
  });
  expect(await blocked.probe()).toMatchObject({
    ready: false,
    reason: 'SANDBOX_RESOURCE_CONTROL_UNAVAILABLE',
  });
  await expect(blocked.create(start())).rejects.toThrow('SANDBOX_RESOURCE_CONTROL_UNAVAILABLE');
});
test('only task-scoped readonly mounts, no network, bounded resources and exact actor binding', async () => {
  const job = start();
  await driver.create(job);
  const run = commands.find((a) => a.includes('--detach'))!;
  for (const flag of [
    '--runtime=runsc',
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--pids-limit=64',
    '--memory=1g',
    '--cpus=1',
    '--log-driver=none',
  ])
    expect(run).toContain(flag);
  expect(run.filter((v) => v.startsWith('type=bind'))).toHaveLength(2);
  expect(run.join(' ')).not.toMatch(/docker\.sock|\/uploads|\.env/);
  const mount = run.find((v) => v.includes('target=/skill'))!;
  const directory = mount.split('source=')[1].split(',target=')[0];
  expect(await readFile(path.join(directory, 'SKILL.md'), 'utf8')).toBe('fixture');
  const call = { binding, toolCallId: 'call', code: 'print(1)', inputs: [], outputs: [] };
  for (const field of [
    'tenantId',
    'userId',
    'requestId',
    'conversationId',
    'messageId',
    'installationId',
    'digest',
  ] as const)
    await expect(
      driver.execute(job.jobId, { ...call, binding: { ...binding, [field]: 'foreign' } }),
    ).rejects.toThrow('SANDBOX_JOB_NOT_FOUND');
  await driver.execute(job.jobId, call);
  await driver.execute(job.jobId, call);
  expect(commands.filter((a) => a[0] === 'exec')).toHaveLength(1);
  await expect(driver.execute(job.jobId, { ...call, code: 'different' })).rejects.toThrow(
    'SANDBOX_CALL_ID_REUSED',
  );
});
test('concurrent duplicate creation and unsafe input are rejected without host script execution', async () => {
  const job = start();
  const all = await Promise.allSettled([driver.create(job), driver.create(job)]);
  expect(all.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
  for (const bad of ['../escape', '/etc/passwd', 'a\\b', 'a/../b']) {
    const next = start();
    next.packageFiles = [file(bad, Buffer.from('not executed'))];
    await expect(driver.create(next)).rejects.toThrow();
  }
  const next = start();
  next.inputs[0].sha256 = 'f'.repeat(64);
  await expect(driver.create(next)).rejects.toThrow('SANDBOX_INPUT_INVALID');
  expect(commands.filter((a) => a[0] === 'exec')).toHaveLength(0);
});
test('cancel rejects late result; scopes cannot be reopened or inherit another job', async () => {
  const job = start();
  await driver.create(job);
  let release!: (v: string) => void;
  command.mockImplementationOnce(
    async () =>
      new Promise<string>((r) => {
        release = r;
      }),
  );
  const pending = driver.execute(job.jobId, {
    binding,
    toolCallId: 'late',
    code: 'fixture',
    inputs: [],
    outputs: [],
  });
  while (!release) await new Promise<void>((r) => setImmediate(r));
  await driver.cancel(job.jobId, binding);
  release(
    JSON.stringify({
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      exitCode: 0,
      stdout: 'late',
      stderr: '',
      truncated: false,
      files: [],
      failures: [],
    }),
  );
  await expect(pending).rejects.toThrow('SANDBOX_CANCELLED');
  await expect(
    driver.execute(job.jobId, {
      binding,
      toolCallId: 'later',
      code: 'fixture',
      inputs: [],
      outputs: [],
    }),
  ).rejects.toThrow('SANDBOX_JOB_NOT_FOUND');
});
test('HTTP auth, sanitized errors and fixed protocol; client never falls back to remote', async () => {
  const app = createSkillExecutorApp(driver, 'x'.repeat(32));
  expect((await request(app).get('/v1/health')).status).toBe(401);
  expect(
    (await request(app).get('/v1/health').auth('x'.repeat(32), { type: 'bearer' })).body.ready,
  ).toBe(true);
  const malformed = await request(app)
    .post('/v1/jobs')
    .auth('x'.repeat(32), { type: 'bearer' })
    .set('Content-Type', 'application/json')
    .send('{');
  expect(malformed.body).toEqual({ error: 'SANDBOX_INPUT_INVALID' });
  expect(await new SkillExecutorClient('', 'x'.repeat(32)).health()).toBeUndefined();
  for (const url of [
    'https://api.lorehelm.example.test',
    'http://localhost:8096',
    'http://169.254.169.254',
    'http://127.0.0.1:8096/path',
  ])
    await expect(new SkillExecutorClient(url, 'x'.repeat(32)).health()).rejects.toThrow(
      'SANDBOX_CONFIGURATION_INVALID',
    );
});
test('readiness uses attested versions, license and all imports; no automated dependency install', () => {
  const files = new Map([
    [
      'SKILL.md',
      Buffer.from('---\nname: fixture\ndescription: fixture\nlicense: MIT\n---\nMethod'),
    ],
    ['scripts/run.py', Buffer.from('import os, missing_dependency\nfrom docx import Document')],
  ]);
  const requirements = {
    mode: 'CODE' as const,
    compatible: true,
    license: 'MIT',
    dependencies: [],
    reasons: [],
  };
  expect(pluginExecutionReadiness(files, requirements, health).reasons).toContain(
    'DEPENDENCIES_UNVERIFIED',
  );
  files.set('scripts/run.py', Buffer.from('from docx import Document'));
  expect(pluginExecutionReadiness(files, requirements, health).ready).toBe(true);
  expect(pluginExecutionReadiness(files, requirements).ready).toBe(false);
  files.set('requirements.txt', Buffer.from('python-docx==999.0'));
  expect(pluginExecutionReadiness(files, requirements, health).ready).toBe(false);
});

test('PDF binary declarations require attested capability, never just general backend readiness', () => {
  const files = new Map([
    [
      'SKILL.md',
      Buffer.from(
        '---\nname: pdf-fixture\ndescription: fixture\nlicense: MIT\nmetadata: {requires: {bins: [pdftotext, pdfinfo]}}\n---\nMethod',
      ),
    ],
  ]);
  const requirements = {
    mode: 'EXECUTION' as const,
    compatible: true,
    dependencies: [],
    reasons: [],
  };
  expect(pluginExecutionReadiness(files, requirements, health).ready).toBe(false);
  const verified = {
    ...health,
    dependencies: { ...health.dependencies, pdftotext: 'fixture-22.12', pdfinfo: 'fixture-22.12' },
  };
  expect(pluginExecutionReadiness(files, requirements, verified).ready).toBe(true);
  expect(pluginExecutionReadiness(files, requirements, { ...verified, ready: false }).ready).toBe(
    false,
  );
});

test('cancel during creation removes the eventual container and staging, never leaves a runnable job', async () => {
  const job = start();
  let entered!: () => void;
  let release!: (value: string) => void;
  const gate = new Promise<void>((r) => {
    entered = r;
  });
  command.mockImplementation(async (args) => {
    commands.push(args);
    if (args[0] === 'run' && args.includes('--detach')) {
      entered();
      return new Promise<string>((r) => {
        release = r;
      });
    }
    return '';
  });
  const pending = driver.create(job);
  await gate;
  await driver.cancel(job.jobId, binding);
  release('created-after-cancel');
  await expect(pending).rejects.toThrow('SANDBOX_CANCELLED');
  await expect(
    driver.execute(job.jobId, {
      binding,
      toolCallId: 'blocked',
      code: 'never',
      inputs: [],
      outputs: [],
    }),
  ).rejects.toThrow('SANDBOX_JOB_NOT_FOUND');
  expect(
    commands.filter((a) => a[0] === 'rm' && a.includes('lorehelm-skill-' + job.jobId)).length,
  ).toBeGreaterThanOrEqual(2);
});
test('unsupported declared host/credentials and unknown license never become READY', () => {
  const requirements = {
    mode: 'EXECUTION' as const,
    compatible: true,
    license: 'MIT-0',
    licenseStatus: 'DECLARED' as const,
    dependencies: [],
    reasons: [],
  };
  const files = new Map([
    [
      'SKILL.md',
      Buffer.from(
        '---\nname: fixture\ndescription: fixture\nlicense: MIT-0\nmetadata: {openclaw: {requires: {bins: [python3]}}}\ndependencies: pip install python-docx\n---\nMethod',
      ),
    ],
  ]);
  expect(pluginExecutionReadiness(files, requirements, health).ready).toBe(true);
  files.set(
    'SKILL.md',
    Buffer.from(
      '---\nname: fixture\ndescription: fixture\nlicense: MIT-0\nmetadata: {requires: {env: [API_KEY]}}\n---\nMethod',
    ),
  );
  expect(pluginExecutionReadiness(files, requirements, health).reasons).toContain(
    'EXTERNAL_REQUIREMENTS_UNVERIFIED',
  );
  files.set(
    'SKILL.md',
    Buffer.from(
      '---\nname: fixture\ndescription: fixture\nlicense: proprietary\ncompatibility: DeepSeek Harness\n---\nMethod',
    ),
  );
  expect(pluginExecutionReadiness(files, requirements, health).reasons).toEqual(
    expect.arrayContaining(['LICENSE_UNKNOWN', 'HOST_UNSUPPORTED']),
  );
});

test('partial export keeps the same task available for correction', async () => {
  const job = start();
  await driver.create(job);
  command.mockImplementationOnce(async () =>
    JSON.stringify({
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      exitCode: 0,
      stdout: '',
      stderr: '',
      truncated: false,
      files: [file('report.docx', Buffer.from('contract bytes'))],
      failures: ['report.pdf:OUTPUT_UNAVAILABLE'],
    }),
  );
  const partial = await driver.execute(job.jobId, {
    binding,
    toolCallId: 'partial',
    code: 'fixture',
    inputs: [],
    outputs: ['report.docx', 'report.pdf'],
  });
  expect(partial.failures).toContain('report.pdf:OUTPUT_UNAVAILABLE');
  await expect(
    driver.execute(job.jobId, {
      binding,
      toolCallId: 'repair',
      code: 'repair in same workspace',
      inputs: [],
      outputs: [],
    }),
  ).resolves.toMatchObject({ exitCode: 0 });
});
