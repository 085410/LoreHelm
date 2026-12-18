import { createHash } from 'node:crypto';
import type { SandboxCall, SandboxStart } from '../../src/sandbox/contract';
import type { PrivateArtifactStorage } from '../../src/artifacts/persist';
import {
  createBuiltinComputationTool,
  executeBuiltinComputation,
  WORKFLOW_AGGREGATION_DIGEST,
} from '../../src/workflows/computation';

const imageId = 'sha256:' + 'a'.repeat(64);
const health = () => ({
  protocol: 'lorehelm-skill-executor/v1' as const,
  ready: true,
  reason: 'READY',
  profile: 'python-doc-v1' as const,
  isolation: 'gvisor' as const,
  boundary: 'userns-remap' as const,
  imageId,
  checkedAt: new Date().toISOString(),
  dependencies: {},
});
let start: SandboxStart;
let call: SandboxCall;
const client = {
  configured: () => true,
  health: jest.fn(async () => health()),
  create: jest.fn(async (value: SandboxStart) => {
    start = value;
  }),
  execute: jest.fn(async (_id: string, value: SandboxCall) => {
    call = value;
    return {
      jobId: start.jobId,
      toolCallId: value.toolCallId,
      profile: 'python-doc-v1' as const,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      stdout: JSON.stringify({ rows: [{ sum: 2 }], sourceRows: 1, warnings: [] }),
      stderr: '',
      truncated: false,
      exitCode: 0,
      failures: [],
      files: [],
    };
  }),
  cancel: jest.fn(async () => undefined),
};
const authorize = jest.fn(async () => undefined);
const storage = {
  save: jest.fn(),
  create: jest.fn(),
  find: jest.fn(),
  removeStored: jest.fn(),
  removeRecord: jest.fn(),
} as PrivateArtifactStorage;
const input = () => ({
  identity: {
    tenantId: 'fixture-tenant',
    userId: 'fixture-user',
    assistantId: 'fixture-assistant',
    conversationId: 'fixture-conversation',
    messageId: 'fixture-message',
  },
  workflowId: 'workflow',
  versionId: 'version',
  runId: 'run',
  nodeId: 'compute',
  imageId,
  signal: new AbortController().signal,
  client,
  authorize,
  storage,
  inputs: { rows: [{ value: 2 }], metrics: [{ operation: 'sum', field: 'value', name: 'sum' }] },
});
beforeEach(() => {
  jest.clearAllMocks();
});

test('directory uses the same fixed builtin descriptor and fails closed for denied execution or missing Sandbox', () => {
  expect(createBuiltinComputationTool({ canExecute: false, health: health() }).dependency).toEqual({
    status: 'UNAVAILABLE',
    reason: 'WORKFLOW_CODE_FORBIDDEN',
  });
  expect(createBuiltinComputationTool({ canExecute: true }).dependency.status).toBe('UNAVAILABLE');
  expect(createBuiltinComputationTool({ canExecute: true, health: health() })).toMatchObject({
    ref: {
      source: 'builtin',
      resourceId: 'python',
      operation: 'data.aggregate',
      digest: WORKFLOW_AGGREGATION_DIGEST,
      imageId,
    },
    effect: 'read',
    network: 'local',
  });
});

test.each([
  { code: 'untrusted code', rows: [], metrics: [{ operation: 'count', name: 'count' }] },
  { rows: [], metrics: [{ operation: 'sum', name: 'sum' }] },
  { rows: [], groupBy: ['area'], metrics: [{ operation: 'count', name: 'area' }] },
  { rows: [], groupBy: ['area', 'area'], metrics: [{ operation: 'count', name: 'count' }] },
  {
    rows: [],
    metrics: [
      { operation: 'count', name: 'same' },
      { operation: 'count', name: 'same' },
    ],
  },
])(
  'rejects ambiguous metrics, overridden code and conflicting output fields before dispatch',
  async (data) => {
    await expect(executeBuiltinComputation({ ...input(), inputs: data })).rejects.toMatchObject({
      code: 'WORKFLOW_AGGREGATION_INPUT_INVALID',
    });
    expect(client.create).not.toHaveBeenCalled();
  },
);

test('only fixed published Python is executable and authorized JSON arrives as a hashed input file', async () => {
  const request = input();
  const injection = "'); import os; #";
  request.inputs.rows = [{ value: injection } as never];
  const result = await executeBuiltinComputation(request);
  expect(start.binding).toMatchObject({
    tenantId: request.identity.tenantId,
    userId: request.identity.userId,
    conversationId: request.identity.conversationId,
    messageId: request.identity.messageId,
    digest: WORKFLOW_AGGREGATION_DIGEST,
  });
  expect(start.packageFiles[0].path).toBe('aggregate.py');
  expect(Buffer.from(start.packageFiles[0].bytes, 'base64').toString()).not.toContain(injection);
  expect(call.outputs).toEqual([]);
  const data = start.inputs[0];
  const bytes = Buffer.from(data.bytes, 'base64');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(data.sha256);
  expect(JSON.parse(bytes.toString()).rows[0].value).toBe(injection);
  expect(result).toMatchObject({ artifacts: [], files: [] });
  expect(storage.save).not.toHaveBeenCalled();
  expect(client.cancel).toHaveBeenCalledWith(start.jobId, call.binding);
});
