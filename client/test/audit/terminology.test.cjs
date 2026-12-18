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
const { pendingProgress } = require('../../src/components/Chat/Messages/ui/progress');
const { auditProductText } = require('../../src/components/Chat/Messages/Content/terminology');

const event = (id, extra = {}) => ({
  id: String(id),
  sequence: id,
  type: 'SKILL',
  status: 'DISCOVERED',
  title: 'Skill 路由',
  shortSummary: '命中 1 个 Skill；主辅顺序来自后端路由结果',
  timestamp: '2026-10-16T08:00:00Z',
  responsibilityHint: 'LOREHELM_RUNTIME',
  entities: [],
  facts: [],
  ...extra,
});
const trace = (events, status = 'COMPLETED') => ({
  version: 1,
  runId: 'run',
  requestId: 'request',
  startedAt: '2026-10-16T08:00:00Z',
  revision: events.length,
  status,
  truncated: false,
  events,
});
async function languageContext(language) {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: language,
    fallbackLng: 'en',
    initImmediate: false,
    resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
  });
  return { i18n, localize: (key, options) => i18n.t(key, options) };
}
afterEach(cleanup);

test.each(['zh-Hans', 'en'])('%s scope diagnostics and stored business labels use orchestration terminology', async (language) => {
  const copy = language === 'en' ? en : zh;
  const { localize } = await languageContext(language);
  for (const title of ['Skill 指令装配', '编排方案指令装配'])
    expect(auditProductText(event(1, { title }), 'title', localize)).toBe(copy.com_ui_audit_pack_assembly);
  expect(auditProductText(event(1, { shortSummary: '命中 2 个编排方案；主辅顺序来自后端路由结果' }), 'shortSummary', localize)).toBe(localize('com_ui_audit_pack_matched', { count: 2 }));
  for (const [reason, key] of [['NO_ACTIVE_ORCHESTRATION', 'com_ui_audit_no_active_plan'], ['OUTSIDE_CURRENT_SCOPE', 'com_ui_audit_tool_outside_scope'], ['OUTSIDE_SKILL', 'com_ui_audit_tool_outside_scope']]) {
    const recorded = event(2, { type: 'TOOL', title: 'User tool name', shortSummary: '工具不在当前 Skill 授权清单中；未执行上游调用', facts: [{ key: 'reason', value: reason }] });
    const before = JSON.stringify(recorded);
    expect(auditProductText(recorded, 'shortSummary', localize)).toBe(copy[key]);
    expect(auditProductText(recorded, 'title', localize)).toBe('User tool name');
    expect(JSON.stringify(recorded)).toBe(before);
  }
  expect(copy.com_ui_plugins_personal).not.toMatch(/Skill 方案|Skill Plans|编排方案/);
  expect(copy.com_ui_audit_routes).toContain(language === 'en' ? 'Agent Orchestration' : '智能体编排');
});

test.each(['zh-Hans', 'en'])(
  '%s audit distinguishes business, native and mixed routes without changing recorded data',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const { i18n } = await languageContext(language);
    const business = event(1, {
      entities: [{ kind: 'SKILL', id: 'business', name: '用户的业务 Skill 原名' }],
    });
    const native = event(2, {
      title: '模型选择 Skill',
      shortSummary: '用户的 SKILL.md 说明',
      entities: [{ kind: 'SKILL', id: 'native', name: '原生技能文件名' }],
      facts: [{ key: 'selectionSource', value: 'MODEL_SKILL_TOOL' }],
    });
    const show = (value) => (
      <I18nextProvider i18n={i18n}>
        <Audit trace={value} isSubmitting={false} toolCallCount={0} />
      </I18nextProvider>
    );
    const businessTrace = trace([business]);
    const nativeTrace = trace([native]);
    const mixedTrace = trace([business, native]);
    const before = JSON.stringify([businessTrace, nativeTrace, mixedTrace]);
    const view = render(show(businessTrace));
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_audit_title }));
    expect(view.container.querySelector('[data-audit-skill-heading]').textContent).toBe(
      copy.com_ui_audit_routes,
    );
    expect(view.container.querySelector('[data-audit-route="business"]').textContent).toContain(
      `${copy.com_ui_audit_skill_label}用户的业务 Skill 原名`,
    );
    view.rerender(show(nativeTrace));
    expect(view.container.querySelector('[data-audit-skill-heading]').textContent).toBe(
      copy.com_ui_audit_native_routes,
    );
    expect(view.container.querySelector('[data-audit-route="native"]').textContent).toContain(
      `${copy.com_ui_audit_native_skill_label}原生技能文件名`,
    );
    view.rerender(show(mixedTrace));
    expect(view.container.querySelector('[data-audit-skill-heading]').textContent).toBe(
      copy.com_ui_audit_mixed_routes,
    );
    expect(JSON.stringify([businessTrace, nativeTrace, mixedTrace])).toBe(before);
  },
);

test.each(['zh-Hans', 'en'])(
  '%s waiting and failure copy maps only known BusinessSkill product messages',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const { i18n, localize } = await languageContext(language);
    const running = trace(
      [
        event(1, {
          status: 'RUNNING',
          title: '技能匹配',
          shortSummary: '已收到请求，正在选择适用的技能',
        }),
      ],
      'RUNNING',
    );
    expect(pendingProgress(running, localize)).toMatchObject({
      title: copy.com_ui_audit_pack_matching,
      summary: copy.com_ui_audit_pack_selecting,
      finished: false,
    });
    const failure = event(2, {
      status: 'FAILED',
      shortSummary: '未命中 Skill，使用默认执行流程',
    });
    const view = render(
      <I18nextProvider i18n={i18n}>
        <Audit trace={trace([failure])} isSubmitting={false} toolCallCount={0} />
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_audit_title }));
    const issues = view.container.querySelector('[data-audit-issues]');
    expect(issues.textContent).toContain(copy.com_ui_audit_pack_routing);
    expect(issues.textContent).toContain(copy.com_ui_audit_pack_no_match);
    expect(auditProductText(event(3), 'shortSummary', localize)).toBe(
      localize('com_ui_audit_pack_matched', { count: 1 }),
    );
    const native = event(4, { title: '模型选择 Skill', shortSummary: 'SKILL.md 原始说明' });
    expect(auditProductText(native, 'title', localize)).toBe('模型选择 Skill');
    expect(auditProductText(native, 'shortSummary', localize)).toBe('SKILL.md 原始说明');
    const custom = event(5, { shortSummary: '用户自定义 Skill 内容' });
    expect(auditProductText(custom, 'shortSummary', localize)).toBe(custom.shortSummary);
    const tool = event(6, { type: 'TOOL', title: 'Skill 路由' });
    expect(auditProductText(tool, 'title', localize)).toBe('Skill 路由');
  },
);
