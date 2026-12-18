const React = require('react');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const { render, screen, cleanup } = require('@testing-library/react');
const { I18nextProvider } = require('react-i18next');
const i18next = require('i18next');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');
jestApi.mock('~/hooks', () => ({
  useLocalize: jestApi.requireActual('../../src/hooks/useLocalize').default,
}));
const Activities = require('../../src/components/Chat/Messages/Content/Plugins').default;
const Status = require('../../src/components/Plugins/Status').default;
afterEach(cleanup);
async function show(language, element) {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: language,
    fallbackLng: 'en',
    resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
    interpolation: { escapeValue: false },
  });
  return render(<I18nextProvider i18n={i18n}>{element}</I18nextProvider>);
}
const event = (stage, status, executed = false, extra = {}) => ({
  id: stage + status,
  title: 'Fixture document skill',
  timestamp: '2026-10-17T00:00:00Z',
  sequence: 1,
  type: 'PLUGIN',
  status,
  executed,
  facts: [],
  entities: [],
  shortSummary: '',
  plugin: {
    source: 'PERSONAL_PLUGIN',
    installationId: 'fixture',
    version: '1.0.0',
    stage,
    ...extra,
  },
});
test.each(['en', 'zh-Hans'])(
  '%s sealed task refusal remains distinct from execution and file delivery',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const view = await show(
      language,
      <Activities
        events={[
          event('SELECTION', 'DISCOVERED'),
          event('ACTIVATION', 'SUCCESS_WITH_DATA'),
          event('EXECUTION', 'BLOCKED', false, { reason: 'SANDBOX_TASK_CLOSED' }),
        ]}
      />,
    );
    expect(view.container.textContent).toContain(copy.com_ui_plugins_task_closed);
    expect(view.container.textContent).toContain(copy.com_ui_plugins_no_execution);
    expect(view.container.textContent).toContain(copy.com_ui_plugins_not_delivered);
  },
);
test.each(['en', 'zh-Hans'])(
  '%s activation alone is not execution or delivery',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const view = await show(
      language,
      <Activities
        events={[event('SELECTION', 'DISCOVERED'), event('ACTIVATION', 'SUCCESS_WITH_DATA')]}
      />,
    );
    expect(view.container.textContent).toContain(copy.com_ui_plugins_no_execution);
    expect(view.container.textContent).toContain(copy.com_ui_plugins_not_delivered);
    expect(view.container.textContent).not.toContain(copy.com_ui_plugins_delivered);
  },
);
test.each(['en', 'zh-Hans'])(
  '%s lost execution receipt shows unconfirmed progress instead of not executed',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const view = await show(
      language,
      <Activities
        events={[
          {
            ...event('EXECUTION', 'FAILED', undefined, { reason: 'SANDBOX_EXECUTION_FAILED' }),
            executed: undefined,
            facts: [{ key: 'executionState', value: 'UNKNOWN' }],
          },
        ]}
      />,
    );
    expect(view.container.textContent).toContain(copy.com_ui_plugins_execution_unknown);
    expect(view.container.textContent).not.toContain(copy.com_ui_plugins_no_execution);
    expect(view.container.textContent).toContain(copy.com_ui_plugins_not_delivered);
  },
);
test.each(['en', 'zh-Hans'])(
  '%s separates failed correction, real execution and persisted delivery',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const view = await show(
      language,
      <Activities
        events={[
          event('SELECTION', 'DISCOVERED'),
          event('ACTIVATION', 'SUCCESS_WITH_DATA'),
          event('EXECUTION', 'FAILED', true, {
            reason: 'SKILL_EXECUTION_FAILED',
            errorSummary: 'NameError: missing_chart',
          }),
          {
            ...event('EXECUTION', 'SUCCESS_WITH_DATA', true, {
              reason: 'SKILL_EXECUTION_FINISHED',
            }),
            id: 'corrected',
          },
          event('ARTIFACT', 'PARTIAL', false, {
            reason: 'SKILL_ARTIFACT_PERSISTED',
            outputs: [{ fileId: 'bca3f817-2222-4333-a444-555555555555', filename: 'report.docx' }],
          }),
          event('DELIVERY', 'SUCCESS_WITH_DATA', false, { reason: 'SKILL_ATTACHMENT_PERSISTED' }),
        ]}
      />,
    );
    expect(view.container.textContent).toContain(copy.com_ui_plugins_delivered);
    expect(screen.getByText('NameError: missing_chart')).toBeTruthy();
    expect(screen.getByText('report.docx')).toBeTruthy();
    expect(view.container.textContent).toContain(
      copy.com_ui_plugins_execution_attempts.replace('{{count}}', '2'),
    );
  },
);
test.each(['en', 'zh-Hans'])(
  '%s execution readiness is separate from user permission and enablement',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const view = await show(
      language,
      <Status
        installation={{
          version: '1.0.0',
          enabled: false,
          runtimeStatus: 'EXECUTION_READY',
          backend: { codeExecutionAllowed: false },
        }}
      />,
    );
    expect(view.container.textContent).toContain(copy.com_ui_plugins_execution_ready);
    expect(view.container.textContent).toContain(copy.com_ui_plugins_execution_denied);
    expect(view.container.textContent).toContain(copy.com_ui_plugins_disabled);
    expect(view.container.textContent).not.toContain(copy.com_ui_plugins_execution_not_ready);
  },
);

