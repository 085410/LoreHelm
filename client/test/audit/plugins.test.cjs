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
jestApi.mock('~/utils', () => ({ cn: (...parts) => parts.filter(Boolean).join(' ') }));
const Audit = require('../../src/components/Chat/Messages/Content/ExecutionDetails').default;
const { mergeExecutionTrace, readExecutionTrace } = require('@lorehelm/data-provider');
const item = (id, stage, status, reason) => ({
  id: 'plugin:' + id + ':' + stage,
  sequence: id,
  type: 'PLUGIN',
  status,
  title: 'Fixture Plugin',
  shortSummary: reason ?? stage,
  timestamp: '2026-10-16T12:00:00Z',
  toolCallId: 'call-' + id,
  executed: false,
  responsibilityHint: 'LOREHELM_RUNTIME',
  entities: [],
  facts: [],
  plugin: {
    source: 'PERSONAL_PLUGIN',
    installationId: 'installation',
    version: '1.0.0',
    digest: 'a'.repeat(64),
    stage,
    reason,
  },
});
const trace = (events) => ({
  version: 1,
  runId: 'fixture',
  requestId: 'request',
  messageId: 'answer',
  conversationId: 'chat',
  startedAt: '2026-10-16T12:00:00Z',
  status: 'COMPLETED',
  revision: events.length,
  truncated: false,
  events,
});
afterEach(cleanup);
test.each(['zh-Hans', 'en'])(
  '%s audit restores plugin activity independently and does not invent execution',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: language,
      fallbackLng: 'en',
      initImmediate: false,
      resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
    });
    const events = [
      item(1, 'CANDIDATE', 'DISCOVERED'),
      item(2, 'SELECTION', 'DISCOVERED', 'MODEL_TOOL_REQUEST'),
      item(3, 'ACTIVATION', 'SUCCESS_WITH_DATA', 'INSTRUCTIONS_LOADED_NO_EXECUTION'),
    ];
    const persisted = JSON.parse(JSON.stringify(trace(events)));
    const view = render(
      <I18nextProvider i18n={i18n}>
        <Audit trace={persisted} isSubmitting={false} toolCallCount={0} />
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_audit_title }));
    const activity = view.container.querySelector('[data-plugin-activity]');
    expect(activity.textContent).toContain('Fixture Plugin');
    expect(activity.textContent).toContain('1.0.0');
    expect(activity.querySelector('h4').textContent).toBe(
      `${copy.com_ui_plugins_skill_name}: Fixture Plugin`,
    );
    expect(activity.textContent).toContain(`${copy.com_ui_plugins_version}: 1.0.0`);
    expect(activity.textContent).toContain(copy.com_ui_plugins_no_execution);
    expect(screen.getByRole('heading', { name: copy.com_ui_plugins_personal })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: copy.com_ui_audit_routes })).toBeNull();
    expect(activity.textContent).not.toContain('a'.repeat(64));
    const blocked = item(4, 'EXECUTION', 'BLOCKED', 'EXECUTION_BACKEND_NOT_CONFIGURED');
    const updated = mergeExecutionTrace(readExecutionTrace(persisted), {
      ...trace([blocked]),
      revision: 4,
    });
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <Audit trace={updated} isSubmitting={false} toolCallCount={0} />
      </I18nextProvider>,
    );
    expect(screen.getByRole('status').textContent).toBe(copy.com_ui_plugins_backend_missing);
    expect(mergeExecutionTrace(updated, { ...trace([blocked]), revision: 4 }).events).toHaveLength(
      4,
    );
  },
);
test('candidates remain expandable and are not displayed as model-selected activity', async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: 'en', initImmediate: false, resources: { en: { translation: en } } });
  const view = render(
    <I18nextProvider i18n={i18n}>
      <Audit
        trace={trace([item(1, 'CANDIDATE', 'DISCOVERED')])}
        isSubmitting={false}
        toolCallCount={0}
      />
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: en.com_ui_audit_title }));
  expect(view.container.querySelector('[data-plugin-activity]')).toBeNull();
  expect(screen.getByText(/Candidate plugins \(1\)/)).toBeTruthy();
});

test.each(['zh-Hans', 'en'])(
  '%s personal execution without MCP does not claim no actual execution',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: language,
      fallbackLng: 'en',
      initImmediate: false,
      resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
    });
    const execution = { ...item(2, 'EXECUTION', 'SUCCESS_WITH_DATA'), executed: true };
    const view = render(
      <I18nextProvider i18n={i18n}>
        <Audit trace={trace([execution])} isSubmitting={false} toolCallCount={0} />
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_audit_title }));
    expect(screen.getByText(copy.com_ui_audit_no_other_calls)).toBeTruthy();
    expect(screen.queryByText(copy.com_ui_audit_no_calls)).toBeNull();
    expect(view.container.querySelector('[data-plugin-activity]')).toBeTruthy();
  },
);
