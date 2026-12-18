/* global jest, afterEach, test, expect */
const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const zh = require('../../src/locales/zh-Hans/translation.json');
jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key, options = {}) =>
      Object.entries(options).reduce(
        (text, [name, value]) => text.replaceAll(`{{${name}}}`, value),
        require('../../src/locales/zh-Hans/translation.json')[key] ??
          require('../../src/locales/en/translation.json')[key] ??
          key,
      ),
}));
jest.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
const { default: Audit } = require('../../src/components/Chat/Messages/Content/ExecutionDetails');
const { aggregateAudit, callStatus } = require('../../src/components/Chat/Messages/Content/audit');
const { createMCPToolKey } = require('@lorehelm/data-provider');
const key = createMCPToolKey('observations', 'fixture');
const item = (id, type, status, extra = {}) => ({
  id: String(id),
  sequence: Number(id),
  type,
  status,
  title: type,
  timestamp: '2026-09-30T04:00:00Z',
  durationMs: 32,
  shortSummary: '实际事件摘要',
  responsibilityHint: 'UNKNOWN',
  entities: [],
  facts: [],
  ...extra,
});
const trace = (events) => ({
  version: 1,
  runId: 'run',
  requestId: 'request',
  messageId: 'response',
  startedAt: '2026-09-30T04:00:00Z',
  revision: 4,
  truncated: false,
  status: 'COMPLETED',
  events,
});
const tool = (id, status, extra = {}) =>
  item(id, 'TOOL', status, {
    title: 'observations',
    toolName: 'observations',
    toolCallId: `call-${id}`,
    serverId: 'fixture',
    executed: status !== 'BLOCKED',
    ...extra,
  });
const show = (events, extra = {}) => {
  const result = render(
    <Audit trace={trace(events)} isSubmitting={false} toolCallCount={0} {...extra} />,
  );
  fireEvent.click(screen.getByRole('button', { name: /执行链路审计/ }));
  return result;
};
const assertNoTechnicalTrace = (container) =>
  expect(container.querySelector('[data-audit-advanced]')).toBeNull();
afterEach(cleanup);

test('a stopped empty response is displayed as cancelled and incomplete rather than generated', () => {
  const view = show([
    item(1, 'FINAL', 'PARTIAL', { facts: [{ key: 'deliveryStatus', value: 'CANCELLED' }] }),
  ]);
  expect(view.container.textContent).toContain(
    `${zh.com_ui_cancelled} · ${zh.com_ui_audit_answer_incomplete}`,
  );
  expect(view.container.textContent).not.toContain(zh.com_ui_audit_answer_generated);
});

test('provider native search progress is visible without adding model rounds or MCP calls', () => {
  const events = [
    item(1, 'MODEL', 'RUNNING', { id: 'model:one' }),
    item(2, 'MODEL', 'RUNNING', {
      id: 'native-search:one',
      shortSummary: '服务商正在执行原生联网搜索，尚未返回最终答案',
      facts: [
        { key: 'nativeSearchProtocol', value: 'responses' },
        { key: 'nativeSearchPhase', value: 'SEARCHING' },
      ],
    }),
  ];
  const view = show(events, { isSubmitting: true });
  const native = view.container.querySelector('[data-audit-native-search]');
  expect(native.textContent).toContain('服务商正在执行原生联网搜索');
  expect(view.container.querySelectorAll('[data-audit-model]')).toHaveLength(1);
  expect(view.container.querySelectorAll('[data-audit-call-group]')).toHaveLength(0);
  expect(aggregateAudit(trace(events)).tools).toHaveLength(0);
});

test('audit opens immediately while waiting and stays open when the first trace arrives', () => {
  const view = render(<Audit isSubmitting toolCallCount={0} />);
  const button = screen.getByRole('button', { name: /执行链路审计/ });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(view.container.textContent).toContain('Waiting for execution details');
  view.rerender(
    <Audit
      trace={{ ...trace([item(1, 'REQUEST', 'RUNNING')]), status: 'RUNNING' }}
      isSubmitting
      toolCallCount={0}
    />,
  );
  expect(screen.getByRole('button', { name: /执行链路审计/ })).toBe(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
});

test('collapsed audit never reads response snapshots; expanded audit retains redaction', () => {
  let reads = 0;
  const row = tool(1, 'SUCCESS_WITH_DATA');
  Object.defineProperty(row, 'toolExecution', {
    enumerable: true,
    get() {
      reads++;
      return { upstream: { text: '{"apiKey":"fixture-secret","records":[1]}', complete: true } };
    },
  });
  const view = render(<Audit trace={trace([row])} isSubmitting={false} toolCallCount={1} />);
  expect(reads).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: /执行链路审计/ }));
  expect(reads).toBeGreaterThan(0);
  expect(view.container.textContent).not.toContain('fixture-secret');
});