test.each(['en', 'zh-Hans'])(
  '%s a repaired execution does not leave a stale failure warning',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    await show(
      language,
      <Activities
        events={[
          event('ACTIVATION', 'SUCCESS_WITH_DATA'),
          event('EXECUTION', 'FAILED', true, {
            reason: 'SKILL_EXECUTION_FAILED',
            errorSummary: 'previous attempt failed',
          }),
          {
            ...event('EXECUTION', 'SUCCESS_WITH_DATA', true, {
              reason: 'SKILL_EXECUTION_FINISHED',
            }),
            id: 'repair-complete',
            sequence: 3,
          },
          event('ARTIFACT', 'SUCCESS_WITH_DATA', false, { reason: 'SKILL_ARTIFACT_PERSISTED' }),
          event('DELIVERY', 'SUCCESS_WITH_DATA', false, { reason: 'SKILL_ATTACHMENT_PERSISTED' }),
        ]}
      />,
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('previous attempt failed')).toBeTruthy();
    expect(screen.getAllByText(new RegExp(copy.com_ui_plugins_delivered)).length).toBeGreaterThan(
      0,
    );
  },
);

test.each(['en', 'zh-Hans'])(
  '%s dependency and host readiness explain a blocked installation separately from enablement',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    await show(
      language,
      <Status
        installation={{
          version: '1.0.0',
          enabled: true,
          runtimeStatus: 'BLOCKED',
          backend: { codeExecutionAllowed: true },
          requirements: { reasons: ['DEPENDENCIES_UNVERIFIED', 'HOST_UNSUPPORTED'] },
        }}
      />,
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toContain(copy.com_ui_plugins_dependencies_unknown);
    expect(status.textContent).toContain(copy.com_ui_plugins_host_unsupported);
    expect(status.textContent).not.toContain(copy.com_ui_plugins_operation_failed);
    expect(screen.getByText(copy.com_ui_plugins_enabled)).toBeTruthy();
  },
);

test.each([
  ['SKILL_EXECUTION_TIMEOUT', 'com_ui_plugins_execution_timeout'],
  ['SANDBOX_BUSY', 'com_ui_plugins_busy'],
  ['SANDBOX_UNAVAILABLE', 'com_ui_plugins_backend_unavailable'],
  ['PLUGIN_CANCELLED', 'com_ui_plugins_cancelled'],
  ['SKILL_INPUT_INVALID', 'com_ui_plugins_input_invalid'],
  ['SKILL_ARTIFACT_FAILED', 'com_ui_plugins_artifact_failed'],
  ['PLUGIN_NOT_FOUND', 'com_ui_plugins_not_found'],
  ['PLUGIN_DISABLED', 'com_ui_plugins_disabled_reason'],
])('failed %s remains terminal and cannot claim delivery', async (reason, key) => {
  await show(
    'en',
    <Activities
      events={[
        event('ACTIVATION', 'SUCCESS_WITH_DATA'),
        event('EXECUTION', 'FAILED', reason === 'SKILL_EXECUTION_TIMEOUT', { reason }),
      ]}
    />,
  );
  expect(screen.getByRole('status').textContent).toBe(en[key]);
  expect(screen.getByText(new RegExp(en.com_ui_plugins_not_delivered))).toBeTruthy();
  expect(screen.queryByText(en.com_ui_plugins_execution_finished)).toBeNull();
  expect(screen.queryByText(en.com_ui_plugins_operation_failed)).toBeNull();
});

test('successful resource reading cannot repair an execution failure', async () => {
  await show(
    'en',
    <Activities
      events={[
        event('EXECUTION', 'FAILED', true, { reason: 'SKILL_EXECUTION_FAILED' }),
        event('RESOURCE', 'SUCCESS_WITH_DATA', false, {
          reason: 'INSTRUCTIONS_LOADED_NO_EXECUTION',
        }),
      ]}
    />,
  );
  expect(screen.getByRole('status').textContent).toBe(en.com_ui_plugins_execution_failed);
  expect(screen.queryByText(en.com_ui_plugins_delivered)).toBeNull();
});

test('success status without server execution evidence is not execution', async () => {
  const view = await show(
    'en',
    <Activities
      events={[event('EXECUTION', 'SUCCESS_NO_DATA', false, { reason: 'SKILL_EXECUTION_STARTED' })]}
    />,
  );
  expect(view.container.textContent).toContain(en.com_ui_plugins_no_execution);
  expect(view.container.textContent).not.toContain(
    en.com_ui_plugins_execution_attempts.replace('{{count}}', '1'),
  );
});
