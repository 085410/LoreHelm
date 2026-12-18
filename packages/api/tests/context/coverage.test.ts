jest.mock('@langchain/mistralai', () => ({}));

import {
  initializeTaskCoverage as initializeCoverage,
  recordTaskEvidence,
  taskCoverage,
  taskCoverageInstruction,
} from '../../src/agents/coverage';
import type { TaskEvidence } from '../../src/agents/coverage';
import { recordResultPolicy, resultDelivery } from '../../src/agents/delivery';
import { finalizeDelivery } from '../../src/agents/finalization';
import {
  parseBusinessSkillTask,
  renderBusinessSkillTask,
} from '../../src/businessSkills/runtime/continuation';

const initializeTaskCoverage = (
  scope: object,
  query: string,
  mode?: 'FETCH_REQUIRED' | 'USER_PROVIDED' | 'METHOD_ONLY',
): void => initializeCoverage(scope, query, mode ?? 'FETCH_REQUIRED', 'WORKFLOW');

const query = '查询武汉市和长沙市2026-09-28的逐日AQI趋势';
const evidence = {
  entity: { name: '长沙市', level: 'city' },
  metrics: ['AQI'],
  granularity: 'day',
  timeRange: { start: '2026-09-28', end: '2026-09-28' },
  recordCount: 1,
  validValueCount: 1,
  coverage: 'FULL',
};
function record(
  scope: object,
  metadata: object = evidence,
  flags: Partial<Pick<TaskEvidence, 'successful' | 'contractVerified'>> = {},
) {
  recordTaskEvidence({
    scope,
    toolCallId: 'call',
    sourceId: 'source',
    successful: true,
    contractVerified: true,
    texts: [JSON.stringify({ metadata })],
    ...flags,
  });
}

test('empty policies/evidence never complete a factual task and one city leaves the other missing', () => {
  const scope = {};
  initializeTaskCoverage(scope, query, 'FETCH_REQUIRED');
  expect(taskCoverage(scope).status).toBe('MISSING');
  record(scope);
  expect(taskCoverage(scope)).toMatchObject({
    status: 'PARTIAL',
    targets: [
      { target: '武汉市', status: 'MISSING' },
      { target: '长沙市', status: 'COVERED' },
    ],
  });
  expect(taskCoverageInstruction(scope)).toContain('武汉市');
});

test.each([
  [{ ...evidence, entity: { name: '长沙市', level: 'station' } }, {}],
  [{ ...evidence, granularity: 'month' }, {}],
  [{ ...evidence, metrics: ['PM10'] }, {}],
  [{ ...evidence, timeRange: { start: '2026-09-27', end: '2026-09-27' } }, {}],
  [evidence, { contractVerified: false }],
])(
  'station, metric, granularity, time or unverified-contract mismatches cannot complete a city task',
  (metadata, flags) => {
    const scope = {};
    initializeTaskCoverage(scope, '查询长沙市2026-09-28的逐日AQI趋势', 'FETCH_REQUIRED');
    record(scope, metadata, flags);
    expect(taskCoverage(scope).status).toBe('UNVERIFIED');
  },
);

test('legitimate no events remains distinct from failed calls', () => {
  const success = {};
  initializeTaskCoverage(success, '查询长沙市2026-09-28的高值热点事件', 'FETCH_REQUIRED');
  record(success, { ...evidence, recordCount: 0, validValueCount: 0, noEvents: true });
  expect(taskCoverage(success).status).toBe('FULL');
  const failure = {};
  initializeTaskCoverage(failure, '查询长沙市2026-09-28的高值热点事件', 'FETCH_REQUIRED');
  record(failure, { ...evidence, noEvents: true }, { successful: false });
  expect(taskCoverage(failure)).toMatchObject({
    status: 'MISSING',
    targets: [{ reason: 'TOOL_CALL_FAILED' }],
  });
});