test('two skills with identically keyed Hunan scenes retain separate capability and multi-server routes', () => {
  const events = [
    item(1, 'SKILL', 'DISCOVERED', {
      entities: [
        { kind: 'SKILL', id: 'a', name: '数据获取', role: 'PRIMARY' },
        { kind: 'SKILL', id: 'b', name: '高值分析', role: 'SUPPORT' },
      ],
    }),
    item(2, 'SCENE', 'DISCOVERED', {
      entities: [
        { kind: 'SCENE', id: 'hunan', name: '湖南', parentId: 'a' },
        { kind: 'CAPABILITY', id: 'air', name: 'air', parentId: 'hunan' },
      ],
    }),
    item(3, 'SCENE', 'DISCOVERED', {
      entities: [
        { kind: 'SCENE', id: 'hunan', name: '湖南', parentId: 'b' },
        { kind: 'CAPABILITY', id: 'weather', name: 'weather', parentId: 'hunan' },
      ],
    }),
    item(4, 'CANDIDATES', 'DISCOVERED', {
      entities: [
        { kind: 'CAPABILITY', id: 'air', name: '空气质量能力' },
        { kind: 'CAPABILITY', id: 'weather', name: '气象能力' },
      ],
    }),
    item(5, 'SERVER', 'DISCOVERED', {
      entities: [
        { kind: 'SERVER', id: 'air-server', name: '空气质量数据源', parentId: 'air' },
        { kind: 'SERVER', id: 'fixture', name: '气象数据源', parentId: 'weather' },
        { kind: 'SERVER', id: 'weather-two', name: '第二气象源', parentId: 'weather' },
      ],
    }),
  ];
  const view = aggregateAudit(trace(events));
  expect(view.routes[0].scenes[0].capabilities.map((x) => x.id)).toEqual(['air']);
  expect(view.routes[1].scenes[0].capabilities.map((x) => x.id)).toEqual(['weather']);
  const { container } = show(events);
  expect(container.querySelector('[data-audit-route="a"]').textContent).toMatch(
    /数据获取.*湖南.*空气质量能力.*空气质量数据源/,
  );
  expect(container.querySelector('[data-audit-route="a"]').textContent).not.toMatch(/气象能力/);
  expect(container.querySelector('[data-audit-route="b"]').textContent).toMatch(
    /高值分析.*湖南.*气象能力.*气象数据源.*第二气象源/,
  );
});
test('one skill supports multiple resources and unrecorded route links are not guessed', () => {
  const view = aggregateAudit(
    trace([
      item(1, 'SKILL', 'DISCOVERED', { entities: [{ kind: 'SKILL', id: 'a', name: '数据获取' }] }),
      item(2, 'SCENE', 'DISCOVERED', {
        entities: [
          { kind: 'SCENE', id: 'hunan', name: '湖南', parentId: 'a' },
          { kind: 'SCENE', id: 'hubei', name: '湖北', parentId: 'a' },
        ],
      }),
      item(3, 'CANDIDATES', 'DISCOVERED', {
        entities: [{ kind: 'CAPABILITY', id: 'unlinked', name: '未记录关联的能力' }],
      }),
    ]),
  );
  expect(view.routes[0].scenes).toHaveLength(2);
  expect(view.unlinkedCapabilities).toHaveLength(1);
  expect(view.routes[0].scenes.flatMap((branch) => branch.capabilities)).toHaveLength(0);
});
test('multiple searches aggregate to one default discovery group; discovery is distinct from execution', () => {
  const search = (id) =>
    item(id, 'SEARCH', 'DISCOVERED', {
      facts: [{ key: 'query', value: '观测数据' }],
      entities: [{ kind: 'TOOL', id: key, name: 'observations' }],
    });
  const { container } = show([search(1), search(2), search(3)]);
  expect(container.querySelectorAll('[data-audit-discovery]')).toHaveLength(1);
  expect(screen.getByText('工具发现 · 3 次')).toBeTruthy();
  fireEvent.click(container.querySelector('[data-audit-discovery] > summary'));
  expect(screen.getAllByText(/仅发现，未调用/)).toHaveLength(3);
  expect(container.querySelectorAll('[data-audit-tool]')).toHaveLength(0);
});
test('same tool called twice with different parameters retains two executions and visible parameters', () => {
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      facts: [
        { key: 'input.stationCode', value: '57687' },
        { key: 'input.rows', value: 5000 },
      ],
    }),
    tool(2, 'SUCCESS_WITH_DATA', { facts: [{ key: 'input.stationCode', value: '57679' }] }),
  ]);
  expect(container.querySelectorAll('[data-audit-tool]')).toHaveLength(2);
  expect(screen.getByText('#1 observations')).toBeTruthy();
  expect(screen.getByText('#2 observations')).toBeTruthy();
  expect(screen.getAllByText('57687').length).toBeGreaterThan(0);
  expect(screen.getAllByText('57679').length).toBeGreaterThan(0);
  expect(container.querySelector('[data-audit-tool="call-1"] > summary').textContent).toContain(
    'rows=5000',
  );
});
test.each([
  ['SUCCESS_WITH_DATA', '成功有返回', 'border-emerald-500/40'],
  ['SUCCESS_NO_DATA', '成功无数据', 'border-amber-500/50'],
  ['FAILED', '失败', 'border-red-500/45'],
  ['BLOCKED', '未执行 · 阻断', 'border-red-500/45'],
])('%s retains explicit call status and narrow color accent', (status, label, color) => {
  const { container } = show([tool(1, status)]);
  const row = container.querySelector('[data-audit-tool]');
  expect(row.classList.contains(color)).toBe(true);
  expect(row.className).not.toMatch(/bg-(blue|green|emerald|amber|red)/);
  expect(row.querySelector('summary').textContent).toContain(label);
  if (status === 'BLOCKED') expect(screen.queryByText('#1 observations')).toBeNull();
});
test('successful upstream plus local unverified result remains successful with a separate pending check', () => {
  const events = [
    tool(1, 'SUCCESS_WITH_DATA', { facts: [{ key: 'upstreamRecordCount', value: 24 }] }),
    item(2, 'NORMALIZATION', 'UNVERIFIED', {
      toolCallId: 'call-1',
      parentId: 'tool:call-1',
      facts: [{ key: 'admission', value: 'FULL' }],
    }),
    item(3, 'VERIFICATION', 'UNVERIFIED', {
      facts: [{ key: 'target.57687', value: 'UNVERIFIED · RESULT_STRUCTURE_UNVERIFIED' }],
    }),
  ];
  const { container } = show(events);
  const row = container.querySelector('[data-audit-tool]');
  expect(row.classList.contains('border-emerald-500/40')).toBe(true);
  expect(row.querySelector('summary').textContent).toContain('成功有返回 · 24 条');
  expect(row.querySelector('summary').textContent).not.toContain('技术处理已完成');
  expect(screen.queryByText('失败')).toBeNull();
});
test('unknown object identity is never interpreted as upstream failure; processing failures stay separate', () => {
  const t = {
    event: tool(1, 'UNVERIFIED', {
      facts: [
        { key: 'upstreamRecordCount', value: 25 },
        { key: 'upstreamIsError', value: false },
      ],
    }),
  };
  expect(callStatus(t)).toBe('SUCCESS_WITH_DATA');
  const { container } = show([
    t.event,
    item(2, 'NORMALIZATION', 'FAILED', {
      toolCallId: 'call-1',
      responsibilityHint: 'LOREHELM_RUNTIME',
    }),
  ]);
  expect(container.querySelector('[data-audit-tool] > summary').textContent).toContain(
    '成功有返回',
  );
  expect(container.querySelector('[data-audit-tool] > summary').textContent).toContain('处理失败');
});
test('empty target is readable and verification appears once', () => {
  const { container } = show([
    item(1, 'VERIFICATION', 'UNVERIFIED', {
      facts: [{ key: 'target.', value: 'UNVERIFIED · ENTITY_UNRESOLVED' }],
    }),
  ]);
  expect(container.querySelectorAll('[data-audit-verification]')).toHaveLength(0);
  expect(screen.queryByText('未识别目标')).toBeNull();
  assertNoTechnicalTrace(container);
  expect(aggregateAudit(trace([item(1, 'VERIFICATION', 'UNVERIFIED')])).trace.events).toHaveLength(
    1,
  );
});
test('technical events remain in trace data without a technical UI entry', () => {
  const events = [
    tool(1, 'SUCCESS_WITH_DATA'),
    item(2, 'NORMALIZATION', 'SUCCESS_WITH_DATA', {
      title: '结果规范化 / 准入',
      toolCallId: 'call-1',
    }),
    item(3, 'MODEL', 'DISCOVERED', { title: 'Skill 指令装配' }),
    item(4, 'FINAL', 'SUCCESS_WITH_DATA', { title: '最终回答与交付' }),
  ];
  const { container } = show(events);
  expect(screen.queryByText('结果规范化 / 准入')).toBeNull();
  expect(screen.queryByText('Skill 指令装配')).toBeNull();
  expect(screen.queryByText('最终回答与交付')).toBeNull();
  assertNoTechnicalTrace(container);
  expect(aggregateAudit(trace(events)).trace.events).toHaveLength(4);
});
test('tool purpose is omitted; credentials, URLs and private reasoning never enter either view', () => {
  const { container } = show(
    [
      tool(1, 'FAILED', {
        shortSummary: 'password=PRIVATE_VALUE http://10.0.0.1/private',
        facts: [
          { key: 'purpose', value: 'LONG_TOOL_PURPOSE' },
          { key: 'input.password', value: 'PRIVATE_VALUE' },
          { key: 'Authorization', value: 'PRIVATE_VALUE' },
          { key: 'reasoning', value: 'PRIVATE_COT' },
          { key: 'input.stationCode', value: '57687' },
        ],
      }),
    ],
    { children: <div>PRIVATE_COT</div> },
  );
  fireEvent.click(container.querySelector('[data-audit-tool] > summary'));
  assertNoTechnicalTrace(container);
  expect(container.textContent).not.toMatch(
    /PRIVATE_VALUE|PRIVATE_COT|http:\/\/|10\.0\.0\.1|LONG_TOOL_PURPOSE/,
  );
  expect(container.querySelectorAll('[data-audit-tool]')).toHaveLength(1);
});
test('missing scene has general scenario under its actual skill', () => {
  const { container } = show([
    item(1, 'SKILL', 'DISCOVERED', {
      entities: [{ kind: 'SKILL', id: 'a', name: '通用分析技能' }],
    }),
    item(2, 'SCENE', 'SKIPPED'),
  ]);
  expect(container.querySelector('[data-audit-route="a"]').textContent).toContain('通用场景执行');
});
test('model rounds use actual tool request and evidence records without invented thought', () => {
  const events = [
    item(1, 'MODEL', 'SUCCESS_WITH_DATA', {
      id: 'model:round-one',
      facts: [{ key: 'toolRequestCount', value: 1 }],
      shortSummary: '模型请求 1 次工具调用',
    }),
    tool(2, 'SUCCESS_WITH_DATA'),
    item(3, 'MODEL', 'SUCCESS_WITH_DATA', {
      entities: [{ kind: 'EVIDENCE', id: 'call-2', name: 'call-2' }],
    }),
    item(4, 'MODEL', 'SUCCESS_WITH_DATA', {
      id: 'model:round-two',
      facts: [{ key: 'toolRequestCount', value: 0 }],
      shortSummary: '模型已生成回答',
    }),
  ];
  const view = aggregateAudit(trace(events));
  expect(view.rounds).toHaveLength(2);
  expect(view.rounds[0].tools).toHaveLength(1);
  expect(view.rounds[1].evidence).toHaveLength(1);
  show(events);
  expect(screen.getAllByText(/模型思考 ·/)).toHaveLength(2);
  expect(screen.getByText(/第 1 轮/)).toBeTruthy();
  expect(screen.getAllByText('本轮模型未返回可展示的思考内容')).toHaveLength(2);
});
test('completed BSON-null trace survives remount with a compact collapsed entry', () => {
  const stored = trace([tool(1, 'SUCCESS_WITH_DATA', { serverName: null })]);
  const props = { trace: stored, isSubmitting: false, toolCallCount: 1 };
  const result = render(<Audit {...props} />);
  expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('#1 observations')).toBeNull();
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText('#1 observations')).toBeTruthy();
  result.unmount();
  render(<Audit {...props} trace={JSON.parse(JSON.stringify(stored))} />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText('#1 observations')).toBeTruthy();
});
test('ordinary no-tool response has no blank audit entry; pure answer trace remains readable', () => {
  const result = render(<Audit isSubmitting={false} toolCallCount={0} />);
  expect(result.container.textContent).toBe('');
  result.unmount();
  show([item(1, 'FINAL', 'SUCCESS_WITH_DATA')]);
  expect(screen.getByText('本轮没有记录实际工具调用')).toBeTruthy();
});
test('legacy historical tool records remain individual entries without fabricated success', () => {
  render(
    <Audit
      isSubmitting={false}
      toolCallCount={2}
      legacyCalls={[
        { id: 's', name: 'tool_search', hasOutput: true },
        { id: 't', name: key, hasOutput: true },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText(/#1 tool_search/)).toBeTruthy();
  expect(screen.getByText(/#2 observations/)).toBeTruthy();
  expect(screen.queryByText('成功有返回')).toBeNull();
});
test('all status translations remain available', () => {
  for (const status of [
    'success',
    'empty',
    'failed',
    'blocked',
    'discovered',
    'running',
    'skipped',
    'unverified',
    'partial',
  ])
    expect(zh[`com_ui_audit_${status}`]).toBeTruthy();
});

test('candidate rejection is a preflight availability check, not a call failure or blocked result', () => {
  const rejected = item(1, 'CANDIDATES', 'BLOCKED', {
    toolName: 'observations',
    title: 'observations',
    serverId: 'fixture',
    facts: [{ key: 'reason', value: 'FINGERPRINT_MISMATCH' }],
  });
  const events = [rejected, tool(2, 'SUCCESS_WITH_DATA')];
  const { container } = show(events);
  const row = container.querySelector('[data-audit-candidates]');
  expect(row.querySelector('summary').textContent).toContain('Tool availability checks');
  expect(row.textContent).toContain('confirmed binding');
  expect(row.textContent).toContain('未调用上游数据源');
  expect(row.textContent).not.toContain('结果被阻止');
  expect(container.querySelectorAll('[data-audit-tool]')).toHaveLength(1);
  expect(container.textContent).not.toContain('失败 / 阻止');
  expect(container.textContent).toContain('1 unavailable candidates');
  expect(container.textContent).toContain('1 有数据');
  const view = aggregateAudit(trace(events));
  expect(view.candidates).toHaveLength(1);
  expect(view.tools).toHaveLength(1);
  expect(view.candidates[0]).toMatchObject({
    type: 'CANDIDATES',
    status: 'BLOCKED',
    facts: rejected.facts,
  });
  assertNoTechnicalTrace(container);
});

test('upstream business failure is not mislabelled as a local parsing failure', () => {
  const { container } = show([
    tool(1, 'FAILED'),
    item(2, 'NORMALIZATION', 'FAILED', { toolCallId: 'call-1', responsibilityHint: 'UPSTREAM' }),
  ]);
  expect(container.querySelector('[data-audit-tool] > summary').textContent).toContain(
    '上游返回错误',
  );
  expect(screen.queryByText('处理失败')).toBeNull();
});

test('business failure and empty MCP successes produce accurate data totals', () => {
  const { container } = show([
    tool(1, 'FAILED', {
      shortSummary: '上游业务执行失败',
      facts: [
        { key: 'mcpStatus', value: 'SUCCESS' },
        { key: 'businessCode', value: 500 },
      ],
    }),
    tool(2, 'SUCCESS_NO_DATA'),
    tool(3, 'SUCCESS_NO_DATA'),
    tool(4, 'SUCCESS_WITH_DATA'),
    tool(5, 'UNVERIFIED'),
  ]);
  expect(container.textContent).toContain('1 有数据');
  expect(container.textContent).toContain('2 空数据');
  expect(container.textContent).toContain('1 失败 / 阻止');
  expect(container.querySelector('[data-audit-tool="call-1"] > summary').textContent).toContain(
    '失败',
  );
});

test('schema loading denial displays its precise cause and truthful dispatch state', () => {
  const summary = '当前模型轮次尚未绑定工具参数定义；未执行上游调用，等待下一轮加载';
  const { container } = show([
    tool(1, 'BLOCKED', {
      shortSummary: summary,
      executed: false,
      facts: [
        { key: 'reason', value: 'SCHEMA_NOT_LOADED' },
        { key: 'remoteDispatched', value: false },
      ],
    }),
  ]);
  const row = container.querySelector('[data-audit-definition]');
  fireEvent.click(row.querySelector('summary'));
  expect(container.textContent).toContain(summary);
  expect(container.querySelector('[data-audit-call-group]')).toBeNull();
  expect(row.textContent).toContain('Tool definition preparation');
  expect(container.textContent).toContain('未调用上游数据源');
  expect(container.textContent).not.toContain('权限、契约或 Schema');
});

test('recovered schema preparation stays not-executed and is separate from actual failures and model data', () => {
  const denied = tool(1, 'BLOCKED', {
    executed: false,
    shortSummary: 'Definition was not bound to the earlier turn',
    facts: [
      { key: 'reason', value: 'SCHEMA_NOT_LOADED' },
      { key: 'remoteDispatched', value: false },
    ],
    toolExecution: { modelDelivery: { text: 'Diagnostic only', complete: true } },
  });
  const events = [denied, tool(2, 'SUCCESS_WITH_DATA')];
  const view = aggregateAudit(trace(events));
  expect(view.tools[0].schemaRecovery).toBe('recovered');
  expect(view.tools[0].event).toMatchObject({ status: 'BLOCKED', executed: false });
  const { container } = show(events);
  const row = container.querySelector('[data-audit-definition="1"]');
  expect(row.className).not.toContain('border-red');
  expect(row.querySelector('[data-audit-definition-status]').textContent).toContain(
    'later call recorded separately',
  );
  expect(container.textContent).not.toContain('失败 / 阻止');
  expect(container.textContent).toContain('1 schema preparations');
  expect(row.textContent).not.toContain('结果被阻止');
  expect(row.textContent).toContain('not dispatched');
  expect(row.textContent).not.toContain('已进入模型调用输入');
  expect(row.textContent).toContain('未调用上游数据源');
});

test('schema preparation recovers only through a later dispatched call from the same source', () => {
  const denied = tool(2, 'BLOCKED', {
    executed: false,
    facts: [
      { key: 'reason', value: 'SCHEMA_NOT_LOADED' },
      { key: 'remoteDispatched', value: false },
    ],
  });
  const events = [
    tool(1, 'SUCCESS_WITH_DATA'),
    denied,
    tool(3, 'SUCCESS_WITH_DATA', { serverId: 'another-server' }),
  ];
  expect(aggregateAudit(trace(events)).tools[1].schemaRecovery).toBe('unresolved');
  const { container } = show(events);
  expect(container.textContent).toContain('Tool definition unavailable');
  expect(container.textContent).toContain('1 失败 / 阻止');
  const failed = [...events, tool(4, 'FAILED')];
  expect(aggregateAudit(trace(failed)).tools[1].schemaRecovery).toBe('recovered');
  expect(aggregateAudit(trace(failed)).tools[3].event.status).toBe('FAILED');
});

test('active schema preparation is pending while exhausted recovery and permission denial remain failures', () => {
  const events = [
    tool(1, 'BLOCKED', {
      executed: false,
      facts: [
        { key: 'reason', value: 'SCHEMA_NOT_LOADED' },
        { key: 'remoteDispatched', value: false },
      ],
    }),
    tool(2, 'BLOCKED', { facts: [{ key: 'reason', value: 'SCHEMA_RECOVERY_EXHAUSTED' }] }),
    tool(3, 'BLOCKED', { facts: [{ key: 'reason', value: 'RUNTIME_AUTHORIZATION_DENIED' }] }),
  ];
  const running = { ...trace(events), status: 'RUNNING' };
  expect(aggregateAudit(running).tools[0].schemaRecovery).toBe('pending');
  const { container } = show(events, { trace: running, isSubmitting: true });
  expect(container.textContent).toContain('Preparing tool definition');
  expect(container.textContent).toContain('2 失败 / 阻止');
  expect(container.querySelector('[data-audit-tool="call-2"]').className).toContain('border-red');
});

test('cancelled preparation does not stay pending or infer recovery from a source display name', () => {
  const events = [
    tool(1, 'BLOCKED', {
      executed: false,
      serverId: undefined,
      serverName: 'Shared display name',
      facts: [
        { key: 'reason', value: 'SCHEMA_NOT_LOADED' },
        { key: 'remoteDispatched', value: false },
      ],
    }),
    tool(2, 'SUCCESS_WITH_DATA', { serverId: undefined, serverName: 'Shared display name' }),
  ];
  expect(aggregateAudit(trace(events)).tools[0].schemaRecovery).toBe('unresolved');
  const { container } = show(events, {
    trace: { ...trace(events), status: 'RUNNING' },
    isSubmitting: false,
  });
  expect(container.textContent).not.toContain('Preparing tool definition');
  expect(container.textContent).toContain('Tool definition unavailable');
  expect(container.textContent).toContain('1 失败 / 阻止');
});

test('no args, missing args and directory responses have distinct truthful display', () => {
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      toolExecution: {
        request: { text: '{}', complete: true },
        upstream: { text: '城市A → station-A', complete: true },
      },
    }),
    tool(2, 'SUCCESS_WITH_DATA'),
  ]);
  expect(screen.getByText('无参数')).toBeTruthy();
  expect(container.querySelector('[data-audit-tool="call-1"] > summary').textContent).toContain(
    '成功有返回',
  );
  expect(container.querySelector('[data-audit-tool="call-1"] > summary').textContent).not.toContain(
    '未知',
  );
  expect(screen.getAllByText('城市A → station-A').length).toBeGreaterThan(0);
});
test('runtime counts and actual model input are distinguished from upstream wrapper', () => {
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      facts: [{ key: 'upstreamRecordCount', value: 24 }],
      toolExecution: {
        upstream: { text: '{"structuredContent":{"records":[1]}}', complete: true },
        runtime: { text: 'processed fixture', complete: true },
        modelDelivery: { text: 'actual model fixture', complete: true },
      },
    }),
    item(2, 'NORMALIZATION', 'SUCCESS_WITH_DATA', {
      toolCallId: 'call-1',
      facts: [{ key: 'recordCount', value: 24 }],
    }),
  ]);
  expect(screen.getByText('24 → 24 条')).toBeTruthy();
  expect(container.textContent).toContain('structuredContent');
  expect(container.textContent).not.toContain('actual model fixture');
  expect(container.textContent).not.toContain('processed fixture');
  expect(container.querySelectorAll('[data-audit-response]')).toHaveLength(1);
});
test('truncation is visible as runtime transformation without changing successful upstream state', () => {
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', { facts: [{ key: 'upstreamRecordCount', value: 1000 }] }),
    item(2, 'NORMALIZATION', 'PARTIAL', {
      toolCallId: 'call-1',
      facts: [{ key: 'recordCount', value: 72 }],
    }),
  ]);
  expect(screen.getByText('1000 → 72 条')).toBeTruthy();
  expect(container.querySelector('[data-audit-tool] > summary').textContent).toContain(
    '已裁剪结果',
  );
});
test('provider reasoning is ordered and linked by actual call identity rather than positional guesses', () => {
  const events = [
    item(1, 'MODEL', 'SUCCESS_WITH_DATA', {
      id: 'model:1',
      providerReasoning: '实际分片第一轮',
      entities: [{ kind: 'TOOL', id: 'call-4', name: 'observations' }],
    }),
    item(2, 'MODEL', 'SUCCESS_WITH_DATA', { id: 'model:2', providerReasoning: '实际分片第二轮' }),
    tool(4, 'SUCCESS_WITH_DATA'),
  ];
  const view = aggregateAudit(trace(events));
  expect(view.rounds[0].tools[0].toolCallId).toBe('call-4');
  const { container } = show(events);
  expect(container.textContent.indexOf('实际分片第一轮')).toBeLessThan(
    container.textContent.indexOf('实际分片第二轮'),
  );
});
test('new snapshots are sanitized in history, bounded preview never promises complete raw content', () => {
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      toolExecution: {
        upstream: {
          text: '{"Password":"DO_NOT_LEAK","Authorization":"Bearer PRIVATE","url":"http://10.2.3.4/auth"}',
          complete: false,
        },
      },
    }),
  ]);
  expect(container.textContent).not.toMatch(/DO_NOT_LEAK|PRIVATE|10.2.3.4/);
  expect(screen.getByText('响应较长，仅显示已保存部分')).toBeTruthy();
  expect(screen.queryByText('查看完整响应（已脱敏）')).toBeNull();
});

