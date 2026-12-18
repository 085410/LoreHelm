import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, rm, readdir, lstat, readFile, chmod } from 'node:fs/promises';
import {
  isTransientSandboxHealth,
  sandboxResult,
  SANDBOX_PROFILE,
  SANDBOX_PROTOCOL,
} from './contract';
import type {
  SandboxCall,
  SandboxFile,
  SandboxHealth,
  SandboxResult,
  SandboxStart,
} from './contract';
import { pluginPath } from '~/plugins/archive';

export type DockerCommand = (
  args: string[],
  stdin?: string,
  signal?: AbortSignal,
) => Promise<string>;
export type SandboxBoundary =
  | { mode: 'rootless' }
  | {
      mode: 'userns-remap';
      daemonRoot: string;
      runtimePath: string;
      uidStart: number;
      gidStart: number;
      cgroupRoot: string;
    };
export const dockerCommand: DockerCommand = (args, stdin, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/docker', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: process.env.HOME,
        DOCKER_HOST: process.env.SKILL_DOCKER_HOST,
        DOCKER_CONFIG: process.env.SKILL_DOCKER_CONFIG,
      },
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let diagnostic = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), 115000);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) {
        child.kill('SIGKILL');
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (diagnostic.length < 4096)
        diagnostic += chunk.toString('utf8').slice(0, 4096 - diagnostic.length);
    });
    child.on('error', () => {
      clearTimeout(timeout);
      reject(new Error('SANDBOX_DOCKER_UNAVAILABLE'));
    });
    child.on('close', (code) => {
      clearTimeout(timeout);
      if (code !== 0 || size > 32 * 1024 * 1024)
        reject(
          new Error(
            diagnostic.includes('systemd error: Interactive authentication required')
              ? 'SANDBOX_RESOURCE_CONTROL_UNAVAILABLE'
              : 'SANDBOX_DOCKER_OPERATION_FAILED',
          ),
        );
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(stdin);
  });
type Job = {
  start: SandboxStart;
  root: string;
  name: string;
  busy: boolean;
  steps: number;
  timer: ReturnType<typeof setTimeout>;
  inputs: Map<string, { digest: string; size: number }>;
  results: Map<string, { hash: string; result: SandboxResult }>;
};
const restrictions = [
  '--runtime=runsc',
  '--network=none',
  '--read-only',
  '--user=65532:65532',
  '--cap-drop=ALL',
  '--cap-add=KILL',
  '--cap-add=SETUID',
  '--cap-add=SETGID',
  '--security-opt=no-new-privileges:true',
  '--pids-limit=64',
  '--memory=1g',
  '--memory-swap=1g',
  '--cpus=1',
  '--ipc=private',
  '--cgroupns=private',
  '--ulimit=nofile=256:256',
  '--ulimit=nproc=48:48',
  '--ulimit=fsize=10485760:10485760',
  '--tmpfs=/tmp:rw,nosuid,nodev,size=67108864,mode=1777',
  '--tmpfs=/workspace:rw,nosuid,nodev,size=268435456,mode=1777',
  '--log-driver=none',
];
export class SkillDockerDriver {
  private readonly jobs = new Map<string, Job>();
  private checked?: SandboxHealth;
  private probing?: Promise<SandboxHealth>;
  private lastRequestedProbe = 0;
  constructor(
    private readonly root: string,
    private readonly image: string,
    private readonly command: DockerCommand = dockerCommand,
    private readonly boundary: SandboxBoundary = { mode: 'rootless' },
  ) {}

  probe(): Promise<SandboxHealth> {
    this.probing ??= this.runProbe().finally(() => {
      this.probing = undefined;
    });
    return this.probing;
  }

