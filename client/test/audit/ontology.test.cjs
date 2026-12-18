const React = require('react');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const { I18nextProvider } = require('react-i18next');
const i18next = require('i18next');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');

jestApi.mock('~/hooks', () => ({
  useLocalize: jestApi.requireActual('../../src/hooks/useLocalize').default,
}));
jestApi.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
const Audit = require('../../src/components/Chat/Messages/Content/ExecutionDetails').default;
const { aggregateAudit } = require('../../src/components/Chat/Messages/Content/audit');
const item = (sequence, type, extra = {}) => ({
  id: `${type}:${sequence}`,
  sequence,
  type,
  title: type,
  shortSummary: 'Actual event',
  status: 'SUCCESS_WITH_DATA',
  timestamp: '2026-11-04T01:00:00Z',
  responsibilityHint: 'LOREHELM_RUNTIME',
  entities: [],
  facts: [],
  ...extra,
});
const wiki = (extra = {}) =>
  item(1, 'SEARCH', {
    title: '本体图谱增强',
    phase: 'ontology',
    durationMs: 1500,
    facts: [{ key: 'reasonCode', value: 'ONTOLOGY_CONTEXT_READY' }],
    ontology: {
      stage: 'COMPLETED',
      candidateCount: 40,
      selectedPageCount: 1,
      sources: [
        {
          id: 'lorepier-default',
          name: 'LorePier 知识库',
          status: 'SUCCESS_WITH_DATA',
          candidateCount: 40,
        },
      ],
      pages: [
        {
          sourceId: 'lorepier-default',
          slug: 'concept/首要污染物',
          title: '首要污染物',
          version: 2,
          selection: 'DIRECT',
          status: 'SUCCESS_WITH_DATA',
          admitted: true,
        },
        {
          sourceId: 'lorepier-default',
          slug: 'concept/AQI',
          title: '空气质量指数',
          version: 3,
          selection: 'LINKED',
          fromSlug: 'concept/首要污染物',
          status: 'SUCCESS_WITH_DATA',
          admitted: true,
          truncated: true,
        },
      ],
    },
    ...extra,
  });
const trace = (events, status = 'COMPLETED') => ({
  version: 1,
  runId: 'wiki-audit',
  requestId: 'request',
  messageId: 'response',
  startedAt: '2026-11-04T01:00:00Z',
  revision: 5,
  truncated: false,
  status,
  events,
});
async function setup(events, language = 'zh-Hans', submitting = false) {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: language,
    fallbackLng: 'en',
    initImmediate: false,
    resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
  });
  const content = (events, submitting) => (
    <I18nextProvider i18n={i18n}>
      <Audit
        trace={trace(events, submitting ? 'RUNNING' : 'COMPLETED')}
        isSubmitting={submitting}
        toolCallCount={0}
      />
    </I18nextProvider>
  );
  const result = render(content(events, submitting));
  const button = screen.getByRole('button', { name: new RegExp(i18n.t('com_ui_audit_title')) });
  fireEvent.click(button);
  return {
    ...result,
    button,
    update: (events, submitting = false) => result.rerender(content(events, submitting)),
  };
}
afterEach(cleanup);

test('ordinary chat has no 智能体编排 section or invented Wiki activity; actual plans remain visible', async () => {
  const { container, update } = await setup([item(1, 'MODEL')]);
  expect(container.querySelector('[data-audit-skill-heading]')).toBeNull();
  expect(container.querySelector('[data-audit-ontology]')).toBeNull();
  expect(container.textContent).not.toMatch(/智能体编排|0 有数据|0 空数据|0 次定义准备/);
  update([item(1, 'SKILL', { entities: [{ kind: 'SKILL', id: 'plan', name: '业务编排方案' }] })]);
  expect(container.querySelector('[data-audit-skill-heading]').textContent).toContain('智能体编排');
});

test.each(['zh-Hans', 'en'])(
  '%s Wiki audit shows exact sources, versions, navigation links and context admission in the timeline',
  async (language) => {
    const events = [wiki(), item(2, 'MODEL')];
    const before = JSON.stringify(events);
    const { container } = await setup(events, language);
    const card = container.querySelector('[data-audit-ontology]');
    expect(card.textContent).toContain('LorePier 知识库');
    expect(card.textContent).toContain('首要污染物');
    expect(card.textContent).toContain('空气质量指数');
    expect(card.textContent).toContain('v2');
    expect(card.textContent).toContain('v3');
    expect(card.textContent).toContain(
      language === 'en' ? 'Linked from 首要污染物' : '关联自：首要污染物',
    );
    expect(card.textContent).toContain(language === 'en' ? 'Partial page content' : '部分正文');
    expect(card.textContent).not.toMatch(/com_ui_/);
    const link = screen.getByRole('link', { name: '首要污染物' });
    expect(link.getAttribute('href')).toBe(
      '/remote-knowledge?source=lorepier-default&page=concept%2F%E9%A6%96%E8%A6%81%E6%B1%A1%E6%9F%93%E7%89%A9',
    );
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(container.querySelector('[data-audit-discovery]')).toBeNull();
    expect(aggregateAudit(trace(events)).tools).toHaveLength(0);
    expect(aggregateAudit(trace(events)).searches).toHaveLength(0);
    expect(container.querySelector('[data-audit-timeline]').firstElementChild).toBe(card);
    expect(JSON.stringify(events)).toBe(before);
  },
);