test('route edges join across events by IDs, preserve same-name scenes, and resolve server names independently', () => {
  const events = [
    item(1, 'SKILL', 'DISCOVERED', {
      entities: [
        { kind: 'SKILL', id: 'skill-a', name: '数据技能', role: 'PRIMARY' },
        { kind: 'SKILL', id: 'skill-b', name: '分析技能', role: 'SUPPORT' },
      ],
    }),
    item(2, 'SCENE', 'DISCOVERED', {
      entities: [
        { kind: 'SCENE', id: 'resource-a', name: '湖南', parentId: 'skill-a' },
        { kind: 'SCENE', id: 'resource-b', name: '湖南', parentId: 'skill-b' },
      ],
    }),
    item(3, 'CANDIDATES', 'DISCOVERED', {
      entities: [
        { kind: 'CAPABILITY', id: 'cap-a', name: '空气能力', parentId: 'resource-a' },
        { kind: 'CAPABILITY', id: 'cap-b', name: '气象能力', parentId: 'resource-b' },
        { kind: 'CAPABILITY', id: 'cap-no-server', name: '辅助能力', parentId: 'resource-b' },
      ],
    }),
    item(4, 'SERVER', 'DISCOVERED', {
      entities: [
        { kind: 'SERVER', id: 'srv-a', name: 'srv-a', parentId: 'cap-a' },
        { kind: 'SERVER', id: 'srv-b', name: 'srv-b', parentId: 'cap-b' },
        { kind: 'SERVER', id: 'srv-c', name: 'srv-c', parentId: 'cap-b' },
      ],
    }),
    item(5, 'SERVER', 'DISCOVERED', {
      entities: [
        { kind: 'SERVER', id: 'srv-a', name: '空气数据源' },
        { kind: 'SERVER', id: 'srv-b', name: '气象数据源' },
        { kind: 'SERVER', id: 'srv-c', name: '对照数据源' },
      ],
    }),
  ];
  const view = aggregateAudit(trace(events));
  expect(view.unlinkedCapabilities).toHaveLength(0);
  expect(
    view.routes[0].scenes[0].capabilities.map((c) => [c.id, c.servers.map((s) => s.name)]),
  ).toEqual([['cap-a', ['空气数据源']]]);
  expect(
    view.routes[1].scenes[0].capabilities.map((c) => [c.id, c.servers.map((s) => s.name)]),
  ).toEqual([
    ['cap-b', ['气象数据源', '对照数据源']],
    ['cap-no-server', []],
  ]);
  const { container } = show(events);
  const route = container.querySelector('[data-audit-route="skill-b"]');
  expect(route.querySelectorAll('[data-audit-capability]')).toHaveLength(2);
  expect(route.querySelector('[data-audit-capability="cap-b"]').textContent).toMatch(
    /气象能力.*气象数据源.*对照数据源/,
  );
  expect(route.textContent).not.toContain('空气数据源');
  expect(route.textContent).not.toMatch(/cap-b|srv-b|skill-b|resource-b/);
  expect(screen.queryByText('业务能力来源关系暂缺')).toBeNull();
});
test('ambiguous reused resource key never guesses an owner; explicit full skill scope resolves it', () => {
  const events = [
    item(1, 'SKILL', 'DISCOVERED', {
      entities: [
        { kind: 'SKILL', id: 'a', name: '技能A' },
        { kind: 'SKILL', id: 'b', name: '技能B' },
      ],
    }),
    item(2, 'SCENE', 'DISCOVERED', {
      entities: [{ kind: 'SCENE', id: 'shared', name: '湖南', parentId: 'a' }],
    }),
    item(3, 'SCENE', 'DISCOVERED', {
      entities: [{ kind: 'SCENE', id: 'shared', name: '湖南', parentId: 'b' }],
    }),
    item(4, 'CANDIDATES', 'DISCOVERED', {
      entities: [{ kind: 'CAPABILITY', id: 'cap', name: '能力', parentId: 'shared' }],
    }),
  ];
  expect(aggregateAudit(trace(events)).unlinkedCapabilities).toHaveLength(1);
  events[3].facts = [
    { key: 'skillId', value: 'b' },
    { key: 'revisionId', value: 'revision-b' },
  ];
  const view = aggregateAudit(trace(events));
  expect(view.routes[0].scenes[0].capabilities).toHaveLength(0);
  expect(view.routes[1].scenes[0].capabilities[0].id).toBe('cap');
  expect(view.routes[1].revisionId).toBe('revision-b');
});
test('skill-level capability belongs to general scenario and empty server list does not lose it', () => {
  const events = [
    item(1, 'SKILL', 'DISCOVERED', {
      entities: [{ kind: 'SKILL', id: 'a', name: '通用技能', role: 'PRIMARY' }],
    }),
    item(2, 'CANDIDATES', 'DISCOVERED', {
      entities: [{ kind: 'CAPABILITY', id: 'cap', name: '通用能力', parentId: 'a' }],
    }),
    item(3, 'SKILL', 'DISCOVERED', { entities: [{ kind: 'SKILL', id: 'a', name: '通用技能' }] }),
  ];
  const view = aggregateAudit(trace(events));
  expect(view.unlinkedCapabilities).toHaveLength(0);
  expect(view.routes[0].skill.role).toBe('PRIMARY');
  const { container } = show(events);
  expect(container.querySelector('[data-audit-route="a"]').textContent).toMatch(
    /通用技能.*主.*通用场景执行.*通用能力/,
  );
});

