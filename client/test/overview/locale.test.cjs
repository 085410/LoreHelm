/* global jest */
const { test, expect, afterEach, describe } = require('@jest/globals');
const React = require('react');
const i18next = require('i18next');
const { I18nextProvider } = require('react-i18next');
const { render, screen, cleanup } = require('@testing-library/react');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');
jest.mock('@tanstack/react-query', () => ({ useQuery: jest.fn() }));
jest.mock('@lorehelm/data-provider', () => ({ dataService: {}, QueryKeys: {} }));
jest.mock('~/hooks', () => ({
  useLocalize: jest.requireActual('../../src/hooks/useLocalize').default,
  useAuthContext: jest.fn(),
}));
const { OverviewCard } = require('../../src/components/Chat/Overview');
const overview = {
  status: 'READY',
  scopes: [{ name: '业务地区', values: ['新疆'] }],
  skills: [
    {
      name: '趋势分析',
      description: '分析 PM2.5、O3 与 AQI 的真实趋势',
      availability: 'AVAILABLE',
    },
    {
      name: '查询',
      description: 'Fetch hourly air quality data from authorized sources.',
      availability: 'AVAILABLE',
    },
  ],
  knowledge: [{ name: '大气知识库', description: 'Search documents and standards.' }],
};
afterEach(cleanup);
describe('assistant overview language preference', () => {
  async function show(language, data = overview) {
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: language,
      fallbackLng: 'en',
      resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
      initImmediate: false,
    });
    render(
      <I18nextProvider i18n={i18n}>
        <OverviewCard overview={data} />
      </I18nextProvider>,
    );
    return i18n;
  }
  test('Chinese uses translated skill UI and avoids English prose', async () => {
    await show('zh-Hans');
    expect(screen.getByText('已关联领域方案')).toBeTruthy();
    expect(screen.getByText(/认识一下/)).toBeTruthy();
    expect(screen.queryByText('Data analysis')).toBeNull();
    expect(screen.queryByText(/Fetch hourly/)).toBeNull();
    expect(screen.queryByText(/Search documents/)).toBeNull();
    expect(screen.getByText('按任务使用领域方法及其声明的业务能力。')).toBeTruthy();
    expect(screen.getByText('分析 PM2.5、O3 与 AQI 的真实趋势')).toBeTruthy();
  });
  test('contract failure explains the repair order in Chinese without telling users to republish the assistant', async () => {
    await show('zh-Hans', {
      ...overview,
      skills: [
        {
          name: '测试技能',
          availability: 'PARTIAL',
          reason: 'CONTRACT_MISMATCH',
          unavailableToolCount: 6,
        },
      ],
    });
    expect(screen.getByText(/该领域方案有 6 个工具的接口声明不一致/)).toBeTruthy();
    expect(screen.getByText(/仅重新发布领域方案无法修复/)).toBeTruthy();
    expect(screen.queryByText(/Capability dependencies unavailable/)).toBeNull();
  });
  test('English preference retains English UI and configured description', async () => {
    await show('en');
    expect(screen.getByText('Associated Domain Packs')).toBeTruthy();
    expect(screen.getByText(/Fetch hourly/)).toBeTruthy();
    expect(screen.getByText(/Search documents/)).toBeTruthy();
  });
  test.each(['zh-Hans', 'en'])(
    '%s explains confirmed tool authorization denial with an administrator recovery step',
    async (language) => {
      await show(language, {
        ...overview,
        status: 'PARTIAL',
        skills: [
          {
            name: '测试技能',
            description: '',
            availability: 'UNAVAILABLE',
            reason: 'AUTHORIZATION_DENIED',
          },
        ],
      });
      const notice = screen.getByText(
        language === 'zh-Hans'
          ? /当前账号暂未获得该领域方案所需工具的调用权限/
          : /does not yet have permission/,
      );
      expect(notice.textContent).toMatch(
        language === 'zh-Hans' ? /MCP 权限管理/ : /MCP Permissions/,
      );
      expect(notice.textContent).toMatch(
        language === 'zh-Hans' ? /刷新页面再试/ : /refresh this page/,
      );
      expect(
        screen.queryByText(/暂未能确认该领域方案依赖|Capability dependencies could not/),
      ).toBeNull();
      expect(screen.queryByText(/接口声明不一致|inconsistent contracts/)).toBeNull();
    },
  );
  test.each([
    ['zh-Hans', 'UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE'],
    ['zh-Hans', 'UNAVAILABLE', 'VERIFICATION_FAILED'],
    ['zh-Hans', 'PARTIAL', 'DEPENDENCY_UNAVAILABLE'],
    ['en', 'UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE'],
  ])(
    '%s %s %s includes possible tool authorization and a recovery step',
    async (language, availability, reason) => {
      await show(language, {
        ...overview,
        status: 'PARTIAL',
        skills: [{ name: '测试技能', description: '', availability, reason }],
      });
      const notice = screen.getByText(
        language === 'zh-Hans'
          ? /可能缺少助手底层工具的执行权限/
          : /may lack permission to execute the assistant's underlying tools/,
      );
      expect(notice.textContent).toMatch(
        language === 'zh-Hans' ? /MCP 权限管理/ : /MCP Permissions/,
      );
      expect(notice.textContent).toMatch(
        language === 'zh-Hans'
          ? /当前账号的服务使用权限及工具授权/
          : /server access and tool grants for your account/,
      );
      expect(notice.textContent).toMatch(
        language === 'zh-Hans' ? /刷新页面再试/ : /refresh this page/,
      );
      expect(screen.queryByText(/当前账号暂未获得|does not yet have permission/)).toBeNull();
    },
  );
  test('shows a named dependency and the count when the service is unauthorized', async () => {
    await show('zh-Hans', {
      ...overview,
      skills: [
        {
          name: '智慧站房查询',
          availability: 'UNAVAILABLE',
          reason: 'AUTHORIZATION_DENIED',
          mcpDependencies: [
            {
              serviceName: 'LoreHelm 湖南空气智慧站房',
              toolCount: 11,
              issues: [{ reason: 'SERVER_NOT_AUTHORIZED', count: 11 }],
            },
          ],
        },
      ],
    });
    expect(screen.getByText(/LoreHelm 湖南空气智慧站房.*11 个查询工具暂不可用/)).toBeTruthy();
    expect(screen.queryByText('查看工具名称')).toBeNull();
    expect(screen.queryByText(/当前账号暂未获得该领域方案/)).toBeNull();
  });
  test('Chinese contract details use Chinese labels even before automated locale translation', async () => {
    await show('zh-Hans', {
      ...overview,
      skills: [
        {
          name: '大气数据获取技能',
          availability: 'PARTIAL',
          reason: 'CONTRACT_MISMATCH',
          unavailableToolCount: 1,
          toolContractIssues: [
            {
              providerName: 'Rate 湖北大气 MCP',
              toolName: 'query_air_quality',
              reason: 'FINGERPRINT_MISMATCH',
              compatible: false,
              diffs: [
                {
                  kind: 'UNKNOWN',
                  path: 'input.time_expression.default',
                  breaking: true,
                  before: '未声明',
                  after: '"当前"',
                },
              ],
            },
          ],
        },
      ],
    });
    expect(screen.getByText('查看工具接口不一致详情')).toBeTruthy();
    expect(screen.getByText('原声明')).toBeTruthy();
    expect(screen.getByText('当前声明')).toBeTruthy();
    expect(screen.queryByText('Previous declaration')).toBeNull();
  });
});
