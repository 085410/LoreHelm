jest.mock('@langchain/mistralai', () => ({}));

import { createMCPToolKey } from '@lorehelm/data-provider';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
  CapabilityRuntimePlan,
  CapabilityToolAccessDecision,
} from '../../src/businessSkills/runtime/capabilities';
import { sourceAvailability, sourceReference } from '../../src/agents/availability';
import { businessTaskContinuation } from '../../src/agents/modelResponse';
import { initializeTaskCoverage, taskCoverage } from '../../src/agents/coverage';
import { resultDelivery, takeDeliveryPrefix } from '../../src/agents/delivery';
import { startExecutionTrace, executionTrace } from '../../src/agents/audit';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';
import { deliveryError } from '../../src/agents/recovery';

const query = '武汉和长沙最近一周的空气质量你分析下';
const wrap = (payload: object): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(payload) }],
});
const daily = (days = ['2026-10-05', '2026-10-06', '2026-10-07']) =>
  wrap({
    status: 'success',
    data: {
      target: { canonical_name: '武汉', target_type: 'city_summary' },
      granularity: 'day',
      partial: false,
      observations: days.map((day) => ({
        target_name: '武汉',
        observed_at: `${day}T00:00:00`,
        AQI: 59,
      })),
    },
  });

function decisions(): CapabilityToolAccessDecision[] {
  return ['hn', 'hb'].map((serverName) => ({
    providerKind: 'MCP_SERVER',
    providerId: serverName,
    serverName,
    serverDisplayName: `${serverName} 大气`,
    capabilityKey: 'combined',
    toolName: 'query_air',
    mappingMatched: true,
    assistantAllowed: true,
    serverAuthorized: true,
    toolAuthorized: true,
    userEnabled: true,
    lifecycleAllowed: true,
    effective: true,
  }));
}
function sources() {
  const plan: CapabilityRuntimePlan = {
    status: 'RESOLVED',
    effectiveToolKeys: decisions().map((decision) =>
      createMCPToolKey(decision.toolName, decision.serverName!),
    ),
    coverage: [{ requirement: { key: 'combined' }, toolKeys: [], missingQualifiers: [] }],
    missingRequirements: [],
    resolvedScopes: [],
    diagnostics: {
      scopeCandidateCount: 1,
      resolvedScopeCount: 1,
      mappingRejectedCounts: {},
      missingRequirementReasons: [],
      toolAccessDecisions: decisions(),
    },
  };
  return sourceAvailability(plan);
}
function scopeFor(text = query) {
  const scope = {};
  seriesRequest(scope).query = text;
  startExecutionTrace(scope);
  initializeTaskCoverage(scope, text, 'FETCH_REQUIRED', 'WORKFLOW');
  return scope;
}
function call(
  scope: object,
  server: string,
  id: string,
  result: CallToolResult,
  args: object = {},
) {
  return invokeGuardedTool({
    scope,
    key: JSON.stringify([server, 'query_air']),
    source: server,
    toolCallId: id,
    args: { ...args },
    contract: { name: 'query_air', inputSchema: {} },
    invoke: async () => result,
  });
}

test('one capability with two Servers exposes distinct source filters and unchanged permissions', () => {
  expect(sources()).toEqual(
    ['hn', 'hb'].map((server) => ({
      sourceId: sourceReference(`MCP_SERVER:${server}`),
      displayName: `${server} 大气`,
      status: 'AVAILABLE',
      executableToolCount: 1,
      toolKeys: [createMCPToolKey('query_air', server)],
      capabilityKeys: ['combined'],
    })),
  );
});

