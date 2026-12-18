/* global jest */
const { test, expect, afterEach, describe } = require('@jest/globals');
const React = require('react');
jest.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-Hans' } }) }));
const { render, screen, cleanup, fireEvent } = require('@testing-library/react');
window.matchMedia = (query) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
});
let mockState = { data: undefined, isLoading: false, isError: false, refetch: jest.fn() };
const mockQuery = jest.fn(() => mockState);
jest.mock('@tanstack/react-query', () => ({ useQuery: (...args) => mockQuery(...args) }));
jest.mock('@lorehelm/data-provider', () => ({
  QueryKeys: { assistantOverview: 'assistant-overview' },
  dataService: { getAssistantOverview: jest.fn() },
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) =>
    options?.defaultValue ??
    require('../../src/locales/en/translation.json')[key]?.replace(
      '{{count}}',
      options?.count ?? 0,
    ),
  useAuthContext: () => ({ user: { id: 'viewer', tenantId: 'tenant' } }),
}));
const { OverviewCard, default: Panel } = require('../../src/components/Chat/Overview');
const { default: ReviewNotice } = require('../../src/components/Chat/ReviewNotice');
const { CatalogCardMeta } = require('../../src/components/BusinessSkills/timestamps');
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  mockState = { data: undefined, isLoading: false, isError: false, refetch: jest.fn() };
});
const fixture = {
  status: 'READY',
  scopes: [{ name: '业务地区', values: ['湖南', '湖北', '新疆'] }],
  skills: [{ name: '趋势分析', description: '分析实际取得的数据', availability: 'AVAILABLE' }],
  knowledge: [{ name: '大气知识库', description: '标准与规范' }],
};
describe('assistant capability landing card', () => {
  test('maintenance warning is consolidated and recovery modal opens on a blocked turn', () => {
    render(
      <OverviewCard
        overview={{
          ...fixture,
          maintenance: { blocked: true },
          skills: [
            {
              name: '受影响技能',
              availability: 'UNAVAILABLE',
              reason: 'CONTRACT_MISMATCH',
              requiresManualUpdate: true,
              toolContractIssues: [
                {
                  providerName: '湖北 MCP',
                  toolName: 'query_air_quality',
                  diffs: [],
                  compatible: false,
                },
              ],
            },
          ],
        }}
      />,
    );
    expect(screen.getAllByText('查看工具接口不一致详情')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('暂时无法继续对话');
    fireEvent.click(screen.getByRole('button', { name: '查看差异与处理方式' }));
    expect(screen.getByRole('dialog').textContent).toContain('移除已废弃的工具');
    fireEvent.click(screen.getByRole('button', { name: '知道啦，联系管理员' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
    const view = render(<ReviewNotice autoOpen={false} />);
    view.rerender(<ReviewNotice autoOpen />);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  test('directory card displays the human update badge without replacing its date', () => {
    render(<CatalogCardMeta requiresManualUpdate updatedAt="2026-10-10T09:00:00Z" />);
    expect(screen.getByRole('status').textContent).toBe('需人工更新');
    expect(document.querySelector('time').textContent).toBe('2026-10-10');
  });
  test('renders four friendly sections, authorized scope and factual caveat', () => {
    render(<OverviewCard overview={fixture} />);
    for (const text of [
      '湖南',
      '湖北',
      '新疆',
      'Associated Domain Packs',
      '趋势分析',
      '知识问答',
      '大气知识库',
    ])
      expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(/具体指标、时间范围/)).toBeTruthy();
    expect(screen.queryByText(/token|Schema|cap\./)).toBeNull();
  });
  test('partial and unavailable states remain clear without claiming no data', () => {
    render(<OverviewCard overview={{ ...fixture, status: 'PARTIAL' }} />);
    expect(screen.getByRole('status').textContent).toContain('暂未核验完整');
    cleanup();
    render(<OverviewCard overview={{ ...fixture, status: 'UNAVAILABLE' }} />);
    expect(screen.getByRole('status').textContent).toContain('仍然可以直接');
  });
  test('safe text cannot inject markup from descriptions', () => {
    render(
      <OverviewCard
        overview={{
          ...fixture,
          skills: [
            {
              name: '分析',
              description: '<img src=x onerror=alert(1)>',
              availability: 'AVAILABLE',
            },
          ],
        }}
      />,
    );
    expect(document.querySelector('img')).toBeNull();
  });
  test('bound skills with failed dependencies remain visible with a public reason', () => {
    render(
      <OverviewCard
        overview={{
          ...fixture,
          status: 'PARTIAL',
          skills: [
            {
              name: '高值热点',
              description: '',
              availability: 'UNAVAILABLE',
              reason: 'CONTRACT_MISMATCH',
              unavailableToolCount: 6,
            },
          ],
        }}
      />,
    );
    expect(screen.getByText('高值热点')).toBeTruthy();
    expect(
      screen.getByText(/6 tools declared by this Domain Pack have inconsistent contracts/),
    ).toBeTruthy();
    expect(screen.getByText(/publishing alone cannot fix this/)).toBeTruthy();
    expect(screen.queryByText('原始数据获取')).toBeNull();
    expect(screen.queryByText('数据分析')).toBeNull();
  });
  test('cache is scoped to user tenant and assistant and revalidates on opening', () => {
    mockState.data = fixture;
    render(<Panel agentId="agent-1" />);
    expect(mockQuery.mock.calls[0][0]).toEqual([
      'assistant-overview',
      'viewer',
      'tenant',
      'agent-1',
    ]);
    expect(mockQuery.mock.calls[0][2]).toMatchObject({
      cacheTime: 0,
      refetchOnMount: 'always',
      refetchOnWindowFocus: true,
    });
  });
  test('contract details identify the exact MCP tool and declaration change with repair steps', () => {
    render(
      <OverviewCard
        overview={{
          ...fixture,
          status: 'PARTIAL',
          skills: [
            {
              name: '大气数据获取技能',
              description: '',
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
        }}
      />,
    );
    const entry = screen.getByText('查看工具接口不一致详情');
    const details = entry.closest('details');
    expect(details.open).toBe(false);
    fireEvent.click(entry);
    expect(details.open).toBe(true);
    expect(screen.getByText('Rate 湖北大气 MCP')).toBeTruthy();
    expect(screen.getByText('query_air_quality')).toBeTruthy();
    expect(screen.getByText('input.time_expression.default')).toBeTruthy();
    expect(screen.getByText('未声明')).toBeTruthy();
    expect(screen.getByText('"当前"')).toBeTruthy();
    expect(screen.getByText(/管理员先在 MCP 管理中通过连接测试刷新工具目录/)).toBeTruthy();
    expect(screen.queryByText(/mappingId|providerId|inputSchema/)).toBeNull();
  });
  test('older overview payloads explain unavailable diagnostics without guessing a tool', () => {
    render(
      <OverviewCard
        overview={{
          ...fixture,
          skills: [{ name: '获取技能', availability: 'UNAVAILABLE', reason: 'CONTRACT_MISMATCH' }],
        }}
      />,
    );
    expect(screen.getByText(/暂未取得具体差异/)).toBeTruthy();
    expect(screen.queryByText('query_air_quality')).toBeNull();
  });
  test('loading and error cards do not disable message input', () => {
    mockState.isLoading = true;
    render(<Panel agentId="agent-1" />);
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('正在整理助手能力');
    cleanup();
    mockState = { isError: true, isLoading: false, refetch: jest.fn() };
    render(<Panel agentId="agent-1" />);
    expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('不影响继续提问');
  });
});
