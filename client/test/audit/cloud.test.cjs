/* global jest, afterEach, test, expect */
const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key, options = {}) =>
      Object.entries(options).reduce(
        (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
        options.defaultValue ?? require('../../src/locales/en/translation.json')[key] ?? key,
      ),
}));
jest.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
const { default: Audit } = require('../../src/components/Chat/Messages/Content/ExecutionDetails');
const { cloudDiscovery } = require('../../src/components/Chat/Messages/Content/cloud');
const alias = 'cloud_' + 'a'.repeat(40);
const event = (sequence, phase, extra = {}) => ({
  id: `public-${sequence}`,
  sequence,
  phase,
  type: 'SEARCH',
  status: 'DISCOVERED',
  sourceKind: 'PERSONAL_PUBLIC_MCP',
  connectionId: 'amap',
  serverName: '高德地图',
  title: '高德地图',
  timestamp: '2026-10-23T00:42:00Z',
  shortSummary: 'Recorded event',
  entities: [],
  facts: [],
  executed: false,
  responsibilityHint: 'LOREHELM_RUNTIME',
  ...extra,
});
const trace = (events) => ({
  version: 1,
  runId: 'public-discovery-run',
  requestId: 'public-request',
  startedAt: '2026-10-23T00:42:00Z',
  revision: 7,
  status: 'COMPLETED',
  truncated: false,
  events,
});
const toolEntity = { kind: 'TOOL', id: alias, name: 'maps_geo' };
const capabilities = () => [
  event(1, 'CANDIDATE', { type: 'SERVER', facts: [{ key: 'toolCount', value: 1 }] }),
  event(2, 'CAPABILITIES_VISIBLE', { entities: [toolEntity] }),
];
function show(events) {
  const view = render(<Audit trace={trace(events)} isSubmitting={false} toolCallCount={0} />);
  fireEvent.click(screen.getByRole('button', { name: /Execution audit/ }));
  return view;
}
afterEach(cleanup);

test('prepared capability metadata does not claim model visibility before the model-binding event', () => {
  const pending = event(1, 'CAPABILITIES_PREPARED', { entities: [toolEntity] });
  const { container, rerender } = show([pending]);
  expect(container.querySelector('[data-cloud-discovery]').textContent).toContain(
    'Capability metadata prepared',
  );
  expect(container.querySelector('[data-cloud-discovery]').textContent).not.toContain(
    'Capability metadata supplied to model',
  );
  rerender(
    <Audit
      trace={trace([{ ...pending, phase: 'CAPABILITIES_VISIBLE' }])}
      isSubmitting={false}
      toolCallCount={0}
    />,
  );
  expect(container.querySelectorAll('[data-cloud-discovery-row]')).toHaveLength(1);
  expect(container.querySelector('[data-cloud-discovery]').textContent).toContain(
    'Capability metadata supplied to model',
  );
  expect(container.querySelector('[data-cloud-calls]')).toBeNull();
});

test('disabled historical candidates are hidden while enabled capability metadata is not called a match or execution', () => {
  const events = [
    event(0, 'EXCLUDED', {
      type: 'SERVER',
      connectionId: 'disabled',
      serverName: 'Closed charts',
      facts: [{ key: 'reason', value: 'DISABLED' }],
    }),
    ...capabilities(),
    event(3, 'FILTERED', { status: 'SKIPPED', facts: [{ key: 'selectedCount', value: 0 }] }),
  ];
  const { container } = show(events);
  const discovery = container.querySelector('[data-cloud-discovery]');
  expect(discovery.textContent).toContain('Public MCP discovery');
  expect(discovery.textContent).toContain('Capability metadata supplied to model');
  expect(discovery.textContent).toContain('Not called');
  expect(discovery.textContent).not.toContain('Closed charts');
  expect(discovery.textContent).not.toContain('DISABLED');
  expect(discovery.textContent).not.toContain('Search matched');
  expect(container.querySelector('[data-cloud-calls]')).toBeNull();
  expect(container.querySelectorAll('[data-cloud-discovery-row]')).toHaveLength(1);
});

