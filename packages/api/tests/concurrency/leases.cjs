const assert = require('node:assert/strict');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { resolvePlusHostGateway } = require('../../../../scripts/dev/network.mjs');

const mode = process.argv[2];
const container = `lorehelm-concurrency-${randomUUID().slice(0, 8)}`;
let port;
let runtime;
let containerAttempted = false;

async function validateExistingNetwork() {
  await resolvePlusHostGateway({
    environment: process.env,
    composeArgs: ['compose', '--project-name', 'lorehelm'],
    run: async (args) => {
      assert.ok(
        ['context', 'network'].includes(args[0]) && args[1] === 'inspect',
        'Lease tests require an existing isolated Plus bridge; infrastructure startup is forbidden',
      );
      return {
        stdout: execFileSync('docker', args, { encoding: 'utf8', timeout: 10000 }),
      };
    },
  });
}

async function cleanupRedis() {
  if (!containerAttempted) return;
  try {
    execFileSync('docker', ['rm', '--force', container], { stdio: 'pipe', timeout: 10000 });
  } catch (error) {
    if (!/No such container/i.test(String(error.stderr ?? ''))) throw error;
  }
  const remaining = execFileSync('docker', ['ps', '-aq', '--filter', `name=^/${container}$`], {
    encoding: 'utf8',
    timeout: 10000,
  }).trim();
  assert.equal(
    remaining,
    '',
    'The temporary Redis container must be removed after any startup outcome',
  );
  if (port) {
    await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', () => probe.close(resolve));
    });
    console.log('VERIFIED: temporary Redis container removed and port released');
  }
}

async function main() {
  process.env.LIMIT_CONCURRENT_MESSAGES = 'true';
  process.env.CONCURRENT_MESSAGE_MAX = '2';
  process.env.USE_REDIS = mode === 'redis' ? 'true' : 'false';
  process.env.USE_REDIS_STREAMS = 'false';
  if (mode === 'redis') {
    await validateExistingNetwork();
    containerAttempted = true;
    execFileSync(
      'docker',
      [
        'run',
        '--pull=never',
        '--rm',
        '-d',
        '--name',
        container,
        '--network',
        'lorehelm_default',
        '-p',
        '127.0.0.1::6379',
        'redis:8.6.5',
        'redis-server',
        '--save',
        '',
        '--appendonly',
        'no',
      ],
      { stdio: 'pipe' },
    );
    port = Number(
      execFileSync(
        'docker',
        [
          'inspect',
          '-f',
          '{{(index (index .NetworkSettings.Ports "6379/tcp") 0).HostPort}}',
          container,
        ],
        { encoding: 'utf8' },
      ).trim(),
    );
    assert.ok(
      Number.isInteger(port) && port > 0 && port <= 65535,
      'Redis host port was not assigned',
    );
    process.env.REDIS_URI = `redis://127.0.0.1:${port}`;
    process.env.REDIS_KEY_PREFIX = container;
  }
  const { tenantStorage } = require('@lorehelm/data-schemas');
  runtime = require('@lorehelm/api');
  if (runtime.keyvRedisClientReady) await runtime.keyvRedisClientReady;
  if (runtime.ioredisClient) await runtime.ioredisClient.ping();
  const { checkAndIncrementPendingRequest: admit, decrementPendingRequest: release } = runtime;
  await tenantStorage.run({ tenantId: 'audit-rate', userId: 'burst-user' }, async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => admit('burst-user')));
    const accepted = results.filter((result) => result.allowed);
    assert.equal(accepted.length, 2);
    await release('burst-user');
    assert.equal((await admit('burst-user')).allowed, false);
    if (mode === 'redis') {
      const [storedKey] = await runtime.ioredisClient.keys('*PENDING_REQ*');
      assert.ok(storedKey);
      const key = storedKey.slice((runtime.ioredisClient.options.keyPrefix ?? '').length);
      await runtime.ioredisClient.pexpire(key, 40000);
      await new Promise((resolve) => setTimeout(resolve, 31000));
      assert.ok((await runtime.ioredisClient.pttl(key)) > 90000, 'Active leases were not renewed');
      assert.equal((await admit('burst-user')).allowed, false);
    }
    await release('burst-user', accepted[0].ticket);
    await release('burst-user', accepted[0].ticket);
    const next = await admit('burst-user');
    assert.equal(next.allowed, true);
    assert.equal((await admit('burst-user')).allowed, false);
    await Promise.all([
      release('burst-user', accepted[1].ticket),
      release('burst-user', next.ticket),
    ]);
    const final = await admit('burst-user');
    assert.equal(final.allowed, true);
    await release('burst-user', final.ticket);
  });
  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      tenantStorage.run({ tenantId: 'audit-rate', userId: `user-${index}` }, async () => {
        const result = await admit(`user-${index}`);
        assert.equal(result.allowed, true);
        await release(`user-${index}`, result.ticket);
      }),
    ),
  );
  console.log(
    `VERIFIED: ${mode}, 20 users and 20-call burst, exactly two admitted; active renewal and idempotent release`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await Promise.all([
        runtime?.ioredisClient?.quit(),
        runtime?.keyvRedisClient?.isOpen ? runtime.keyvRedisClient.quit() : undefined,
      ]);
    } finally {
      await cleanupRedis();
    }
  });
