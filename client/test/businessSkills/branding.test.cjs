const React = require('react');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const { render, cleanup, screen, fireEvent, waitFor } = require('@testing-library/react');
const { MemoryRouter, Routes, Route } = require('react-router-dom');
const { FormProvider, useForm } = require('react-hook-form');
const { I18nextProvider } = require('react-i18next');
const i18next = require('i18next');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');

window.matchMedia = (media) => ({
  matches: false,
  media,
  addEventListener() {},
  removeEventListener() {},
});
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
jestApi.mock('~/hooks', () => ({
  useLocalize: jestApi.requireActual('../../src/hooks/useLocalize').default,
  useAuthContext: () => ({ user: { id: 'author', tenantId: 'tenant' } }),
}));
jestApi.mock('~/utils', () => ({ cn: jestApi.requireActual('../../src/utils/cn').default }));
jestApi.mock('~/components/Chat/Menus/OpenSidebar', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => <div>{children}</div>,
}));
jestApi.mock('~/hooks/Nav/useDraftBlocker', () => ({
  __esModule: true,
  default: () => ({ state: 'unblocked' }),
}));
jestApi.mock('~/data-provider', () => {
  const skill = {
    _id: 'pack-id',
    createdBy: 'author',
    name: '用户的 Skill 原名',
    description: '用户保存的技能描述',
    status: 'ACTIVE',
    draftRevisionId: 'draft-id',
  };
  const detail = {
    skill,
    draft: {
      instructions: '# 用户保存的 Skill 方法',
      routingDescriptor: '保持原有任务路由说明',
      requiredCapabilities: [],
      resources: [],
    },
  };
  const mutation = { mutateAsync: jestApi.fn(async () => detail), isLoading: false };
  return {
    useBusinessSkillsQuery: jestApi.fn(() => ({ isSuccess: true, data: { skills: [skill] } })),
    useBusinessSkillQuery: () => ({ data: detail }),
    useBusinessSkillCapabilitiesQuery: () => ({ data: { capabilities: [] } }),
    useBusinessSkillContextDimensionsQuery: () => ({ data: { dimensions: [] } }),
    useBusinessSkillBindingSummariesQuery: () => ({ data: { skills: [] } }),
    ...Object.fromEntries(
      [
        'CreateBusinessSkill',
        'DeleteBusinessSkill',
        'UpdateBusinessSkill',
        'PublishBusinessSkill',
        'DisableBusinessSkill',
        'EnableBusinessSkill',
        'DiscardBusinessSkillDraft',
        'CreateBusinessSkillContextDimension',
        'DisableBusinessSkillContextDimension',
        'UpdateBusinessSkillContextDimension',
      ].map((name) => [`use${name}Mutation`, () => mutation]),
    ),
  };
});
const Editor = require('../../src/components/BusinessSkills/BusinessSkillsView').default;
const { BackToAssistant } = require('../../src/components/BusinessSkills/Header');
const Bindings = require('../../src/components/SidePanel/Agents/BusinessSkillBindings').default;
const Summary = require('../../src/components/Agents/Center/ConfigurationSummary').default;
const { skillSaveErrorMessage } = require('../../src/components/BusinessSkills/draft');
const { businessSkillBindingErrorKey } = require('../../src/components/BusinessSkills/copy');
const provider = require('~/data-provider');

async function show(language, children) {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: language,
    fallbackLng: 'en',
    initImmediate: false,
    resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
  });
  return { i18n, ...render(<I18nextProvider i18n={i18n}>{children}</I18nextProvider>) };
}
afterEach(() => {
  cleanup();
  jestApi.clearAllMocks();
});

test.each([
  ['zh-Hans', 'TENANT'],
  ['zh-Hans', 'PLATFORM'],
  ['en', 'TENANT'],
  ['en', 'PLATFORM'],
])(
  '%s %s editor uses Agent Orchestration without rewriting saved fields or scope',
  async (language, scope) => {
    const copy = language === 'en' ? en : zh;
    await show(
      language,
      <MemoryRouter
        initialEntries={[`/business-skills/pack-id?scope=${scope}`]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Routes>
          <Route path="/business-skills/:skillId" element={<Editor scope={scope} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(
      screen.getByRole('heading', { name: copy.com_ui_rateweave_hero_title, level: 2 }),
    ).toBeTruthy();
    const back = screen.getByRole('button', {
      name:
        scope === 'PLATFORM'
          ? copy.com_ui_rateweave_back_official
          : copy.com_ui_rateweave_back_assistant,
    });
    expect(back.closest('.rateweave-domain-hero')).toBeNull();
    expect(
      screen.queryByRole('button', { name: copy.com_ui_business_skills_scope_tenant }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: copy.com_ui_business_skills_scope_platform }),
    ).toBeNull();
    expect(screen.getByText(copy.com_ui_rateweave_hero_description)).toBeTruthy();
    expect(screen.getByLabelText(copy.com_ui_business_skills_packs).textContent).toContain(
      copy.com_ui_business_skills_packs,
    );
    expect(
      screen.getByRole('heading', { name: copy.com_ui_business_skills_instructions }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: copy.com_ui_business_skills_supplemental_rules }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.com_ui_business_skills_publish })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: copy.com_ui_business_skills_manage_capabilities }),
    ).toBeTruthy();
    expect(
      screen.getByRole('textbox', { name: copy.com_ui_business_skills_name_required }).value,
    ).toBe('用户的 Skill 原名');
    expect(screen.getByLabelText(copy.com_ui_business_skills_instructions).value).toBe(
      '# 用户保存的 Skill 方法',
    );
    expect(provider.useBusinessSkillsQuery).toHaveBeenCalledWith({ enabled: true, scope });
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_business_skills_create }));
    expect(screen.getByRole('dialog').textContent).toContain(copy.com_ui_business_skills_create);
    expect(screen.getByRole('dialog').textContent).toContain(
      copy.com_ui_business_skills_name_required,
    );
  },
);