  private async runProbe(): Promise<SandboxHealth> {
    const failed = (reason: string): SandboxHealth => ({
      protocol: SANDBOX_PROTOCOL,
      ready: false,
      reason,
      profile: SANDBOX_PROFILE,
      isolation: 'gvisor',
      boundary: this.boundary.mode,
      dependencies: {},
      checkedAt: new Date().toISOString(),
    });
    try {
      await this.sweepExpiredStaging();
      if (!/^sha256:[a-f0-9]{64}$/.test(this.image))
        return (this.checked = failed('SANDBOX_IMAGE_NOT_PINNED'));
      const info = JSON.parse(await this.command(['info', '--format', '{{json .}}'])) as {
        Runtimes?: { runsc?: { path?: string } };
        SecurityOptions?: string[];
        DockerRootDir?: string;
        DefaultRuntime?: string;
        CgroupVersion?: string;
        CgroupDriver?: string;
        MemoryLimit?: boolean;
        CpuCfsQuota?: boolean;
        PidsLimit?: boolean;
      };
      const rootless = info.SecurityOptions?.includes('name=rootless');
      const userns =
        this.boundary.mode === 'userns-remap' &&
        info.SecurityOptions?.includes('name=userns') &&
        !rootless &&
        info.DockerRootDir === this.boundary.daemonRoot &&
        info.DefaultRuntime === 'runsc' &&
        info.Runtimes?.runsc?.path === this.boundary.runtimePath &&
        [this.boundary.uidStart, this.boundary.gidStart].every(
          (id) => Number.isSafeInteger(id) && id >= 65536,
        ) &&
        path.isAbsolute(this.boundary.cgroupRoot) &&
        this.boundary.cgroupRoot !== '/';
      if (!info.Runtimes?.runsc || !(this.boundary.mode === 'rootless' ? rootless : userns))
        return (this.checked = failed('SANDBOX_ISOLATION_NOT_READY'));
      if (
        info.CgroupVersion !== '2' ||
        info.CgroupDriver !== 'systemd' ||
        !info.MemoryLimit ||
        !info.CpuCfsQuota ||
        !info.PidsLimit
      )
        return (this.checked = failed('SANDBOX_RESOURCE_CONTROL_UNAVAILABLE'));
      const image = JSON.parse(
        await this.command(['image', 'inspect', this.image, '--format', '{{json .}}']),
      ) as { Id?: string; Config?: { Labels?: { 'lorehelm.profile'?: string } } };
      if (image.Id !== this.image || image.Config?.Labels?.['lorehelm.profile'] !== SANDBOX_PROFILE)
        return (this.checked = failed('SANDBOX_PROFILE_MISMATCH'));
      const probeName = 'lorehelm-skill-probe-' + randomUUID();
      let probe: { ready?: boolean; dependencies?: { [name: string]: string } };
      try {
        if (this.boundary.mode === 'userns-remap') {
          await this.command([
            'run',
            '--detach',
            '--pull=never',
            '--name',
            probeName,
            ...restrictions,
            this.image,
            '/usr/bin/sleep',
            '120',
          ]);
          await this.attest(probeName);
        }
        probe = JSON.parse(
          await this.command(
            this.boundary.mode === 'userns-remap'
              ? ['exec', '--user=65532:65532', probeName, 'python', '-I', '/opt/lorehelm/probe.py']
              : [
                  'run',
                  '--rm',
                  '--pull=never',
                  '--name',
                  probeName,
                  ...restrictions,
                  this.image,
                  'python',
                  '-I',
                  '/opt/lorehelm/probe.py',
                ],
          ),
        );
        if (this.boundary.mode === 'userns-remap') {
          const supervised = JSON.parse(
            await this.command(
              [
                'exec',
                '--interactive',
                '--user=0:0',
                probeName,
                'python',
                '-I',
                '/opt/lorehelm/runner.py',
              ],
              JSON.stringify({
                code: "import os\nfrom pathlib import Path\nassert os.getuid() == 65532 and os.getgid() == 65532\nassert 'CapEff:\\t0000000000000000' in Path('/proc/self/status').read_text()\nPath('/workspace/output/probe.txt').write_text('supervised profile probe')",
                outputs: [],
              }),
            ),
          ) as { exitCode?: number };
          if (supervised.exitCode !== 0) throw new Error('SANDBOX_PROFILE_PROBE_FAILED');
        }
      } finally {
        await this.command(['rm', '--force', probeName]).catch(() => undefined);
      }
      if (
        probe.ready !== true ||
        !probe.dependencies?.['python-docx'] ||
        !probe.dependencies?.libreoffice
      )
        return (this.checked = failed('SANDBOX_PROFILE_PROBE_FAILED'));
      return (this.checked = {
        ...failed('SANDBOX_READY'),
        ready: true,
        imageId: this.image,
        dependencies: probe.dependencies,
      });
    } catch (error) {
      return (this.checked = failed(
        error instanceof Error &&
          [
            'SANDBOX_RESOURCE_CONTROL_UNAVAILABLE',
            'SANDBOX_PROFILE_PROBE_FAILED',
            'SANDBOX_ISOLATION_NOT_READY',
          ].includes(error.message)
          ? error.message
          : 'SANDBOX_UNAVAILABLE',
      ));
    }
  }