test('a skill without scene events still renders its base capability, multiple sources and actual calls', () => {
  const events = [
    item(1, 'SKILL', 'DISCOVERED', {
      entities: [{ kind: 'SKILL', id: 'base', name: '基础取数技能', role: 'PRIMARY' }],
    }),
    item(2, 'CANDIDATES', 'DISCOVERED', {
      entities: [{ kind: 'CAPABILITY', id: 'base-cap', name: '基础数据能力', parentId: 'base' }],
    }),
    item(3, 'SERVER', 'DISCOVERED', {
      entities: [
        { kind: 'SERVER', id: 'fixture', name: '第一数据源', parentId: 'base-cap' },
        { kind: 'SERVER', id: 'second', name: '第二数据源', parentId: 'base-cap' },
      ],
    }),
    tool(4, 'SUCCESS_WITH_DATA'),
  ];
  const view = aggregateAudit(trace(events));
  expect(view.unlinkedCapabilities).toHaveLength(0);
  const { container } = show(events);
  const route = container.querySelector('[data-audit-route="base"]');
  expect(route.textContent).toMatch(
    /编排方案名称：基础取数技能.*命中场景规则：通用场景执行.*业务能力：基础数据能力.*第一数据源.*实际使用.*第二数据源.*可用/,
  );
  expect(route.querySelectorAll('[data-audit-scene="general"]')).toHaveLength(1);
  expect(container.querySelectorAll('[data-audit-tool]')).toHaveLength(1);
  expect(screen.queryByText('业务能力来源关系暂缺')).toBeNull();
});

