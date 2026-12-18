jest.mock('@langchain/mistralai', () => ({}));
import { randomUUID } from 'node:crypto';
import { BUILTIN_REPORT_TOOLS } from '@lorehelm/data-provider';
import type { Agent } from '@lorehelm/data-provider';
import type { ServerRequest } from '../../src/types';
import type { WorkflowNodeContext } from '../../src/workflows/runtime';
import { agentCreationWorkflowRequired } from '../../src/agents/authoring';
import { agentUpdateSchema } from '../../src/agents/validation';
import { createAgentBuiltinIntegration } from '../../src/agents/builtins';
import {
  createBuiltinWorkflowTools,
  resolveBuiltinWorkflowTool,
} from '../../src/workflows/plugins';
import { collectArtifactAttachments } from '../../src/artifacts/attachments';
import { startExecutionTrace, executionTrace, auditTool } from '../../src/agents/audit';
import { WorkflowError } from '../../src/workflows/validation';

const health = {
  protocol: 'lorehelm-skill-executor/v1' as const,
  ready: true,
  reason: 'READY',
  profile: 'python-doc-v1' as const,
  imageId: `sha256:${'b'.repeat(64)}`,
  isolation: 'gvisor' as const,
  boundary: 'userns-remap' as const,
  dependencies: {
    'python-docx': '1.2.0',
    libreoffice: '7.4.7',
    'lorehelm-report': '3',
    openpyxl: '3.1.5',
    'lorehelm-spreadsheet': '1',
  },
  checkedAt: new Date().toISOString(),
};
const catalog = createBuiltinWorkflowTools({ canExecute: true, health }).filter(
  (tool) => tool.ref.operation !== 'pptx.generate',
);
const selected = catalog.find((tool) => tool.ref.operation === 'word.generate')!;
const conversationId = randomUUID();
const messageId = randomUUID();
const payload = {
  title: '受控插件验证',
  sections: [{ heading: '说明', paragraphs: ['合成内容'] }],
};
const req = () =>
  ({
    user: { id: 'fixture-user', tenantId: 'fixture-tenant' },
    body: {},
  }) as ServerRequest;

function fixture(options: { report?: boolean; ready?: boolean } = {}) {
  let enabled = true;
  let executionAllowed = true;
  let current = {
    id: 'agent_modes',
    workflowRequired: false,
    builtinTools: options.report === false ? [] : [selected.ref],
  } as Agent;
  const authorizeAgent = async (request: ServerRequest, id: string) => {
    if (!enabled || id !== current.id || request.user?.tenantId !== 'fixture-tenant')
      throw new WorkflowError('AGENT_BUILTIN_FORBIDDEN', 403);
    return current;
  };
  const execute = jest.fn(
    async (
      _request: ServerRequest,
      _ref: typeof selected.ref,
      ctx: WorkflowNodeContext,
      check: () => Promise<void>,
    ) => {
      await check();
      return {
        output: { result: { generated: true }, artifacts: [] },
        files: [
          {
            file_id: randomUUID(),
            tenantId: ctx.identity.tenantId,
            user: ctx.identity.userId,
            filename:
              typeof ctx.inputs.filename === 'string' ? ctx.inputs.filename : 'fixture.docx',
            filepath: '/private/fixture.docx',
            bytes: 100,
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            source: 'local',
            conversationId: ctx.identity.conversationId,
            messageId: ctx.identity.messageId,
          },
        ],
      };
    },
  );
  const integration = createAgentBuiltinIntegration({
    authorizeAgent,
    adapter: {
      list: async () =>
        options.ready === false
          ? catalog.map((tool) => ({
              ...tool,
              dependency: { status: 'UNAVAILABLE', reason: 'WORKFLOW_CODE_FORBIDDEN' },
            }))
          : catalog,
      resolve: async (request, ref) => {
        if (!executionAllowed || request.user?.tenantId !== 'fixture-tenant')
          throw new WorkflowError('WORKFLOW_CODE_FORBIDDEN', 403);
        return resolveBuiltinWorkflowTool(ref, { canExecute: true, health });
      },
      prepare: async (_req, ref) =>
        resolveBuiltinWorkflowTool(ref, { canExecute: true, health }).ref,
      execute,
    },
  });
  return {
    integration,
    execute,
    agent: current,
    revoke: () => {
      enabled = false;
    },
    revokeExecution: () => {
      executionAllowed = false;
    },
    deselect: () => {
      current = { ...current, builtinTools: [] };
    },
  };
}

