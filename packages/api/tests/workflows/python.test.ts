import net from 'node:net';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { SandboxCall, SandboxStart } from '../../src/sandbox/contract';
import { sandboxCall, sandboxStart, sandboxBinding } from '../../src/sandbox/contract';
import { SkillExecutorClient } from '../../src/sandbox/client';
import { executeWorkflowPython } from '../../src/workflows/python';
import type { WorkflowPythonInput } from '../../src/workflows/python';
import { WorkflowError } from '../../src/workflows/validation';

// Actual HTTP protocol and authorization boundary; the execution response is a fixture.
// These tests do not execute Python or attest a real Sandbox container.
const imageId = `sha256:${'a'.repeat(64)}`;
let server: Server;
let port: number;
let client: SkillExecutorClient;
let start: SandboxStart | undefined;
let call: SandboxCall | undefined;
let stdout: string;
let exitCode: number;
let truncated: boolean;
let lost: boolean;
let delay: boolean;
let deleted: string[];
let authorize: jest.Mock<Promise<void>, []>;
let authorizationHeaders: string[];

const input = (): WorkflowPythonInput => ({
  identity: {
    tenantId: 'workflow-protocol-tenant',
    userId: 'workflow-protocol-user',
    assistantId: 'workflow-protocol-assistant',
    conversationId: 'workflow-protocol-conversation',
    messageId: 'workflow-protocol-message',
  },
  workflowId: 'workflow-protocol-workflow',
  versionId: 'workflow-protocol-version',
  runId: 'workflow-protocol-run',
  nodeId: 'calculate',
  code: 'import json\nprint(json.dumps({"value": inputs["source"]}))',
  imageId,
  inputs: { source: { content: [{ type: 'text', text: 'authorized MCP response' }] } },
  signal: new AbortController().signal,
  authorize,
  client,
});

beforeAll(async () => {
  server = createServer((req, res) => {
    void (async () => {
      authorizationHeaders.push(req.headers.authorization ?? '');
      if (req.method === 'GET' && req.url === '/v1/health') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            protocol: 'lorehelm-skill-executor/v1',
            ready: true,
            reason: 'READY',
            profile: 'python-doc-v1',
            imageId,
            isolation: 'gvisor',
            boundary: 'rootless',
            dependencies: {},
            checkedAt: new Date().toISOString(),
          }),
        );
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body: object = JSON.parse(Buffer.concat(chunks).toString('utf8')) as object;
      if (req.method === 'DELETE') {
        sandboxBinding.parse(body);
        deleted.push(req.url ?? '');
        res.writeHead(204).end();
        return;
      }
      if (req.url === '/v1/jobs') {
        start = sandboxStart.parse(body);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jobId: start.jobId }));
        return;
      }
      call = sandboxCall.parse(body);
      if (lost) {
        req.socket.destroy();
        return;
      }
      if (delay) return;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          jobId: start?.jobId,
          toolCallId: call.toolCallId,
          profile: 'python-doc-v1',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          stdout,
          stderr: 'private execution diagnostic fixture',
          exitCode,
          truncated,
          files: [],
          failures: [],
        }),
      );
    })().catch(() => {
      if (!res.destroyed) res.writeHead(400).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  client = new SkillExecutorClient(
    `http://127.0.0.1:${port}`,
    'synthetic-workflow-protocol-fixture-token',
  );
});