test('general and matched-scene skills coexist without borrowing each other capabilities', () => {
  const events = [
    item(1, 'SKILL', 'DISCOVERED', {
      entities: [
        { kind: 'SKILL', id: 'base', name: '基础技能' },
        { kind: 'SKILL', id: 'scoped', name: '场景技能' },
      ],
    }),
    item(2, 'SCENE', 'SKIPPED', {
      entities: [{ kind: 'CAPABILITY', id: 'base-cap', name: '基础能力', parentId: 'base' }],
    }),
    item(3, 'SCENE', 'DISCOVERED', {
      entities: [
        { kind: 'SCENE', id: 'local', name: '湖南', parentId: 'scoped' },
        { kind: 'CAPABILITY', id: 'scene-cap', name: '场景能力', parentId: 'local' },
      ],
    }),
  ];
  const { container } = show(events);
  const base = container.querySelector('[data-audit-route="base"]');
  const scoped = container.querySelector('[data-audit-route="scoped"]');
  expect(base.textContent).toMatch(/通用场景执行.*基础能力/);
  expect(base.textContent).not.toMatch(/湖南|场景能力/);
  expect(scoped.textContent).toMatch(/命中场景规则：湖南.*场景能力/);
  expect(scoped.textContent).not.toMatch(/通用场景执行|基础能力/);
});
test('legacy provenance notice is compact and original entities remain in trace data', () => {
  const events = [
    item(1, 'SKILL', 'DISCOVERED', { entities: [{ kind: 'SKILL', id: 'a', name: '技能' }] }),
    item(2, 'SCENE', 'DISCOVERED', {
      entities: [{ kind: 'SCENE', id: 'r', name: '湖南', parentId: 'a' }],
    }),
    item(3, 'CANDIDATES', 'DISCOVERED', {
      entities: [{ kind: 'CAPABILITY', id: 'orphan', name: '历史能力' }],
    }),
  ];
  const { container } = show(events);
  expect(screen.getByText('业务能力来源关系暂缺')).toBeTruthy();
  expect(screen.queryByText('关联未记录的业务能力')).toBeNull();
  expect(screen.queryByText('历史能力')).toBeNull();
  expect(container.querySelector('[data-audit-route="a"]').textContent).not.toContain('历史能力');
  assertNoTechnicalTrace(container);
  expect(aggregateAudit(trace(events)).unlinkedCapabilities[0].name).toBe('历史能力');
});
test('missing display names never promote internal identifiers to route titles', () => {
  const events = [
    item(1, 'SKILL', 'DISCOVERED', {
      entities: [{ kind: 'SKILL', id: 'internal-skill', name: 'internal-skill' }],
    }),
    item(2, 'SCENE', 'DISCOVERED', {
      entities: [
        {
          kind: 'SCENE',
          id: 'internal-resource',
          name: 'internal-resource',
          parentId: 'internal-skill',
        },
        {
          kind: 'CAPABILITY',
          id: 'internal-cap',
          name: 'internal-cap',
          parentId: 'internal-resource',
        },
      ],
    }),
    item(3, 'SERVER', 'DISCOVERED', {
      entities: [
        {
          kind: 'SERVER',
          id: 'internal-server',
          name: 'internal-server',
          parentId: 'internal-cap',
        },
      ],
    }),
  ];
  const { container } = show(events);
  const route = container.querySelector('[data-audit-route]');
  expect(route.textContent).not.toContain('internal-');
  expect(route.textContent).toContain('数据源名称未记录');
  expect(route.querySelector('[title="internal-server"]')).toBeTruthy();
});