test('creation explicitly selects immutable execution mode and updates cannot switch it', () => {
  expect(agentCreationWorkflowRequired(undefined)).toBe(true);
  expect(agentCreationWorkflowRequired('workflow')).toBe(true);
  expect(agentCreationWorkflowRequired('rateweave')).toBe(false);
  expect(() => agentCreationWorkflowRequired('unknown')).toThrow(
    'AGENT_ORCHESTRATION_MODE_INVALID',
  );
  expect(
    agentUpdateSchema.parse({ orchestrationMode: 'rateweave', workflowRequired: false }),
  ).not.toHaveProperty('workflowRequired');
});

test('fixed builtin selection rejects MCP references, duplicates and malformed references', async () => {
  const { integration } = fixture();
  const prepared = await integration.prepare(req(), [selected.ref]);
  expect(prepared.map((ref) => ref.operation).sort()).toEqual(
    BUILTIN_REPORT_TOOLS.map((ref) => ref.operation).sort(),
  );
  expect(prepared[0]).toEqual(selected.ref);
  expect(await integration.prepare(req(), [])).toEqual([]);
  for (const value of [
    [{ ...selected.ref, source: 'mcp' }],
    [selected.ref, selected.ref],
    [{ operation: 'shell' }],
  ])
    await expect(integration.prepare(req(), value)).rejects.toThrow(
      'AGENT_BUILTIN_SELECTION_INVALID',
    );
});

test('a legacy report selection expands without mutating stored references; base statistics need no selection', async () => {
  const { integration, agent } = fixture();
  const definitions = await integration.definitions(req(), agent);
  expect(definitions).toHaveLength(BUILTIN_REPORT_TOOLS.length + 2);
  expect(agent.builtinTools).toEqual([selected.ref]);
  const base = fixture({ report: false });
  const baseDefinitions = await base.integration.definitions(req(), base.agent);
  expect(baseDefinitions.map((tool) => tool.name)).toEqual([
    'rate_builtin_python_data_aggregate',
    'rate_builtin_python_data_radar',
  ]);
  expect(base.agent.builtinTools).toEqual([]);
  const blocked = fixture({ report: false, ready: false });
  expect(await blocked.integration.definitions(req(), blocked.agent)).toEqual([]);
});

test('base statistics still recheck tenant access and execution authorization', async () => {
  const setup = fixture({ report: false });
  const request = req();
  const [definition] = await setup.integration.definitions(request, setup.agent);
  const [tool] = setup.integration.execution(request, setup.agent.id, [definition.name]);
  setup.revoke();
  await expect(
    tool.invoke(
      {
        type: 'tool_call',
        id: 'base_revoked',
        name: tool.name,
        args: { rows: [], metrics: [{ operation: 'count', name: 'count' }] },
      },
      { metadata: { thread_id: conversationId, run_id: messageId } },
    ),
  ).rejects.toThrow('AGENT_BUILTIN_FORBIDDEN');
  expect(setup.execute).not.toHaveBeenCalled();
});

test('a report bundle cannot be enabled through a missing or unauthorized backend dependency', async () => {
  const { integration } = fixture({ ready: false });
  await expect(integration.prepare(req(), [selected.ref])).rejects.toThrow(
    'WORKFLOW_CODE_FORBIDDEN',
  );
});

test('workflow agents have no native builtin definitions; unselected names and other requests have no executable tool', async () => {
  const { integration, agent } = fixture();
  await expect(
    integration.definitions(req(), { ...agent, workflowRequired: true }),
  ).resolves.toEqual([]);
  await expect(
    integration.definitions(req(), { ...agent, sourceType: 'PLATFORM_MANAGED', builtinTools: [] }),
  ).resolves.toEqual([]);
  const request = req();
  const [definition] = await integration.definitions(request, agent);
  expect(integration.ownsName(request, definition.name)).toBe(true);
  expect(integration.execution(req(), agent.id, [definition.name])).toEqual([]);
  expect(integration.execution(request, 'agent_other', [definition.name])).toEqual([]);
  expect(integration.execution(request, agent.id, ['rate_builtin_arbitrary_shell'])).toEqual([]);
});

