// Explicit operator smoke: synthetic owners and data, no marketplace or business records.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../packages/api/package.json', import.meta.url));
const { SkillExecutorClient } = require('../../packages/api/dist/skillExecutor.cjs');
const client = new SkillExecutorClient();
const health = await client.health();
assert(health?.ready && health.imageId, 'Verified local gVisor backend required');
const pack = (path, bytes) => ({
  path,
  bytes: bytes.toString('base64'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
});
const packageFiles = [
  pack('SKILL.md', Buffer.from('---\nname: isolation-fixture\nlicense: MIT\n---\nOperator test.')),
];
const jobs = Array.from({ length: 4 }, (_, index) => ({
  jobId: randomUUID(),
  binding: {
    tenantId: index === 2 ? 'isolation-fixture-b' : 'isolation-fixture-a',
    userId: index === 1 ? 'isolation-fixture-peer' : 'isolation-fixture-user',
    conversationId: randomUUID(),
    requestId: randomUUID(),
    messageId: randomUUID(),
    installationId: 'isolation-fixture-installation',
    packageId: 'isolation-fixture-package',
    digest: packageFiles[0].sha256,
    version: 'fixture-1',
    profile: health.profile,
    imageId: health.imageId,
  },
}));
try {
  const creation = await Promise.allSettled(
    jobs.map((job) =>
      client.create({
        ...job,
        profile: health.profile,
        packageFiles,
        inputs: [pack('private.txt', Buffer.from(job.jobId))],
      }),
    ),
  );
  for (const result of creation) assert.equal(result.status, 'fulfilled', result.reason?.message);
  await assert.rejects(
    () =>
      client.create({
        ...jobs[0],
        jobId: randomUUID(),
        profile: health.profile,
        packageFiles,
        inputs: [],
      }),
    /SANDBOX_BUSY/,
  );
  for (const changed of [
    { userId: jobs[1].binding.userId },
    { tenantId: jobs[2].binding.tenantId },
    { conversationId: jobs[3].binding.conversationId },
    { digest: '0'.repeat(64) },
  ]) {
    const binding = { ...jobs[0].binding, ...changed };
    await assert.rejects(
      () =>
        client.execute(jobs[0].jobId, {
          binding,
          toolCallId: randomUUID(),
          code: 'print(1)',
          inputs: [],
          outputs: [],
        }),
      /SANDBOX_JOB_NOT_FOUND/,
    );
    await assert.rejects(() => client.cancel(jobs[0].jobId, binding), /SANDBOX_JOB_NOT_FOUND/);
  }
  const results = await Promise.all(
    jobs.map((job) =>
      client.execute(job.jobId, {
        binding: job.binding,
        toolCallId: randomUUID(),
        code: `from pathlib import Path\nimport time\nassert Path('/inputs/private.txt').read_text() == '${job.jobId}'\nassert not Path('/workspace/peer.txt').exists()\nPath('/workspace/peer.txt').write_text('${job.jobId}')\ntime.sleep(3)\nprint('${job.jobId}')`,
        inputs: [],
        outputs: [],
      }),
    ),
  );
  for (let index = 0; index < jobs.length; index++) {
    assert.equal(results[index].exitCode, 0, results[index].stderr);
    assert.equal(results[index].stdout.trim(), jobs[index].jobId);
    const again = await client.execute(jobs[index].jobId, {
      binding: jobs[index].binding,
      toolCallId: randomUUID(),
      code: `from pathlib import Path\nassert Path('/workspace/peer.txt').read_text() == '${jobs[index].jobId}'`,
      inputs: [],
      outputs: [],
    });
    assert.equal(again.exitCode, 0, again.stderr);
  }
  const overlapStart = Math.max(...results.map((result) => Date.parse(result.startedAt)));
  const overlapEnd = Math.min(...results.map((result) => Date.parse(result.finishedAt)));
  assert(overlapStart < overlapEnd, 'All four executions must actually overlap');
  console.log(
    JSON.stringify({
      fixture: true,
      realSandbox: true,
      imageId: health.imageId,
      concurrentJobs: 4,
      overlap: 'PASS',
      fifthJobRejected: 'PASS',
      crossUser: 'PASS',
      crossTenant: 'PASS',
      crossConversation: 'PASS',
      pinnedDigest: 'PASS',
      privateWorkspaces: 'PASS',
    }),
  );
} finally {
  await Promise.all(
    jobs.map(({ jobId, binding }) => client.cancel(jobId, binding).catch(() => undefined)),
  );
}