test('completed messages never spin for stale RUNNING metadata; terminal trace wins over submitting flag', () => {
  const data = trace([item(1, 'SKILL', 'DISCOVERED')]);
  data.status = 'RUNNING';
  const result = render(<Audit trace={data} isSubmitting={false} toolCallCount={0} />);
  expect(result.container.querySelector('button .animate-spin')).toBeNull();
  result.rerender(<Audit trace={data} isSubmitting={true} toolCallCount={0} />);
  expect(result.container.querySelector('button .animate-spin')).toBeTruthy();
  result.rerender(
    <Audit
      trace={trace([tool(2, 'SUCCESS_WITH_DATA'), item(3, 'FINAL', 'SUCCESS_WITH_DATA')])}
      isSubmitting={true}
      toolCallCount={1}
    />,
  );
  expect(result.container.querySelector('button .animate-spin')).toBeNull();
});
test('real reasoning rounds interleave with discovery and tool execution in recorded order', () => {
  const events = [
    item(1, 'MODEL', 'SUCCESS_WITH_DATA', {
      id: 'model:1',
      providerReasoning: '第一轮',
      entities: [{ kind: 'TOOL', id: 'call-4', name: 'observations' }],
    }),
    item(2, 'SEARCH', 'DISCOVERED'),
    item(3, 'MODEL', 'SUCCESS_WITH_DATA', {
      id: 'model:2',
      providerReasoning: '第二轮',
      entities: [{ kind: 'TOOL', id: 'call-4', name: 'observations' }],
    }),
    tool(4, 'SUCCESS_WITH_DATA'),
    item(5, 'MODEL', 'SUCCESS_WITH_DATA', { id: 'model:3', providerReasoning: '最终轮' }),
  ];
  const { container } = show(events);
  expect(
    [...container.querySelector('[data-audit-timeline]').children].map((e) => {
      if (e.hasAttribute('data-audit-model')) return 'model';
      return e.hasAttribute('data-audit-call-group') ? 'tool' : 'search';
    }),
  ).toEqual(['model', 'search', 'model', 'tool', 'model']);
  expect(container.querySelectorAll('[data-audit-advanced]')).toHaveLength(0);
});
test('tool status uses identical grid columns and upstream response has one view and one copy action', () => {
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      toolExecution: {
        upstream: { text: '{"content":[{"type":"text","text":"原始业务响应"}]}', complete: true },
      },
    }),
    tool(2, 'SUCCESS_WITH_DATA', { facts: [{ key: 'upstreamRecordCount', value: 24 }] }),
  ]);
  const rows = [...container.querySelectorAll('[data-audit-tool]')];
  expect(rows[0].querySelector('summary > div').className).toBe(
    rows[1].querySelector('summary > div').className,
  );
  expect(container.querySelectorAll('[data-audit-call-status]')).toHaveLength(2);
  expect(container.querySelector('[data-audit-response]').textContent).toBe(
    '{"content":[{"type":"text","text":"原始业务响应"}]}',
  );
  expect(screen.getAllByText('复制响应')).toHaveLength(1);
  expect(screen.queryByText('查看完整响应（已脱敏）')).toBeNull();
  expect(screen.queryByText('查看处理后的结果')).toBeNull();
});

test('captured MCP response keeps its original whitespace and number spelling, without preview reformatting', () => {
  const raw = '{\n  "content": [\n    {"type": "text", "text": "真实返回：42.00"}\n  ]\n}';
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', { toolExecution: { upstream: { text: raw, complete: true } } }),
  ]);
  expect(container.querySelector('[data-audit-response]').textContent).toBe(raw);
});

test('stopped messages do not leave tool-level progress spinners or claim success without completion', () => {
  const { container } = show([tool(1, 'RUNNING')]);
  expect(container.querySelectorAll('.animate-spin')).toHaveLength(0);
  expect(container.querySelector('[data-audit-tool] summary').textContent).toContain(
    '执行记录未完成',
  );
});