test('a real MCP search and call retain their own counts when Wiki is also enabled', async () => {
  const events = [
    wiki(),
    item(2, 'SEARCH'),
    item(3, 'MODEL'),
    item(4, 'TOOL', { toolName: 'lookup', executed: true }),
  ];
  const { container } = await setup(events);
  expect(container.querySelectorAll('[data-audit-ontology]')).toHaveLength(1);
  expect(container.querySelectorAll('[data-audit-call-group]')).toHaveLength(1);
  expect(container.querySelectorAll('[data-audit-discovery]')).toHaveLength(1);
  expect(aggregateAudit(trace(events)).tools).toHaveLength(1);
  expect(aggregateAudit(trace(events)).searches).toHaveLength(1);
});

test('live Wiki updates preserve the audit panel and distinguish pages read from pages admitted', async () => {
  const initial = wiki({
    status: 'RUNNING',
    facts: [],
    ontology: { ...wiki().ontology, stage: 'NAVIGATION', pages: [], selectedPageCount: 0 },
  });
  const { container, update, button } = await setup([initial], 'zh-Hans', true);
  const card = container.querySelector('[data-audit-ontology]');
  expect(card.textContent).toContain('正在按问题导航');
  const completed = wiki({
    status: 'PARTIAL',
    ontology: {
      ...wiki().ontology,
      pages: wiki().ontology.pages.map((page, index) => ({ ...page, admitted: index === 0 })),
    },
  });
  update([completed]);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('[data-audit-ontology]')).toBe(card);
  expect(card.textContent).toContain('已读，未进入回答上下文');
  expect(card.textContent).toContain('已将 1 个 Wiki 页面');
});

test.each([
  ['SKIPPED', 'ONTOLOGY_NOT_RELEVANT', '未选中相关 Wiki 页面'],
  ['FAILED', 'ONTOLOGY_NAVIGATION_FAILED', 'Wiki 导航未完成'],
  ['BLOCKED', 'ONTOLOGY_ACCESS_DENIED', '授权已撤销'],
  ['SKIPPED', 'ONTOLOGY_CANCELLED', 'Wiki 导航已取消'],
])('Wiki %s %s is visible without claiming context was added', async (status, reason, expected) => {
  const { container } = await setup([
    wiki({
      status,
      facts: [{ key: 'reasonCode', value: reason }],
      ontology: { ...wiki().ontology, pages: [], selectedPageCount: 0 },
    }),
  ]);
  expect(container.querySelector('[data-audit-ontology]').textContent).toContain(expected);
  expect(container.querySelector('[data-audit-ontology-pages]')).toBeNull();
});

test('historical Wiki traces show recorded page names without inventing navigation details', async () => {
  const { container } = await setup([
    wiki({
      ontology: undefined,
      entities: [{ kind: 'EVIDENCE', id: 'old-page', name: '历史 Wiki 页面' }],
    }),
  ]);
  expect(container.querySelector('[data-audit-ontology]').textContent).toContain('历史 Wiki 页面');
  expect(container.textContent).toContain('未记录详细导航过程');
  expect(container.querySelector('[data-audit-discovery]')).toBeNull();
  expect(container.querySelector('[data-audit-ontology] a')).toBeNull();
});

test('Wiki audit names are redacted and cannot inject HTML or an external link', async () => {
  const malicious = wiki();
  malicious.ontology.sources[0].name = 'token=PRIVATE_WIKI_SECRET';
  malicious.ontology.pages[0].title = '<img src=x onerror=alert(1)> token=PRIVATE_PAGE_SECRET';
  malicious.ontology.pages[0].slug = 'https://evil.example/target';
  const { container } = await setup([malicious]);
  expect(container.textContent).not.toMatch(/PRIVATE_WIKI_SECRET|PRIVATE_PAGE_SECRET/);
  expect(container.querySelector('[data-audit-ontology] img')).toBeNull();
  for (const link of container.querySelectorAll('[data-audit-ontology] a'))
    expect(link.getAttribute('href')).toMatch(/^\/remote-knowledge\?/);
});
