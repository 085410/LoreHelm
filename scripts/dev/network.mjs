import path from 'node:path';
import { isIPv4 } from 'node:net';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';

const execute = promisify(execFile);
const project = 'lorehelm';
const network = `${project}_default`;

const runDocker = (args, options) =>
  execute('docker', args, {
    cwd: options.cwd,
    env: options.environment,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: options.timeout ?? 15000,
  });

function singleRecord(stdout, description) {
  let records;
  try {
    records = JSON.parse(stdout);
  } catch {
    throw new Error(`Invalid ${description} inspection response`);
  }
  if (!Array.isArray(records) || records.length !== 1 || !records[0])
    throw new Error(`Expected exactly one ${description}`);
  return records[0];
}

function localSocket(endpoint) {
  if (typeof endpoint !== 'string') return false;
  try {
    const url = new URL(endpoint);
    return (
      url.protocol === 'unix:' &&
      !url.hostname &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      path.isAbsolute(url.pathname) &&
      url.pathname !== '/'
    );
  } catch {
    return false;
  }
}

async function requireLocalDocker(options, run) {
  const context = options.environment.DOCKER_CONTEXT;
  const host = options.environment.DOCKER_HOST;
  if (!context && host) {
    if (!localSocket(host)) throw new Error('Plus infrastructure requires a local Docker socket');
    return;
  }
  if (context && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(context))
    throw new Error('Invalid Plus Docker context');
  let response;
  try {
    response = await run(['context', 'inspect', ...(context ? [context] : [])], options);
  } catch {
    throw new Error('Could not verify the local Plus Docker context');
  }
  const metadata = singleRecord(response.stdout, 'Docker context');
  if (!localSocket(metadata.Endpoints?.docker?.Host))
    throw new Error('Plus infrastructure requires a local Docker socket');
}

function ipv4Number(address) {
  return address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0);
}

function validGateway(entry) {
  if (!entry || !isIPv4(entry.Gateway) || typeof entry.Subnet !== 'string') return false;
  const [subnet, rawPrefix, extra] = entry.Subnet.split('/');
  if (!isIPv4(subnet) || !/^(?:[1-9]|[12][0-9]|30)$/.test(rawPrefix ?? '') || extra) return false;
  const prefix = Number(rawPrefix);
  const gateway = ipv4Number(entry.Gateway);
  const subnetAddress = ipv4Number(subnet);
  const block = 2 ** (32 - prefix);
  const start = Math.floor(subnetAddress / block) * block;
  const first = Number(entry.Gateway.split('.')[0]);
  return (
    subnetAddress === start &&
    first > 0 &&
    first !== 127 &&
    first < 224 &&
    gateway > start &&
    gateway < start + block - 1
  );
}

export function plusNetworkGateway(stdout) {
  const metadata = singleRecord(stdout, 'Plus network');
  if (
    metadata.Name !== network ||
    metadata.Driver !== 'bridge' ||
    metadata.Scope !== 'local' ||
    metadata.Labels?.['com.docker.compose.project'] !== project ||
    metadata.Labels?.['com.docker.compose.network'] !== 'default'
  )
    throw new Error(
      'The Plus network must be the local bridge owned by Compose project lorehelm',
    );
  const entries = metadata.IPAM?.Config;
  if (!Array.isArray(entries)) throw new Error('The Plus network has no usable IPv4 gateway');
  const ipv4 = entries.filter((entry) => entry && isIPv4(entry.Gateway));
  if (ipv4.length !== 1 || !validGateway(ipv4[0]))
    throw new Error('The Plus network must declare exactly one usable IPv4 gateway');
  return ipv4[0].Gateway;
}

async function inspectNetwork(options, run) {
  try {
    return await run(['network', 'inspect', network], options);
  } catch (error) {
    if (
      error.code === 1 &&
      typeof error.stderr === 'string' &&
      /(?:No such network:\s*lorehelm_default|network lorehelm_default not found)(?:\s|$)/.test(
        error.stderr,
      )
    )
      return null;
    throw new Error('Could not inspect the Plus Docker network');
  }
}

export async function resolvePlusHostGateway({ cwd, environment, composeArgs, run = runDocker }) {
  if (
    !Array.isArray(composeArgs) ||
    composeArgs[0] !== 'compose' ||
    composeArgs[composeArgs.indexOf('--project-name') + 1] !== project
  )
    throw new Error('Plus network bootstrap requires the isolated Compose project');
  const options = { cwd, environment };
  await requireLocalDocker(options, run);
  let response = await inspectNetwork(options, run);
  if (!response) {
    try {
      await run(
        [
          ...composeArgs,
          'up',
          '-d',
          '--pull',
          'never',
          '--no-build',
          'mongodb',
          'meilisearch',
          'vectordb',
        ],
        { ...options, timeout: 60000 },
      );
    } catch {
      throw new Error('Could not create the isolated Plus infrastructure network');
    }
    response = await inspectNetwork(options, run);
  }
  if (!response)
    throw new Error('The Plus Docker network is still missing after infrastructure startup');
  return plusNetworkGateway(response.stdout);
}
