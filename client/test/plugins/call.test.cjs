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
jestApi.mock('~/utils', () => ({ cn: (...parts) => parts.filter(Boolean).join(' ') }));
jestApi.mock('../../src/components/Chat/Messages/Content/Parts/Attachment', () => ({
  AttachmentGroup: () => null,
}));
jestApi.mock('../../src/components/Chat/Messages/Content/Parts/useToolCallState', () => ({
  __esModule: true,
  default: () => ({
    progress: 1,
    cancelled: false,
    hasError: false,
    hasOutput: false,
    showCode: false,
    toggleCode: () => {},
    expandStyle: {},
    expandRef: { current: null },
  }),
}));
const Call = require('../../src/components/Chat/Messages/Content/Parts/SkillCall').default;
afterEach(cleanup);
test.each(['zh-Hans', 'en'])(
  '%s personal tool cards do not claim native Skill execution or expose an ID as their caption',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: language,
      fallbackLng: 'en',
      initImmediate: false,
      resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
    });
    const show = (name) => (
      <I18nextProvider i18n={i18n}>
        <Call args={{ skillName: name }} initialProgress={1} isSubmitting={false} />
      </I18nextProvider>
    );
    const view = render(show('plugin:abcdefabcdefabcdefabcdef'));
    expect(screen.getByText(copy.com_ui_plugins_instruction_finished)).toBeTruthy();
    expect(view.container.textContent).not.toContain('abcdef');
    view.rerender(show('plugin:catalog'));
    expect(screen.getByText(copy.com_ui_plugins_catalog_finished)).toBeTruthy();
    view.rerender(show('native-method'));
    expect(screen.getByText(i18n.t('com_ui_skill_finished', { 0: 'native-method' }))).toBeTruthy();
  },
);
