import test from 'node:test';
import assert from 'node:assert/strict';
import { plusNetworkGateway, resolvePlusHostGateway } from './network.mjs';

const project = 'lorehelm';
const composeArgs = [
  'compose',
  '--project-name',
  project,
  '--env-file',
  '/fixture/.env',
  '-f',
  '/fixture/compose.yml',
];
const context = [{ Endpoints: { docker: { Host: 'unix:///var/run/docker.sock' } } }];
const metadata = () => ({
  Name: `${project}_default`,
  Driver: 'bridge',
  Scope: 'local',
  Labels: { 'com.docker.compose.project': project, 'com.docker.compose.network': 'default' },
  IPAM: { Config: [{ Subnet: '172.28.0.0/16', Gateway: '172.28.0.1' }] },
});
const response = (data) => ({ stdout: JSON.stringify(data) });
const absent = () =>
  Object.assign(new Error('Not found'), {
    code: 1,
    stderr: 'Error response from daemon: network lorehelm_default not found\n',
  });

function fixture(replies, environment = {}) {
  const calls = [];
  const run = async (args, options) => {
    calls.push({ args, options });
    const next = replies.shift();
    assert.notEqual(next, undefined, 'Unexpected Docker command');
    if (next instanceof Error) throw next;
    return next;
  };
  return {
    calls,
    environment,
    resolve: () => resolvePlusHostGateway({ cwd: '/fixture', environment, composeArgs, run }),
  };
}

test('existing Plus bridge supplies its actual gateway without starting or rebuilding infrastructure', async () => {
  const task = fixture([response(context), response([metadata()])], {
    LOREHELM_HOST_GATEWAY: 'stale-value',
  });
  assert.equal(await task.resolve(), '172.28.0.1');
  assert.deepEqual(
    task.calls.map((call) => call.args),
    [
      ['context', 'inspect'],
      ['network', 'inspect', 'lorehelm_default'],
    ],
  );
  assert.equal(
    task.environment.LOREHELM_HOST_GATEWAY,
    'stale-value',
    'Only the launcher sets its child-process override',
  );
});

test('a missing network bootstraps only the existing isolated infrastructure before reinspecting', async () => {
  const task = fixture([response(context), absent(), { stdout: '' }, response([metadata()])]);
  assert.equal(await task.resolve(), '172.28.0.1');
  assert.deepEqual(task.calls[2].args, [
    ...composeArgs,
    'up',
    '-d',
    '--pull',
    'never',
    '--no-build',
    'mongodb',
    'meilisearch',
    'vectordb',
  ]);
  assert.equal(task.calls[2].options.timeout, 60000);
  assert.deepEqual(task.calls[3].args, ['network', 'inspect', 'lorehelm_default']);
  assert(task.calls.every(({ args }) => !args.includes('rag_api') && !args.includes('rm')));
});

test('a local explicit Docker socket is honored without consulting an unrelated default context', async () => {
  const task = fixture([response([metadata()])], {
    DOCKER_HOST: 'unix:///run/user/1000/docker.sock',
  });
  assert.equal(await task.resolve(), '172.28.0.1');
  assert.deepEqual(task.calls[0].args, ['network', 'inspect', 'lorehelm_default']);
});

test('an explicit local context takes Docker precedence over a stale host variable', async () => {
  const task = fixture([response(context), response([metadata()])], {
    DOCKER_CONTEXT: 'desktop-linux',
    DOCKER_HOST: 'tcp://remote.invalid:2376',
  });
  assert.equal(await task.resolve(), '172.28.0.1');
  assert.deepEqual(task.calls[0].args, ['context', 'inspect', 'desktop-linux']);
});

for (const host of [
  'tcp://remote.invalid:2376',
  'ssh://remote.invalid',
  'unix://remote.invalid/docker.sock',
  'unix:///',
]) {
  test(`remote or invalid Docker endpoint fails closed: ${host}`, async () => {
    const task = fixture([], { DOCKER_HOST: host });
    await assert.rejects(task.resolve(), /local Docker socket/);
    assert.equal(task.calls.length, 0);
  });
}