test('ordinary chat exposes the ready curated plugins and delivers private files without a stored agent', async () => {
  const setup = fixture();
  const request = req();
  const chat = { id: 'ephemeral', tools: [] } as Agent;
  setup.revoke();
  const definitions = await setup.integration.definitions(request, chat);
  expect(definitions.map((tool) => tool.name).sort()).toEqual(
    catalog
      .map((tool) =>
        `rate_builtin_${tool.ref.resourceId}_${tool.ref.operation}`.replace(/[^A-Za-z0-9_]/g, '_'),
      )
      .sort(),
  );
  const definition = definitions.find(
    (tool) => tool.name === 'rate_builtin_documents_word_generate',
  )!;
  const [tool] = setup.integration.execution(request, chat.id, [definition.name]);
  await tool.invoke(
    {
      type: 'tool_call',
      id: 'chat-file',
      name: tool.name,
      args: { ...payload, delivery: 'final' },
    },
    { metadata: { thread_id: conversationId, run_id: messageId } },
  );
  const files: Promise<unknown>[] = [];
  const emit = jest.fn();
  await collectArtifactAttachments(
    request,
    'chat-file',
    { thread_id: conversationId, run_id: messageId },
    files,
    emit,
  );
  expect(emit).toHaveBeenCalledTimes(1);
  expect(await files[0]).toMatchObject({ conversationId, messageId, toolCallId: 'chat-file' });
  expect(setup.integration.execution(req(), chat.id, [definition.name])).toEqual([]);
});

test('intermediate files are usable receipts but only explicitly final products become attachments', async () => {
  const setup = fixture();
  const request = req();
  const definitions = await setup.integration.definitions(request, setup.agent);
  const definition = definitions.find(
    (tool) => tool.name === 'rate_builtin_documents_word_generate',
  )!;
  expect(definition.parameters.required).toContain('delivery');
  const [tool] = setup.integration.execution(request, setup.agent.id, [definition.name]);
  const files: Promise<unknown>[] = [];
  const emit = jest.fn();
  const config = { metadata: { thread_id: conversationId, run_id: messageId } };
  for (const [id, filename, delivery] of [
    ['probe-1', 'test.docx', 'intermediate'],
    ['probe-2', 'test2.docx', 'intermediate'],
    ['report', '正式报告.docx', 'final'],
    ['user-named-test', 'test3.docx', 'final'],
  ]) {
    const result = await tool.invoke(
      { type: 'tool_call', id, name: tool.name, args: { ...payload, filename, delivery } },
      config,
    );
    const output = JSON.parse(result.content as string);
    expect(output.delivery).toBe(delivery);
    await collectArtifactAttachments(request, id, config.metadata, files, emit);
  }
  expect(setup.execute).toHaveBeenCalledTimes(4);
  for (const call of setup.execute.mock.calls)
    expect(call[2].inputs).not.toHaveProperty('delivery');
  expect((await Promise.all(files)).map((file) => (file as { filename: string }).filename)).toEqual(
    ['正式报告.docx', 'test3.docx'],
  );
  expect(emit).toHaveBeenCalledTimes(2);
});

test('native file generation must choose a delivery purpose before executing', async () => {
  const setup = fixture();
  const request = req();
  const [definition] = await setup.integration.definitions(request, setup.agent);
  const [tool] = setup.integration.execution(request, setup.agent.id, [definition.name]);
  await expect(
    tool.invoke(
      { type: 'tool_call', id: 'missing-purpose', name: tool.name, args: payload },
      { metadata: { thread_id: conversationId, run_id: messageId } },
    ),
  ).rejects.toThrow('delivery');
  expect(setup.execute).not.toHaveBeenCalled();
});

test.each(['permission', 'user', 'tenant'] as const)(
  'ordinary chat rechecks execution after a %s change',
  async (change) => {
    const setup = fixture();
    const request = req();
    const chat = { id: 'ephemeral', tools: [] } as Agent;
    const [definition] = await setup.integration.definitions(request, chat);
    const [tool] = setup.integration.execution(request, chat.id, [definition.name]);
    if (change === 'permission') setup.revokeExecution();
    else if (change === 'user') request.user!.id = 'another-user';
    else request.user!.tenantId = 'another-tenant';
    await expect(
      tool.invoke(
        {
          type: 'tool_call',
          id: 'chat-revoked',
          name: tool.name,
          args: { ...payload, delivery: 'final' },
        },
        { metadata: { thread_id: conversationId, run_id: messageId } },
      ),
    ).rejects.toThrow(
      change === 'permission' ? 'WORKFLOW_CODE_FORBIDDEN' : 'AGENT_BUILTIN_FORBIDDEN',
    );
    expect(setup.execute).not.toHaveBeenCalled();
  },
);