test('unresolved relative time and raw rows without valid observations are not verified coverage', () => {
  const relative = {};
  initializeTaskCoverage(relative, '查询长沙市昨天逐日AQI趋势', 'FETCH_REQUIRED');
  record(relative);
  expect(taskCoverage(relative).status).toBe('UNVERIFIED');
  const nullRows = {};
  initializeTaskCoverage(nullRows, '查询长沙市2026-09-28逐日AQI趋势', 'FETCH_REQUIRED');
  record(nullRows, { ...evidence, validValueCount: 0 });
  expect(taskCoverage(nullRows).status).toBe('UNVERIFIED');
});

test('user material and methods do not require a tool ledger', () => {
  const scope = {};
  initializeTaskCoverage(scope, query, 'USER_PROVIDED');
  expect(taskCoverage(scope).status).toBe('NOT_APPLICABLE');
});

test('a sequence with 66 rows and only 65 valid observations is not fully verified', () => {
  const scope = {};
  initializeTaskCoverage(scope, '查询长沙市2026-09-26到2026-09-28逐小时AQI趋势', 'FETCH_REQUIRED');
  record(scope, {
    ...evidence,
    granularity: 'hour',
    timeRange: { start: '2026-09-26', end: '2026-09-28' },
    recordCount: 66,
    validValueCount: 65,
  });
  expect(taskCoverage(scope).status).toBe('UNVERIFIED');
});

test.each([{ type: 'object' }, undefined])(
  'admitted FULL results retain partial task coverage with optional outputSchema through saved parsing',
  (outputSchema) => {
    const scope = {};
    initializeTaskCoverage(scope, query, 'FETCH_REQUIRED');
    recordResultPolicy({
      scope,
      key: 'authorized-fixture',
      toolCallId: 'raw-call',
      state: 'FULL',
      recordCount: 1,
      contract: { name: 'city_daily', inputSchema: {}, ...(outputSchema ? { outputSchema } : {}) },
      rawResult: { content: [{ type: 'text', text: JSON.stringify({ metadata: evidence }) }] },
      result: { content: [{ type: 'text', text: 'admitted compact result' }] },
    });
    const delivery = resultDelivery(scope);
    expect(delivery.status).toBe('COMPLETE');
    expect(delivery.taskCoverage?.status).toBe('PARTIAL');
    const restored = parseBusinessSkillTask(
      renderBusinessSkillTask({
        rootTask: query,
        startedAt: '2026-09-29T00:00:00Z',
        timeZone: 'Asia/Shanghai',
        refinements: [],
        delivery,
      }),
    );
    expect(restored?.delivery?.taskCoverage).toEqual(delivery.taskCoverage);
    expect(restored?.delivery?.taskCoverage?.observations).toEqual([
      { toolCallId: 'raw-call', recordCount: 1, validValueCount: 1, successful: true },
    ]);
  },
);

test('third-party result without verification metadata is delivered normally with internal diagnostics', () => {
  const scope = {};
  initializeTaskCoverage(scope, '查询长沙市2026-09-28逐日AQI趋势', 'FETCH_REQUIRED');
  recordResultPolicy({
    scope,
    key: 'authorized-text-tool',
    state: 'FULL',
    contract: { name: 'city_daily_text', inputSchema: {} },
    result: { content: [{ type: 'text', text: '长沙空气质量数据已返回。' }] },
  });
  expect(resultDelivery(scope)).toMatchObject({
    status: 'COMPLETE',
    taskCoverage: {
      status: 'UNVERIFIED',
      targets: [{ target: '长沙市', reason: 'RESULT_STRUCTURE_UNVERIFIED' }],
    },
  });
  const answer = '长沙空气质量数据已返回，可基于本次结果继续分析。';
  const finalized = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: answer }],
    finishReason: 'stop',
  });
  expect(finalized.completion).toEqual([{ type: 'text', text: answer }]);
  expect(finalized.delivery.status).toBe('COMPLETE');
  expect(finalized.failure).toBeUndefined();
  expect(taskCoverageInstruction(scope)).toContain('not add a task-verification section or footer');
  expect(taskCoverageInstruction(scope)).toContain(
    'Missing verification metadata does not prove a failed query',
  );
});
