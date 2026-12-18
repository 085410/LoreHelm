import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { SkillExecutorClient } from '../../src/sandbox/client';
import { binding, file, health } from './fixtures';

let server: Server;
let client: SkillExecutorClient;
let interruptHealthBody = false;
const timeout = AbortSignal.timeout.bind(AbortSignal);

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    if (req.url === '/v1/health' || req.url === '/v1/health?refresh=1') {
      res.setHeader('Content-Type', 'application/json');
      if (interruptHealthBody) {
        res.write('{"protocol":');
        setTimeout(() => res.destroy(), 30);
        return;
      }
      res.end(JSON.stringify(health));
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(204).end();
      return;
    }
    setTimeout(() => {
      if (!res.destroyed) res.writeHead(201).end('{}');
    }, 180);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TEST_SERVER_ADDRESS');
  client = new SkillExecutorClient('http://127.0.0.1:' + address.port, 'fixture-token-'.repeat(4));
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('a disconnect while reading the health body retains a retryable transport error', async () => {
  interruptHealthBody = true;
  try {
    await expect(client.health()).rejects.toThrow('SANDBOX_UNAVAILABLE');
  } finally {
    interruptHealthBody = false;
  }
  await expect(client.health(undefined, true)).resolves.toMatchObject({ ready: true });
});

test('gVisor creation has its own startup budget while health and cleanup keep short deadlines', async () => {
  const deadlines = jest
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((ms) => timeout(ms / 100));
  await expect(client.health()).resolves.toMatchObject({ ready: true });
  await expect(
    client.create({
      jobId: '6e3b48fe-5357-437d-8649-191ab59bfe3c',
      binding,
      profile: 'python-doc-v1',
      packageFiles: [file('SKILL.md', Buffer.from('controlled startup fixture'))],
      inputs: [],
    }),
  ).resolves.toBeUndefined();
  await expect(
    client.cancel('6e3b48fe-5357-437d-8649-191ab59bfe3c', binding),
  ).resolves.toBeUndefined();
  expect(deadlines.mock.calls.map(([ms]) => ms)).toEqual([10000, 110000, 10000]);
});

test('user cancellation interrupts creation immediately instead of waiting for the startup deadline', async () => {
  const controller = new AbortController();
  const pending = client.create(
    {
      jobId: 'ab81e4b0-6b62-4597-8c28-6884736bd2f8',
      binding,
      profile: 'python-doc-v1',
      packageFiles: [file('SKILL.md', Buffer.from('controlled cancellation fixture'))],
      inputs: [],
    },
    controller.signal,
  );
  controller.abort(new Error('USER_CANCELLED'));
  await expect(pending).rejects.toThrow('USER_CANCELLED');
});

test('an unresponsive creation is still bounded and reports the transport timeout', async () => {
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => timeout(ms / 10000));
  await expect(
    client.create({
      jobId: '2ea27080-4d85-4b96-a88f-8cb146417126',
      binding,
      profile: 'python-doc-v1',
      packageFiles: [file('SKILL.md', Buffer.from('controlled timeout fixture'))],
      inputs: [],
    }),
  ).rejects.toThrow('SANDBOX_REQUEST_TIMEOUT');
});