test('back button preserves the agent editor return destination', async () => {
  await show(
    'zh-Hans',
    <MemoryRouter initialEntries={['/business-skills?returnTo=%2Fassistants%2Fagent-1%2Fedit']}>
      <Routes>
        <Route path="/business-skills" element={<BackToAssistant />} />
        <Route path="/assistants/:id/edit" element={<div>返回编辑</div>} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_rateweave_back_assistant }));
  expect(screen.getByText('返回编辑')).toBeTruthy();
});

test('official return destination survives plan and capability navigation', async () => {
  const useRateWeaveNavigation = require('../../src/components/BusinessSkills/navigation').default;
  const { useLocation } = require('react-router-dom');
  function Page() {
    const navigate = useRateWeaveNavigation();
    const location = useLocation();
    return (
      <>
        <BackToAssistant />
        <output data-testid="route">{location.pathname + location.search}</output>
        <button onClick={() => navigate('/business-skills/plan-2')}>plan</button>
        <button onClick={() => navigate('/business-skills?tab=capabilities')}>capabilities</button>
      </>
    );
  }
  await show(
    'zh-Hans',
    <MemoryRouter
      initialEntries={[
        '/business-skills?scope=PLATFORM&returnTo=%2Fofficial-platform%3Ftab%3Dagents',
      ]}
    >
      <Routes>
        <Route path="/business-skills/*" element={<Page />} />
        <Route path="/official-platform" element={<div>官方智能体列表</div>} />
      </Routes>
    </MemoryRouter>,
  );
  for (const action of ['plan', 'capabilities']) {
    fireEvent.click(screen.getByRole('button', { name: action }));
    const location = new URL(screen.getByTestId('route').textContent, 'http://localhost');
    expect(location.searchParams.get('scope')).toBe('PLATFORM');
    expect(location.searchParams.get('returnTo')).toBe('/official-platform?tab=agents');
  }
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_rateweave_back_official }));
  expect(screen.getByText('官方智能体列表')).toBeTruthy();
});

function AssistantBindings() {
  const methods = useForm({ defaultValues: { skillBindings: [] } });
  return (
    <FormProvider {...methods}>
      <Bindings />
      <output data-testid="bindings-value">{JSON.stringify(methods.watch('skillBindings'))}</output>
    </FormProvider>
  );
}

test.each(['zh-Hans', 'en'])(
  '%s assistant association preserves BusinessSkill IDs',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    await show(language, <AssistantBindings />);
    expect(
      screen.getByRole('heading', { name: copy.com_ui_business_skills_associate }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() =>
      expect(screen.getByTestId('bindings-value').textContent).toBe('[{"skillId":"pack-id"}]'),
    );
    expect(screen.getByText('用户的 Skill 原名')).toBeTruthy();
  },
);

test.each(['zh-Hans', 'en'])(
  '%s summary distinguishes Domain Packs from native Skill copy',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    await show(language, <Summary skills={[{ name: null, status: 'UNAVAILABLE' }]} />);
    expect(screen.getByRole('heading', { name: copy.com_ui_business_skills_bound })).toBeTruthy();
    expect(screen.getByText(copy.com_ui_business_skills_unavailable)).toBeTruthy();
    expect(copy.com_ui_skill_unavailable).toBe(
      language === 'en' ? 'Unavailable skill' : '技能不可用',
    );
    expect(copy.com_ui_skill_running).not.toMatch(/智能体编排|Domain Pack|领域方案/);
  },
);

test.each(['zh-Hans', 'en'])(
  '%s maps known BusinessSkill errors without changing arbitrary details',
  async (language) => {
    const i18n = i18next.createInstance();
    const copy = language === 'en' ? en : zh;
    await i18n.init({ lng: language, resources: { [language]: { translation: copy } } });
    const localize = (key, options) => i18n.t(key, options);
    expect(
      skillSaveErrorMessage(
        { response: { data: { message: 'Skill name is required' } } },
        'fallback',
        localize,
      ),
    ).toBe(copy.com_ui_business_skills_name_needed);
    expect(
      skillSaveErrorMessage(
        { response: { data: { message: 'User Skill filename: SKILL.md' } } },
        'fallback',
        localize,
      ),
    ).toBe('User Skill filename: SKILL.md');
    expect(localize(businessSkillBindingErrorKey('ASSISTANT_SKILL_LIMIT'))).toBe(
      copy.com_ui_business_skills_binding_limit,
    );
    expect(businessSkillBindingErrorKey('CONFIGURATION_CONFLICT')).toBeUndefined();
  },
);