beforeEach(() => {
  start = undefined;
  call = undefined;
  stdout = '{"value":42}';
  exitCode = 0;
  truncated = false;
  lost = false;
  delay = false;
  deleted = [];
  authorizationHeaders = [];
  authorize = jest.fn(async () => undefined);
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

test('passes authorized JSON as a hashed read-only input and uses the immutable code package', async () => {
  const parameters = input();
  parameters.inputs.source = { hostile: "'); import os; #", value: 42 };
  await expect(executeWorkflowPython(parameters)).resolves.toEqual({ value: 42 });
  expect(start?.binding).toMatchObject({
    tenantId: parameters.identity.tenantId,
    userId: parameters.identity.userId,
    requestId: parameters.runId,
    version: parameters.versionId,
    imageId,
  });
  const file = start!.inputs[0];
  const bytes = Buffer.from(file.bytes, 'base64');
  expect(file.path).toBe('data/input.json');
  expect(file.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  expect(JSON.parse(bytes.toString())).toEqual(parameters.inputs);
  expect(Buffer.from(start!.packageFiles[0].bytes, 'base64').toString()).toBe(parameters.code);
  expect(call?.code).toContain('/inputs/data/input.json');
  expect(call?.code).toContain('/skill/workflow.py');
  expect(call?.code).not.toContain('hostile');
  expect(call?.outputs).toEqual([]);
  expect(call?.inputs).toEqual([]);
  expect(deleted).toEqual([`/v1/jobs/${start!.jobId}`]);
  expect(authorize).toHaveBeenCalledTimes(4);
  expect(
    authorizationHeaders.every(
      (value) => value === 'Bearer synthetic-workflow-protocol-fixture-token',
    ),
  ).toBe(true);
  expect(bytes.toString()).not.toContain('synthetic-workflow-protocol-fixture-token');
});

test('refuses an upgraded execution image before creating a task', async () => {
  await expect(
    executeWorkflowPython({ ...input(), imageId: `sha256:${'b'.repeat(64)}` }),
  ).rejects.toMatchObject({
    code: 'WORKFLOW_PYTHON_IMAGE_CHANGED',
  });
  expect(start).toBeUndefined();
  expect(deleted).toEqual([]);
});

test('rechecks revoked permissions before dispatch and precisely closes the created task', async () => {
  authorize.mockImplementation(async () => {
    if (authorize.mock.calls.length === 3)
      throw new WorkflowError('WORKFLOW_PERMISSION_REVOKED', 403);
  });
  await expect(executeWorkflowPython(input())).rejects.toMatchObject({
    code: 'WORKFLOW_PERMISSION_REVOKED',
  });
  expect(call).toBeUndefined();
  expect(deleted).toEqual([`/v1/jobs/${start!.jobId}`]);
});

test.each([
  ['log before JSON\n{"value":42}', false, 'WORKFLOW_PYTHON_JSON_REQUIRED'],
  ['{"value":42}\n{"value":43}', false, 'WORKFLOW_PYTHON_JSON_REQUIRED'],
  ['{"value":1e400}', false, 'WORKFLOW_INVALID_VALUE'],
  ['{"__proto__":{"value":42}}', false, 'WORKFLOW_UNSAFE_KEY'],
  ['{"value":42}', true, 'WORKFLOW_PYTHON_OUTPUT_TOO_LARGE'],
] as const)(
  'rejects non-contract output without exposing diagnostics: %s',
  async (text, cut, code) => {
    stdout = text;
    truncated = cut;
    await expect(executeWorkflowPython(input())).rejects.toMatchObject({ code });
    expect(deleted).toEqual([`/v1/jobs/${start!.jobId}`]);
  },
);

test('records an unconfirmed dispatch as unknown and never retries it', async () => {
  lost = true;
  await expect(executeWorkflowPython(input())).rejects.toMatchObject({
    code: 'WORKFLOW_PYTHON_EXECUTION_UNKNOWN',
  });
  expect(call).toBeDefined();
  expect(deleted).toEqual([`/v1/jobs/${start!.jobId}`]);
});

test('a bounded deadline cancels the exact task', async () => {
  delay = true;
  await expect(executeWorkflowPython({ ...input(), timeoutMs: 100 })).rejects.toMatchObject({
    code: 'WORKFLOW_TIMED_OUT',
  });
  expect(deleted).toEqual([`/v1/jobs/${start!.jobId}`]);
});