test('input parameters use accessible two-column rows and response copy stays inside its single frame', async () => {
  const text = '{"records":[{"value":24}]}';
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      serverName: '测试数据源',
      toolExecution: {
        request: {
          text: JSON.stringify({
            startTime: '2026-09-16 01:00:00',
            endTime: '2026-09-17 00:00:00',
            stationCode: '57687',
            page: 1,
            rows: 5000,
          }),
          complete: true,
        },
        upstream: { text, complete: true },
      },
    }),
  ]);
  const rows = container.querySelectorAll('[data-audit-arguments] tbody tr');
  expect(rows).toHaveLength(5);
  expect(rows[2].querySelector('th[scope="row"]').textContent).toBe('stationCode');
  expect(rows[2].querySelector('td').textContent).toBe('57687');
  const frame = container.querySelector('[data-audit-response-frame]');
  expect(frame.querySelectorAll('[data-audit-response]')).toHaveLength(1);
  expect(frame.children).toHaveLength(2);
  expect(frame.querySelector('button').parentElement).toBe(frame);
  expect(frame.querySelector('button').className).toMatch(/absolute.*right-2.*top-2/);
  fireEvent.click(
    require('@testing-library/react').within(frame).getByRole('button', { name: '复制响应' }),
  );
  await require('@testing-library/react').waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(text),
  );
  expect(container.querySelector('[data-audit-tool] > div').textContent).not.toContain(
    '测试数据源',
  );
  expect(container.textContent).not.toContain('技术处理已完成');
});
test('normal result transfer only claims actual model delivery when it is recorded', () => {
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      toolExecution: {
        request: { text: '{}', complete: true },
        upstream: { text: '真实目录', complete: true },
      },
    }),
    item(2, 'NORMALIZATION', 'SUCCESS_WITH_DATA', { toolCallId: 'call-1' }),
    tool(3, 'SUCCESS_WITH_DATA', {
      toolExecution: {
        upstream: { text: '真实数据', complete: true },
        modelDelivery: { text: '实际模型输入', complete: true },
      },
    }),
  ]);
  expect(container.querySelector('[data-audit-tool="call-1"] [data-audit-transfer]')).toBeNull();
  expect(
    container.querySelector('[data-audit-tool="call-3"] [data-audit-transfer]').textContent,
  ).toContain('已进入模型调用输入');
});

test('hundreds of rows remain visible in the response frame after aggregate history reading', () => {
  const { createAuditSnapshot } = require('@lorehelm/data-provider');
  const records = Array.from({ length: 400 }, (_, i) => ({
    index: i,
    station: 'actual-source',
    value: i / 10,
    note: '来源原文'.repeat(10),
  }));
  const raw = { content: [{ type: 'text', text: JSON.stringify({ recordCount: 400, records }) }] };
  const snapshot = createAuditSnapshot(raw);
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      toolExecution: { request: { text: '{}', complete: true }, upstream: snapshot },
    }),
  ]);
  const body = container.querySelector('[data-audit-response]');
  expect(body.textContent).toContain('actual-source');
  expect(JSON.parse(JSON.parse(body.textContent).content[0].text).records).toHaveLength(400);
  expect(container.textContent).not.toContain('本轮审计快照容量已达上限');
  expect(container.textContent).not.toContain('响应较长，仅显示已保存部分');
});

test('legacy discarded snapshots are identified honestly instead of presenting a capacity notice as a response', () => {
  const { container } = show([
    tool(1, 'SUCCESS_WITH_DATA', {
      toolExecution: { upstream: { text: '[本轮审计快照容量已达上限]', complete: false } },
    }),
  ]);
  expect(container.textContent).toContain('该历史调用未保存响应内容');
  expect(container.textContent).not.toContain('本轮审计快照容量已达上限');
  expect(container.querySelector('[data-audit-response]')).toBeNull();
});

test('compact section headings are bold with icons, without request scope or a tool-execution umbrella', () => {
  const { container } = show([
    item(1, 'REQUEST', 'SUCCESS_WITH_DATA', {
      facts: [{ key: 'requestSummary', value: 'DO_NOT_RENDER_REQUEST' }],
    }),
    item(2, 'SKILL', 'DISCOVERED', { entities: [{ kind: 'SKILL', id: 'a', name: '查询技能' }] }),
    item(3, 'MODEL', 'SUCCESS_WITH_DATA', {
      id: 'model:one',
      providerReasoning: 'provider fixture',
    }),
    tool(4, 'SUCCESS_WITH_DATA'),
  ]);
  expect(screen.getByText('智能体编排方案')).toBeTruthy();
  expect(container.textContent).not.toMatch(
    /执行路线|请求范围|DO_NOT_RENDER_REQUEST|工具执行|模型思考过程/,
  );
  expect(container.querySelector('[data-audit-skill-heading] svg')).toBeTruthy();
  expect(container.querySelector('[data-audit-model] svg.lucide-brain')).toBeTruthy();
  for (const heading of container.querySelectorAll('h3,h4'))
    expect(heading.classList.contains('font-semibold')).toBe(true);
  expect(
    container.querySelector('[data-audit-model] summary .font-semibold').textContent,
  ).toContain('模型思考');
});

test('discovery table separates actual search terms, discovered tools and later invocation', () => {
  const unused = createMCPToolKey('ranking', 'fixture');
  const events = [
    item(1, 'SEARCH', 'DISCOVERED', {
      facts: [{ key: 'query', value: '行政区划 城市 区县 站点目录 业务编码' }],
      entities: [
        { kind: 'TOOL', id: key, name: 'observations' },
        { kind: 'TOOL', id: unused, name: 'ranking' },
      ],
    }),
    tool(2, 'SUCCESS_WITH_DATA'),
  ];
  const { container } = show(events);
  fireEvent.click(container.querySelector('[data-audit-discovery] > summary'));
  const table = container.querySelector('[data-audit-discovery-table]');
  expect([...table.querySelectorAll('thead th')].map((x) => x.textContent)).toEqual([
    '时间',
    '检索词',
    '发现工具',
    '调用情况',
  ]);
  expect(table.querySelector('tbody td[rowspan="2"][title]').textContent).toBe(
    '行政区划 城市 区县 站点目录 业务编码',
  );
  const rows = table.querySelectorAll('tbody tr');
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toMatch(/observations.*已实际调用/);
  expect(rows[1].textContent).toMatch(/ranking.*仅发现，未调用/);
  expect(table.parentElement.className).toContain('border');
});

test('tool call headings group only consecutive calls, preserving model and discovery order', () => {
  const events = [
    item(1, 'MODEL', 'SUCCESS_WITH_DATA', { id: 'model:one' }),
    tool(2, 'SUCCESS_WITH_DATA'),
    tool(3, 'SUCCESS_NO_DATA'),
    item(4, 'MODEL', 'SUCCESS_WITH_DATA', { id: 'model:two' }),
    item(5, 'SEARCH', 'DISCOVERED'),
    tool(6, 'FAILED'),
  ];
  const { container } = show(events);
  const groups = container.querySelectorAll('[data-audit-call-group]');
  expect(groups).toHaveLength(2);
  expect(groups[0].querySelectorAll('[data-audit-tool]')).toHaveLength(2);
  expect(groups[1].querySelectorAll('[data-audit-tool]')).toHaveLength(1);
  expect(
    [...container.querySelector('[data-audit-timeline]').children].map((e) => {
      if (e.hasAttribute('data-audit-model')) return 'model';
      return e.hasAttribute('data-audit-call-group') ? 'calls' : 'search';
    }),
  ).toEqual(['model', 'calls', 'model', 'search', 'calls']);
  expect(screen.getAllByText('工具调用')).toHaveLength(2);
});