test('ordinary chat omits unavailable plugins and unauthenticated definitions', async () => {
  const chat = { id: 'ephemeral', tools: [] } as Agent;
  const setup = fixture({ ready: false });
  expect(await setup.integration.definitions(req(), chat)).toEqual([]);
  const anonymous = req();
  delete anonymous.user;
  expect(await fixture().integration.definitions(anonymous, chat)).toEqual([]);
});

test('native tool binds private attachments to the exact chat turn and audits only actual dispatch', async () => {
  const { integration, agent, execute } = fixture();
  const request = req();
  startExecutionTrace(request.body);
  const [definition] = await integration.definitions(request, agent);
  const [tool] = integration.execution(request, agent.id, [definition.name]);
  const call = {
    type: 'tool_call' as const,
    id: 'call_fixture',
    name: tool.name,
    args: { ...payload, delivery: 'final' },
  };
  const config = { metadata: { thread_id: conversationId, run_id: messageId } };
  auditTool(request.body, {
    toolCallId: call.id,
    name: tool.name,
    status: 'RUNNING',
    summary: '开始执行',
  });
  await tool.invoke(call, config);
  await tool.invoke(call, config);
  auditTool(request.body, {
    toolCallId: call.id,
    name: tool.name,
    status: 'SUCCESS_WITH_DATA',
    summary: '已完成',
    executed: true,
  });
  const events = executionTrace(request.body)?.events.filter((event) => event.type === 'TOOL');
  expect(events).toHaveLength(1);
  expect(events![0].title).toBe(selected.name);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][2]).toMatchObject({
    identity: { tenantId: 'fixture-tenant', userId: 'fixture-user', conversationId, messageId },
    inputs: payload,
  });
  const files: Promise<unknown>[] = [];
  const emit = jest.fn();
  await collectArtifactAttachments(
    request,
    call.id,
    { thread_id: randomUUID(), run_id: messageId },
    files,
    emit,
  );
  expect(emit).not.toHaveBeenCalled();
  await collectArtifactAttachments(request, call.id, config.metadata, files, emit);
  expect(emit).toHaveBeenCalledTimes(1);
  expect(await files[0]).toMatchObject({ conversationId, messageId, toolCallId: call.id });
  expect(executionTrace(request.body)?.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        phase: 'BUILTIN_EXECUTION',
        status: 'SUCCESS_WITH_DATA',
        executed: true,
      }),
    ]),
  );
  await expect(
    tool.invoke({ ...call, args: { ...payload, delivery: 'final', title: 'changed' } }, config),
  ).rejects.toThrow('AGENT_BUILTIN_CALL_REUSED');
});

test.each(['revoke', 'deselect'] as const)(
  'dispatch rechecks current agent access and selection after %s',
  async (change) => {
    const setup = fixture();
    const request = req();
    const [definition] = await setup.integration.definitions(request, setup.agent);
    const [tool] = setup.integration.execution(request, setup.agent.id, [definition.name]);
    setup[change]();
    await expect(
      tool.invoke(
        {
          type: 'tool_call',
          id: 'call_revoked',
          name: tool.name,
          args: { ...payload, delivery: 'final' },
        },
        { metadata: { thread_id: conversationId, run_id: messageId } },
      ),
    ).rejects.toThrow(change === 'revoke' ? 'AGENT_BUILTIN_FORBIDDEN' : 'AGENT_BUILTIN_REVOKED');
    expect(setup.execute).not.toHaveBeenCalled();
  },
);

test('foreign tenant cannot load native plugin definitions', async () => {
  const { integration, agent } = fixture();
  const foreign = req();
  foreign.user!.tenantId = 'another-tenant';
  await expect(integration.definitions(foreign, agent)).rejects.toThrow('AGENT_BUILTIN_FORBIDDEN');
});