test('a remote active context fails before inspecting or starting any network', async () => {
  const task = fixture([response([{ Endpoints: { docker: { Host: 'ssh://remote.invalid' } } }])]);
  await assert.rejects(task.resolve(), /local Docker socket/);
  assert.equal(task.calls.length, 1);
});

test('inspection errors never trigger infrastructure startup or reveal captured stderr', async () => {
  const task = fixture([
    response(context),
    Object.assign(new Error('private'), { code: 1, stderr: 'PRIVATE_DAEMON_DIAGNOSTIC' }),
  ]);
  await assert.rejects(
    task.resolve(),
    (error) => /Could not inspect/.test(error.message) && !error.message.includes('PRIVATE_'),
  );
  assert.equal(task.calls.length, 2);
});

test('failed bootstrap stays failed and does not retry or expose configuration output', async () => {
  const task = fixture([response(context), absent(), new Error('PRIVATE_BOOTSTRAP_OUTPUT')]);
  await assert.rejects(
    task.resolve(),
    (error) => /Could not create/.test(error.message) && !error.message.includes('PRIVATE_'),
  );
  assert.equal(task.calls.length, 3);
});

test('a network still absent after bootstrap fails without an unbounded retry', async () => {
  const task = fixture([response(context), absent(), { stdout: '' }, absent()]);
  await assert.rejects(task.resolve(), /still missing/);
  assert.equal(task.calls.length, 4);
});

for (const [label, change] of [
  ['wrong name', { Name: 'other_default' }],
  ['foreign project', { Labels: { 'com.docker.compose.project': 'lorehelm' } }],
  [
    'wrong network label',
    { Labels: { 'com.docker.compose.project': project, 'com.docker.compose.network': 'other' } },
  ],
  ['remote scope', { Scope: 'swarm' }],
  ['overlay driver', { Driver: 'overlay' }],
  ['missing gateway', { IPAM: { Config: [{ Subnet: '172.28.0.0/16' }] } }],
  ['invalid IPv4', { IPAM: { Config: [{ Subnet: '172.28.0.0/16', Gateway: '172.28.999.1' }] } }],
  ['outside subnet', { IPAM: { Config: [{ Subnet: '172.28.0.0/16', Gateway: '172.29.0.1' }] } }],
  ['subnet address', { IPAM: { Config: [{ Subnet: '172.28.0.0/16', Gateway: '172.28.0.0' }] } }],
  [
    'broadcast address',
    { IPAM: { Config: [{ Subnet: '172.28.0.0/16', Gateway: '172.28.255.255' }] } },
  ],
  [
    'multiple IPv4 gateways',
    {
      IPAM: {
        Config: [
          { Subnet: '172.28.0.0/16', Gateway: '172.28.0.1' },
          { Subnet: '172.29.0.0/16', Gateway: '172.29.0.1' },
        ],
      },
    },
  ],
]) {
  test(`unsafe network metadata fails closed: ${label}`, () => {
    assert.throws(() => plusNetworkGateway(JSON.stringify([{ ...metadata(), ...change }])));
  });
}

test('malformed or ambiguous inspection responses cannot select a network', () => {
  for (const value of ['not-json', '{}', '[]', JSON.stringify([metadata(), metadata()])])
    assert.throws(() => plusNetworkGateway(value));
});

test('non-Plus compose arguments are rejected before running Docker', async () => {
  let called = false;
  await assert.rejects(
    resolvePlusHostGateway({
      cwd: '/fixture',
      environment: {},
      composeArgs: ['compose', '--project-name', 'lorehelm'],
      run: async () => {
        called = true;
      },
    }),
    /isolated Compose project/,
  );
  assert.equal(called, false);
});