test('empty discovery is an explicit table row; all audit frames inherit the transparent page background', () => {
  const { container } = show([
    item(1, 'SEARCH', 'SUCCESS_NO_DATA', { facts: [{ key: 'query', value: 'empty lookup' }] }),
    tool(2, 'SUCCESS_WITH_DATA', {
      toolExecution: {
        request: { text: '{"page":1}', complete: true },
        upstream: { text: 'actual response', complete: true },
      },
    }),
  ]);
  expect(screen.getByText('未发现工具')).toBeTruthy();
  expect(container.querySelector('[data-audit-discovery-table] tbody tr').textContent).toContain(
    'empty lookup',
  );
  for (const element of container.querySelectorAll('[class]'))
    expect(element.getAttribute('class')).not.toMatch(
      /\bbg-(surface|white|gray|blue|green|emerald)/,
    );
  expect(container.querySelector('[data-audit-arguments] th').className).toContain('border-r');
});

test('live model reasoning updates in place before completion without a premature missing-reasoning warning', () => {
  const events = [
    item(1, 'MODEL', 'RUNNING', {
      id: 'model:live',
      durationMs: undefined,
      shortSummary: '模型正在生成可展示的思考内容，正文正在生成',
    }),
  ];
  const { container, rerender } = show(events, { isSubmitting: true });
  expect(container.textContent).toContain('正文正在生成');
  expect(container.textContent).not.toContain(zh.com_ui_audit_no_reasoning);
  const updated = [{ ...events[0], providerReasoning: '真实流式分片' }];
  rerender(<Audit trace={trace(updated)} isSubmitting={true} toolCallCount={0} />);
  expect(container.querySelectorAll('[data-audit-model]')).toHaveLength(1);
  expect(container.textContent).toContain('真实流式分片');
});
test('model invocation duration includes reasoning and answer output with distinct first-response timings', () => {
  const summary = '整轮调用 152.4 秒（包含思考与正文生成） · 首个响应 2.0 秒 · 首段正文 150.0 秒';
  const { container } = show([
    item(1, 'MODEL', 'SUCCESS_WITH_DATA', {
      id: 'model:timed',
      durationMs: 152400,
      facts: [{ key: 'timingSummary', value: summary }],
      providerReasoning: '真实分片',
    }),
  ]);
  expect(container.querySelector('[data-audit-timing]').textContent).toBe(summary);
  expect(container.querySelector('[data-audit-model] summary [title]').title).toBe(summary);
});

test('candidate checks, schema preparation and actual denied calls remain distinct in one timeline', () => {
  const events = [
    item(1, 'CANDIDATES', 'BLOCKED', {
      toolName: 'old_report',
      serverId: 'fixture',
      facts: [{ key: 'reason', value: 'FINGERPRINT_MISMATCH' }],
    }),
    tool(2, 'BLOCKED', {
      executed: false,
      facts: [
        { key: 'reason', value: 'SCHEMA_NOT_LOADED' },
        { key: 'remoteDispatched', value: false },
      ],
    }),
    tool(3, 'SUCCESS_WITH_DATA'),
    tool(4, 'BLOCKED', {
      executed: false,
      facts: [
        { key: 'reason', value: 'RUNTIME_AUTHORIZATION_DENIED' },
        { key: 'remoteDispatched', value: false },
      ],
    }),
  ];
  const { container } = show(events);
  expect(container.querySelectorAll('[data-audit-candidates]')).toHaveLength(1);
  expect(container.querySelectorAll('[data-audit-definition]')).toHaveLength(1);
  expect(container.querySelectorAll('[data-audit-tool]')).toHaveLength(2);
  expect(container.textContent).toContain('1 失败 / 阻止');
  expect(container.textContent).toContain('1 schema preparations');
  expect(aggregateAudit(trace(events)).trace.events[1]).toMatchObject({
    status: 'BLOCKED',
    executed: false,
  });
});

test('exhausted schema recovery stays in definition preparation and remains a failure without remote execution', () => {
  const events = [
    tool(1, 'BLOCKED', {
      executed: false,
      facts: [
        { key: 'reason', value: 'SCHEMA_RECOVERY_EXHAUSTED' },
        { key: 'remoteDispatched', value: false },
      ],
    }),
  ];
  const { container } = show(events);
  expect(container.querySelector('[data-audit-definition]')).toBeTruthy();
  expect(container.querySelector('[data-audit-tool]')).toBeNull();
  expect(container.textContent).toContain('Definition recovery limit reached');
  expect(container.textContent).toContain('1 失败 / 阻止');
  expect(container.textContent).toContain('1 schema preparations');
  expect(container.textContent).toContain('未调用上游数据源');
});

test('public tool aliases remain distinct from same-named business tools and correlate actual discovery usage', () => {
  const alias = 'cloud_' + 'a'.repeat(40);
  const publicKey = {
    sourceKind: 'PERSONAL_PUBLIC_MCP',
    connectionId: 'personal',
    toolIdentity: alias,
  };
  const events = [
    item(1, 'SEARCH', 'DISCOVERED', {
      entities: [{ kind: 'TOOL', id: alias, name: 'read_weather' }],
    }),
    tool(2, 'SUCCESS_WITH_DATA', { ...publicKey, toolName: 'read_weather', serverId: 'personal' }),
    tool(3, 'SUCCESS_WITH_DATA', {
      sourceKind: 'BUSINESS_MCP',
      toolName: 'read_weather',
      serverId: 'business',
    }),
  ];
  const view = aggregateAudit(trace(events));
  expect(view.executedKeys.has(alias)).toBe(true);
  expect(view.executedKeys.has(createMCPToolKey('read_weather', 'business'))).toBe(true);
  expect(view.executedKeys.size).toBe(2);
  const rendered = show(events);
  expect(rendered.container.querySelector('[data-audit-discovery]')).toBeNull();
  expect(rendered.container.querySelector('[data-cloud-discovery]').textContent).toContain(
    '1 tools actually called',
  );
  expect(rendered.container.querySelector('[data-cloud-calls]')).toBeTruthy();
});

test('earlier public traces correlate only their recorded schema alias, without reading current connection state', () => {
  const alias = 'cloud_' + 'b'.repeat(40);
  const events = [
    item(1, 'SEARCH', 'DISCOVERED', {
      id: 'cloud:SCHEMA_BOUND:' + alias,
      sourceKind: 'PERSONAL_PUBLIC_MCP',
      phase: 'SCHEMA_BOUND',
      connectionId: 'personal-old',
      toolName: 'lookup',
    }),
    item(2, 'SEARCH', 'DISCOVERED', { entities: [{ kind: 'TOOL', id: alias, name: 'lookup' }] }),
    tool(3, 'SUCCESS_WITH_DATA', {
      sourceKind: 'PERSONAL_PUBLIC_MCP',
      connectionId: 'personal-old',
      serverId: 'personal-old',
      toolName: 'lookup',
    }),
  ];
  expect(aggregateAudit(trace(events)).executedKeys.has(alias)).toBe(true);
});