  private async sweepExpiredStaging(): Promise<void> {
    if (!path.isAbsolute(this.root) || /[,\r\n]/.test(this.root))
      throw new Error('SANDBOX_CONFIGURATION_INVALID');
    const active = new Set([...this.jobs.values()].map((job) => job.root));
    const entries = await readdir(this.root, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      },
    );
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^task-[A-Za-z0-9]+$/.test(entry.name)) continue;
      const target = path.join(this.root, entry.name);
      if (active.has(target)) continue;
      const info = await lstat(target);
      if (info.uid === process.getuid?.() && Date.now() - info.mtimeMs > 960000)
        await rm(target, { recursive: true, force: true });
    }
  }

  health(refresh = false): SandboxHealth {
    let health = this.checked;
    if (!health || Date.now() - Date.parse(health.checkedAt) > 300000)
      health = {
        protocol: SANDBOX_PROTOCOL,
        ready: false,
        reason: 'SANDBOX_HEALTH_EXPIRED',
        profile: SANDBOX_PROFILE,
        isolation: 'gvisor',
        boundary: this.boundary.mode,
        dependencies: {},
        checkedAt: health?.checkedAt ?? new Date().toISOString(),
      };
    if (
      refresh &&
      !health.ready &&
      isTransientSandboxHealth(health.reason) &&
      Date.now() - this.lastRequestedProbe >= 30000
    ) {
      this.lastRequestedProbe = Date.now();
      void this.probe();
    }
    return health;
  }

  private async attest(name: string): Promise<void> {
    if (this.boundary.mode !== 'userns-remap') return;
    const container = JSON.parse(
      await this.command(['inspect', '--format', '{{json .}}', name]),
    ) as {
      State?: { Pid?: number; Running?: boolean };
      Config?: { User?: string };
      HostConfig?: {
        Runtime?: string;
        UsernsMode?: string;
        Privileged?: boolean;
        NetworkMode?: string;
        ReadonlyRootfs?: boolean;
        Memory?: number;
        NanoCpus?: number;
        PidsLimit?: number;
      };
    };
    const pid = container.State?.Pid;
    const config = container.HostConfig;
    if (
      !Number.isSafeInteger(pid) ||
      !pid ||
      pid <= 1 ||
      !container.State?.Running ||
      container.Config?.User !== '65532:65532' ||
      config?.Runtime !== 'runsc' ||
      config.UsernsMode ||
      config.Privileged ||
      config.NetworkMode !== 'none' ||
      !config.ReadonlyRootfs ||
      config.Memory !== 1073741824 ||
      config.NanoCpus !== 1000000000 ||
      config.PidsLimit !== 64
    )
      throw new Error('SANDBOX_ISOLATION_NOT_READY');
    const [uid, gid, group] = await Promise.all([
      readFile(`/proc/${pid}/uid_map`, 'utf8'),
      readFile(`/proc/${pid}/gid_map`, 'utf8'),
      readFile(`/proc/${pid}/cgroup`, 'utf8'),
    ]);
    if (
      uid.trim().split(/\s+/).join(' ') !== `0 ${this.boundary.uidStart} 65536` ||
      gid.trim().split(/\s+/).join(' ') !== `0 ${this.boundary.gidStart} 65536`
    )
      throw new Error('SANDBOX_ISOLATION_NOT_READY');
    const cgroup = /^0::(\/[^\n]+)\n?$/.exec(group)?.[1];
    if (!cgroup || cgroup.includes('..') || !cgroup.startsWith(this.boundary.cgroupRoot + '/'))
      throw new Error('SANDBOX_RESOURCE_CONTROL_UNAVAILABLE');
    const values = await Promise.all(
      ['memory.max', 'memory.swap.max', 'cpu.max', 'pids.max'].map((file) =>
        readFile(path.join('/sys/fs/cgroup', cgroup, file), 'utf8'),
      ),
    );
    if (values.map((v) => v.trim()).join('|') !== '1073741824|0|100000 100000|64')
      throw new Error('SANDBOX_RESOURCE_CONTROL_UNAVAILABLE');
  }

  private job(id: string, binding: SandboxCall['binding']): Job {
    const job = this.jobs.get(id);
    if (!job || JSON.stringify(job.start.binding) !== JSON.stringify(binding))
      throw new Error('SANDBOX_JOB_NOT_FOUND');
    return job;
  }

  private async put(
    root: string,
    files: SandboxFile[],
    pinned: Map<string, { digest: string; size: number }>,
  ): Promise<void> {
    await chmod(root, 0o755);
    let size = [...pinned.values()].reduce((sum, item) => sum + item.size, 0);
    for (const file of files) {
      pluginPath(file.path);
      const bytes = Buffer.from(file.bytes, 'base64');
      const existing = pinned.get(file.path);
      if (!existing) size += bytes.length;
      if (
        bytes.toString('base64') !== file.bytes ||
        size > 50 * 1024 * 1024 ||
        createHash('sha256').update(bytes).digest('hex') !== file.sha256
      )
        throw new Error('SANDBOX_INPUT_INVALID');
      if (existing && existing.digest !== file.sha256) throw new Error('SANDBOX_INPUT_CHANGED');
      if (existing) continue;
      const target = path.join(root, file.path);
      let directory = root;
      for (const part of file.path.split('/').slice(0, -1)) {
        directory = path.join(directory, part);
        await mkdir(directory, { recursive: true, mode: 0o755 });
        await chmod(directory, 0o755);
      }
      await writeFile(target, bytes, { flag: 'wx', mode: 0o444 });
      await chmod(target, 0o444);
      pinned.set(file.path, { digest: file.sha256, size: bytes.length });
    }
  }

  async create(start: SandboxStart): Promise<void> {
    if (!this.health().ready) throw new Error(this.health().reason);
    if (start.binding.imageId !== this.image || start.binding.profile !== SANDBOX_PROFILE)
      throw new Error('SANDBOX_PROFILE_MISMATCH');
    if (this.jobs.has(start.jobId) || this.jobs.size >= 4) throw new Error('SANDBOX_BUSY');
    if (!path.isAbsolute(this.root) || /[,\r\n]/.test(this.root))
      throw new Error('SANDBOX_CONFIGURATION_INVALID');
    const name = 'lorehelm-skill-' + start.jobId;
    const inputs = new Map<string, { digest: string; size: number }>();
    const timer = setTimeout(() => {
      void this.cancel(start.jobId, start.binding);
    }, 900000);
    timer.unref();
    const job: Job = {
      start,
      root: '',
      name,
      inputs,
      timer,
      steps: 0,
      busy: false,
      results: new Map(),
    };
    this.jobs.set(start.jobId, job);
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const root = await mkdtemp(path.join(this.root, 'task-'));
      job.root = root;
      if (this.jobs.get(start.jobId) !== job) throw new Error('SANDBOX_CANCELLED');
      await mkdir(path.join(root, 'skill'), { mode: 0o755 });
      await mkdir(path.join(root, 'inputs'), { mode: 0o755 });
      await mkdir(path.join(root, 'inputs', 'data'), { mode: 0o755 });
      await this.put(path.join(root, 'skill'), start.packageFiles, new Map());
      await this.put(path.join(root, 'inputs'), start.inputs, inputs);
      if (this.jobs.get(start.jobId) !== job) throw new Error('SANDBOX_CANCELLED');
      await this.command([
        'run',
        '--detach',
        '--rm',
        '--pull=never',
        '--name',
        name,
        '--label=lorehelm.skill-task=true',
        ...restrictions,
        '--mount',
        `type=bind,source=${path.join(root, 'skill')},target=/skill,readonly`,
        '--mount',
        `type=bind,source=${path.join(root, 'inputs')},target=/inputs,readonly`,
        this.image,
        '/usr/bin/sleep',
        '900',
      ]);
      await this.attest(name);
      if (this.jobs.get(start.jobId) !== job) throw new Error('SANDBOX_CANCELLED');
    } catch (error) {
      await this.cancel(start.jobId, start.binding);
      await this.command(['rm', '--force', name]).catch(() => undefined);
      if (job.root) await rm(job.root, { recursive: true, force: true });
      throw error;
    }
  }

  async execute(id: string, call: SandboxCall, signal?: AbortSignal): Promise<SandboxResult> {
    const job = this.job(id, call.binding);
    const hash = createHash('sha256').update(JSON.stringify(call)).digest('hex');
    const prior = job.results.get(call.toolCallId);
    if (prior) {
      if (prior.hash !== hash) throw new Error('SANDBOX_CALL_ID_REUSED');
      return prior.result;
    }
    if (job.busy || ++job.steps > 6) throw new Error('SANDBOX_JOB_LIMIT');
    job.busy = true;
    try {
      signal?.throwIfAborted();
      for (const output of call.outputs) pluginPath(output);
      await this.put(path.join(job.root, 'inputs'), call.inputs, job.inputs);
      const raw = await this.command(
        [
          'exec',
          '--interactive',
          '--user=0:0',
          job.name,
          'python',
          '-I',
          '/opt/lorehelm/runner.py',
        ],
        JSON.stringify({ code: call.code, outputs: call.outputs }),
        signal,
      );
      signal?.throwIfAborted();
      if (this.jobs.get(id) !== job) throw new Error('SANDBOX_CANCELLED');
      const result = sandboxResult.parse({
        ...JSON.parse(raw),
        jobId: id,
        toolCallId: call.toolCallId,
        profile: SANDBOX_PROFILE,
      });
      // The Broker closes the task only after validating and saving exported bytes.
      // A successful process/export can still need bounded artifact correction.
      job.results.set(call.toolCallId, { hash, result });
      if (result.exitCode === 124) await this.cancel(id, call.binding);
      return result;
    } catch (error) {
      await this.cancel(id, call.binding);
      throw error;
    } finally {
      job.busy = false;
    }
  }

  async cancel(id: string, binding: SandboxCall['binding']): Promise<void> {
    const saved = this.jobs.get(id);
    if (!saved) return;
    const job = this.job(id, binding);
    this.jobs.delete(id);
    clearTimeout(job.timer);
    await this.command(['rm', '--force', job.name]).catch(() => undefined);
    if (job.root) await rm(job.root, { recursive: true, force: true });
  }

  async close(): Promise<void> {
    await Promise.all([...this.jobs].map(([id, job]) => this.cancel(id, job.start.binding)));
  }
}