test.each(['protocol', 'transport'] as const)(
  '%s failure does not block the independent Hubei call or create a window-limit notice',
  async (kind) => {
    const scope = scopeFor('查询武汉市和长沙市2026-10-05到2026-10-07的逐日AQI趋势');
    const failing =
      kind === 'protocol'
        ? call(scope, 'hn', 'failed', {
            isError: true,
            content: [{ type: 'text', text: '上游错误' }],
          })
        : invokeGuardedTool({
            scope,
            key: JSON.stringify(['hn', 'query_air']),
            source: 'hn',
            toolCallId: 'failed',
            args: {},
            invoke: async () => {
              throw new Error('ECONNRESET private-request');
            },
          });
    const results = await Promise.all([failing, call(scope, 'hb', 'success', daily())]);
    expect(results[0].isError).toBe(true);
    expect(results[1].isError).not.toBe(true);
    expect(deliveryError(scope)).toBeUndefined();
    expect(takeDeliveryPrefix(scope)).toBe('');
    expect(resultDelivery(scope)).toMatchObject({
      status: 'PARTIAL',
      taskCoverage: {
        targets: [
          { target: '武汉市', status: 'COVERED' },
          { target: '长沙市', status: 'MISSING' },
        ],
      },
    });
    expect(resultDelivery(scope).windowNotice).toBeUndefined();
    expect(
      executionTrace(scope)
        ?.events.filter((event) => event.type === 'TOOL')
        .map((event) => event.status),
    ).toEqual(['FAILED', 'SUCCESS_WITH_DATA']);
  },
);

test('clarification is not successful data; parameter correction can complete without a sticky failure', async () => {
  const scope = scopeFor('查询武汉市2026-10-05到2026-10-07的逐日AQI趋势');
  await call(
    scope,
    'hb',
    'clarify',
    wrap({ status: 'needs_clarification', data: null, reason_codes: ['time_unrecognized'] }),
    { time_expression: '最近7天' },
  );
  expect(seriesRequest(scope).usefulResults).toBe(0);
  expect(resultDelivery(scope).status).toBe('PARTIAL');
  expect(executionTrace(scope)?.events.find((event) => event.id === 'tool:clarify')?.status).toBe(
    'UNVERIFIED',
  );
  await call(scope, 'hb', 'corrected', daily(), { time_expression: '2026-10-05至2026-10-07' });
  expect(resultDelivery(scope).status).toBe('COMPLETE');
  expect(taskCoverage(scope).status).toBe('FULL');
  expect(resultDelivery(scope).windowNotice).toBeUndefined();
  expect(takeDeliveryPrefix(scope)).toBe('');
});

test('three differing argument attempts are passed to the upstream and remain isolated from other sources', async () => {
  const scope = {};
  const seen: number[] = [];
  for (let value = 0; value < 3; value++)
    await invokeGuardedTool({
      scope,
      key: JSON.stringify(['hn', 'query_air']),
      toolCallId: `attempt-${value}`,
      args: { value },
      invoke: async (args) => {
        seen.push(Number(args.value));
        return wrap({ status: 'failed', data: null, reason_codes: ['UPSTREAM_ERROR'] });
      },
    });
  expect(seen).toEqual([0, 1, 2]);
  await call(scope, 'hb', 'independent', daily());
  expect(resultDelivery(scope).status).toBe('PARTIAL');
  expect(deliveryError(scope)).toBeUndefined();
});

test('a premature finish after a failed Hunan call gets one bounded reminder to consider Hubei for missing targets', async () => {
  const scope = scopeFor();
  await call(
    scope,
    'hn',
    'failed',
    wrap({ status: 'failed', data: null, reason_codes: ['UPSTREAM_ERROR'] }),
  );
  expect(taskCoverage(scope).targets.map((target) => target.target)).toEqual(['武汉', '长沙']);
  const continueTask = businessTaskContinuation(scope, sources());
  const instruction = continueTask();
  expect(instruction).toContain(sourceReference('MCP_SERVER:hb'));
  expect(instruction).not.toContain(sourceReference('MCP_SERVER:hn'));
  expect(instruction).toContain('missingTargets');
  expect(continueTask()).toBeUndefined();
});

test('successful independent results prevent another fetch just to manufacture relative-time verification', async () => {
  const scope = scopeFor('查询武汉市最近一周逐日AQI趋势');
  await call(scope, 'hb', 'success', daily());
  expect(taskCoverage(scope).status).toBe('UNVERIFIED');
  expect(businessTaskContinuation(scope, sources())()).toBeUndefined();
});

test('an observation envelope with a missing day cannot prove the full series despite partial=false', async () => {
  const scope = scopeFor('查询武汉市2026-10-05到2026-10-07的逐日AQI趋势');
  await call(scope, 'hb', 'gap', daily(['2026-10-05', '2026-10-07']));
  expect(taskCoverage(scope).status).toBe('UNVERIFIED');
});