test('search, prepared and model-bound phases update one human-named row instead of duplicating phase cards', () => {
  const events = [
    ...capabilities(),
    event(3, 'FILTERED', { entities: [toolEntity] }),
    event(4, 'SCHEMA_PREPARED', { toolName: 'maps_geo', toolIdentity: alias }),
    event(5, 'SCHEMA_BOUND', { toolName: 'maps_geo', toolIdentity: alias }),
    event(6, 'SELECTED', {
      type: 'CANDIDATES',
      toolName: 'maps_geo',
      toolIdentity: alias,
      toolCallId: 'lookup',
    }),
    event(7, undefined, {
      type: 'TOOL',
      toolName: 'maps_geo',
      toolIdentity: alias,
      toolCallId: 'lookup',
      status: 'RUNNING',
    }),
  ];
  const { container } = show(events);
  const discovery = container.querySelector('[data-cloud-discovery]');
  expect(container.querySelectorAll('[data-cloud-discovery-row]')).toHaveLength(1);
  expect(discovery.textContent).toContain('Parameter schema supplied to model');
  expect(discovery.textContent).toContain('Model selected · not called');
  expect(discovery.textContent).not.toContain(alias);
  expect(container.querySelector('[data-cloud-calls]')).toBeNull();
  expect(cloudDiscovery(events.slice(0, 3))[0].tools.get('maps_geo').stage).toBe('matched');
});

test('only actual dispatch creates a public call group; repeated phase events count a call once and replay stays identical', () => {
  const events = [
    ...capabilities(),
    event(3, 'SCHEMA_BOUND', { toolName: 'maps_geo', toolIdentity: alias }),
    event(4, 'COMPLETED', {
      id: 'tool:lookup',
      type: 'TOOL',
      status: 'SUCCESS_WITH_DATA',
      toolName: 'maps_geo',
      toolIdentity: alias,
      toolCallId: 'lookup',
      executed: true,
    }),
    event(5, 'RESPONSE', {
      type: 'SERVER',
      toolName: 'maps_geo',
      toolCallId: 'lookup',
      executed: true,
    }),
  ];
  const { container } = show(events);
  expect(container.querySelectorAll('[data-cloud-calls]')).toHaveLength(1);
  expect(container.querySelector('[data-cloud-calls]').textContent).toContain('Public MCP calls');
  expect(container.querySelectorAll('[data-audit-tool]')).toHaveLength(1);
  expect(container.querySelector('[data-cloud-discovery]').textContent).toContain('Called 1 times');
  expect(
    cloudDiscovery(JSON.parse(JSON.stringify(events)))[0].tools.get('maps_geo').calls.size,
  ).toBe(1);
});

test('denied or cancelled selection stays in discovery with no invented public call', () => {
  const events = [
    ...capabilities(),
    event(3, 'SELECTED', { toolName: 'maps_geo', toolCallId: 'denied' }),
    event(4, 'NOT_DISPATCHED', {
      type: 'TOOL',
      status: 'BLOCKED',
      toolName: 'maps_geo',
      toolCallId: 'denied',
    }),
  ];
  const { container } = show(events);
  expect(container.querySelector('[data-cloud-calls]')).toBeNull();
  expect(container.querySelector('[data-audit-tool]')).toBeNull();
  expect(container.querySelector('[data-cloud-discovery]').textContent).toContain('Not called');
});

test('public-only local searches are not repeated as opaque aliases in generic tool discovery', () => {
  const events = [
    ...capabilities(),
    event(3, 'FILTERED', { entities: [toolEntity] }),
    event(4, undefined, {
      sourceKind: undefined,
      connectionId: undefined,
      type: 'SEARCH',
      entities: [toolEntity],
      facts: [
        { key: 'businessCandidateCount', value: 0 },
        { key: 'publicCandidateCount', value: 1 },
      ],
    }),
  ];
  const { container } = show(events);
  expect(container.querySelector('[data-audit-discovery]')).toBeNull();
  expect(container.querySelector('[data-cloud-discovery]').textContent).toContain('Search matched');
  expect(container.textContent).not.toContain(alias);
});

test('mixed searches preserve business results and same-named public tools remain separate by connection', () => {
  const events = [
    ...capabilities(),
    event(3, 'CAPABILITIES_VISIBLE', {
      connectionId: 'other',
      serverName: 'Other maps',
      entities: [{ ...toolEntity, id: 'cloud_' + 'b'.repeat(40) }],
    }),
    event(4, undefined, {
      sourceKind: undefined,
      connectionId: undefined,
      type: 'SEARCH',
      entities: [toolEntity, { kind: 'TOOL', id: 'business-key', name: 'Business observations' }],
      facts: [
        { key: 'businessCandidateCount', value: 1 },
        { key: 'publicCandidateCount', value: 1 },
      ],
    }),
  ];
  const { container } = show(events);
  expect(container.querySelectorAll('[data-cloud-discovery-row]')).toHaveLength(2);
  expect(container.querySelector('[data-audit-discovery]').textContent).toContain(
    'Business observations',
  );
  expect(container.querySelector('[data-audit-discovery]').textContent).not.toContain(alias);
});
