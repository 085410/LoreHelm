const React = require('react');
const { jest: j, test, expect, afterEach } = require('@jest/globals');
const { render, screen, fireEvent, cleanup, waitFor, within } = require('@testing-library/react');
const { I18nextProvider } = require('react-i18next');
const { MemoryRouter } = require('react-router-dom');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const i18next = require('i18next');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');
const enablement = j.fn();
j.mock('@lorehelm/data-provider', () => {
  const actual = j.requireActual('@lorehelm/data-provider');
  return { ...actual, dataService: { ...actual.dataService, installHostedCloudMCP: j.fn() } };
});
j.mock('~/components/Plugins/hub.css', () => ({}));
j.mock('~/components/MCP/Cloud/market.css', () => ({}));
const marketQuery = j.fn();
let detail = {};
let businessAccess = false;
let management = {};
let market = { data: { listings: [], cache: 'FRESH' } };
let personal = { data: [], refetch: j.fn() };
let cloudMutation = { reset: j.fn(), mutate: j.fn(), mutateAsync: j.fn() };
let toolsQuery;
const toolQuery = j.fn((connection) => toolsQuery ?? { data: { ...connection, tools: [] } });
j.mock('~/hooks', () => ({
  useLocalize: j.requireActual('../../src/hooks/useLocalize').default,
  useHasAccess: () => businessAccess,
}));
j.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'alice', tenantId: 'tenant-a' } }),
}));
j.mock('@lorehelm/client', () => ({
  ...j.requireActual('../../../packages/client/src/components/OriginalDialog'),
  ...j.requireActual('../../../packages/client/src/components/Select'),
  ...j.requireActual('../../../packages/client/src/components/DropdownMenu'),
  ...j.requireActual('../../../packages/client/src/components/Switch'),
  CloseButton: j.requireActual('../../../packages/client/src/components/CloseButton').CloseButton,
  Button: (props) => React.createElement('button', props),
  Spinner: () => null,
  useMediaQuery: () => false,
  useToastContext: () => ({ showToast: () => {} }),
}));
j.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => React.createElement('div', {}, children),
}));
j.mock('~/components/Chat/Menus/OpenSidebar', () => ({ __esModule: true, default: () => null }));
j.mock('~/data-provider', () => ({
  useMCPEnablementQuery: (...args) => {
    enablement(...args);
    return { data: { management, servers: [] } };
  },
  useUpdateMCPEnablementMutation: () => ({ mutate: () => {} }),
}));
j.mock('~/components/MCP/Center/Organization', () => ({
  __esModule: true,
  default: () => React.createElement('div', {}, 'PRIVATE_ORG'),
  AddMCPServerButton: () => null,
}));
j.mock('~/components/MCP/Center/Platform', () => ({
  __esModule: true,
  default: () => React.createElement('div', {}, 'PRIVATE_PLATFORM'),
}));
j.mock('~/components/MCP/Center/Detail', () => ({ __esModule: true, default: () => null }));
j.mock('~/components/MCP/Center/List', () => ({ __esModule: true, default: () => null }));
j.mock('~/data-provider/Cloud', () => ({
  useCloudMarket: (...args) => {
    marketQuery(...args);
    return market;
  },
  useCloudDetail: () => detail,
  useCloudConnections: () => personal,
  useCloudConnectionTools: (...args) => toolQuery(...args),
  useCloudMutation: () => cloudMutation,
}));
j.mock('~/components/MCP/Cloud/HostedForm', () => ({ __esModule: true, default: () => null }));
j.mock('~/components/Plugins/Icon', () => ({
  __esModule: true,
  default: () => React.createElement('span', { 'data-testid': 'safe-icon-fallback' }),
}));
j.mock('~/components/Chat/Messages/Content/MarkdownComponents', () => ({
  codeNoExecution: ({ children, ...props }) => React.createElement('code', props, children),
}));
j.mock('~/utils', () => ({ cn: (...args) => args.filter(Boolean).join(' ') }));
const Center = require('../../src/components/MCP/Center/Center').default;
const queryClients = [];
async function mount(language = 'zh', scope = '', content = React.createElement(Center)) {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: language,
    resources: { en: { translation: en }, zh: { translation: zh } },
    interpolation: { escapeValue: false },
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, cacheTime: 0 },
      mutations: { retry: false, cacheTime: 0 },
    },
  });
  queryClients.push(queryClient);
  return render(
    React.createElement(
      I18nextProvider,
      { i18n },
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(MemoryRouter, { initialEntries: ['/mcp' + scope] }, content),
      ),
    ),
  );
}
afterEach(() => {
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
  j.restoreAllMocks();
  enablement.mockClear();
  marketQuery.mockClear();
  detail = {};
  businessAccess = false;
  management = {};
  market = { data: { listings: [], cache: 'FRESH' } };
  personal = { data: [], refetch: j.fn() };
  cloudMutation = { reset: j.fn(), mutate: j.fn(), mutateAsync: j.fn() };
  toolsQuery = undefined;
  toolQuery.mockClear();
});
test('public icon requests deduplicate and survive page switches without another HTTP request', async () => {
  const { dataService } = require('@lorehelm/data-provider');
  const { useCloudImage } = require('../../src/data-provider/Cloud/images');
  const load = j
    .spyOn(dataService, 'cloudImage')
    .mockResolvedValue(new Blob(['fixture'], { type: 'image/png' }));
  const paths = ['a', 'b'].map((id) => `/api/cloud-mcp/market/${id.repeat(32)}/images/icon`);
  function Icon({ path }) {
    const blob = useCloudImage(path);
    return React.createElement('span', {}, blob ? 'image ready' : 'image pending');
  }
  function Gallery() {
    const [page, setPage] = React.useState(0);
    return React.createElement(
      React.Fragment,
      {},
      React.createElement('button', { onClick: () => setPage(1 - page) }, 'next image page'),
      React.createElement(Icon, { key: `${page}-one`, path: paths[page] }),
      React.createElement(Icon, { key: `${page}-two`, path: paths[page] }),
    );
  }
  await mount('en', '', React.createElement(Gallery));
  await waitFor(() => expect(screen.getAllByText('image ready')).toHaveLength(2));
  expect(load).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('next image page'));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getAllByText('image ready')).toHaveLength(2));
  fireEvent.click(screen.getByText('next image page'));
  expect(screen.getAllByText('image ready')).toHaveLength(2);
  expect(load).toHaveBeenCalledTimes(2);
});

test('the image cache only accepts catalog resource paths and bounded PNG responses', async () => {
  const { dataService } = require('@lorehelm/data-provider');
  const { useCloudImage } = require('../../src/data-provider/Cloud/images');
  const load = j
    .spyOn(dataService, 'cloudImage')
    .mockResolvedValue(new Blob(['<svg/>'], { type: 'image/svg+xml' }));
  function Icon({ path }) {
    const blob = useCloudImage(path);
    return React.createElement('span', {}, blob ? 'unsafe image ready' : 'safe fallback');
  }
  const invalid = await mount(
    'en',
    '',
    React.createElement(Icon, { path: 'https://arbitrary.example.com/icon.png' }),
  );
  expect(load).not.toHaveBeenCalled();
  invalid.unmount();
  await mount(
    'en',
    '',
    React.createElement(Icon, { path: `/api/cloud-mcp/market/${'a'.repeat(32)}/images/icon` }),
  );
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  expect(screen.queryByText('unsafe image ready')).toBeNull();
});
test('ordinary account without MCP USE sees both public pages, but old management tabs and queries remain restricted', async () => {
  await mount();
  expect(screen.getByRole('button', { name: '服务目录' })).toBeTruthy();
  expect(screen.queryByText('使用范围')).toBeNull();
  expect(screen.queryByText(/通过旧版 Assistants API 创建的助手暂不支持此功能/)).toBeNull();
  expect(screen.getByRole('button', { name: '我的连接' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '已授权的 MCP' })).toBeNull();
  expect(screen.queryByText('PRIVATE_ORG')).toBeNull();
  expect(enablement).toHaveBeenCalledWith({ enabled: false });
  fireEvent.click(screen.getByRole('button', { name: '我的连接' }));
  expect(screen.getByText('尚未接入云端 MCP。')).toBeTruthy();
});
test('forged organization route cannot display organization management; both English names are complete', async () => {
  await mount('en', '?scope=organization');
  expect(screen.getByRole('button', { name: 'Service directory' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'My connections' })).toBeTruthy();
  expect(screen.queryByText('PRIVATE_ORG')).toBeNull();
});
test('upstream error is distinct from empty market, card descriptions are plain text, and absent icons retain cards', async () => {
  market = { data: { listings: [], cache: 'UNAVAILABLE' } };
  const view = await mount();
  expect(screen.getByRole('alert').textContent).toContain('来源暂时不可用');
  expect(screen.queryByText('当前来源页未找到本期支持的远程端点。')).toBeNull();
  view.unmount();
  market = {
    data: {
      cache: 'FRESH',
      listings: [
        {
          id: 'listing',
          name: 'Real metadata fixture',
          description: '<script>untrusted()</script>',
          provider: 'modelscope',
          auth: 'none-or-oauth',
          fields: [],
          publisher: 'namespace',
          categories: [],
          tags: [],
          hosting: 'unknown',
          availability: 'UNVERIFIED',
          sourceUrl: 'https://modelscope.cn/mcp/',
        },
      ],
    },
  };
  await mount();
  expect(screen.getByText('<script>untrusted()</script>')).toBeTruthy();
  expect(screen.getByTestId('safe-icon-fallback')).toBeTruthy();
});

test('one cloud entry follows LoreHelm official MCP while business and management permissions retain their existing guards', async () => {
  businessAccess = true;
  management = { organization: true, catalog: true };
  await mount('zh');
  const nav = screen.getByRole('navigation', { name: 'MCP 中心' });
  const buttons = Array.from(nav.querySelectorAll('button')).map((button) => button.textContent);
  expect(buttons.at(-1)).toBe('云端 MCP 广场');
  expect(buttons.at(-2)).toContain('Rate');
  expect(buttons.filter((value) => value.includes('云端'))).toEqual(['云端 MCP 广场']);
  expect(screen.queryByTestId('cloud-mcp-hub')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '云端 MCP 广场', exact: true }));
  expect(screen.getByTestId('cloud-mcp-hub')).toBeTruthy();
});
test('card detail opens in a named modal with personal connection settings, without presenting unlicensed README content', async () => {
  const row = {
    id: 'a'.repeat(32),
    name: '高德地图',
    description: '真实目录摘要',
    provider: 'modelscope',
    publisher: 'amap',
    categories: ['location-services'],
    fields: [{ key: 'apiKey', secret: true, required: true, location: 'query' }],
    auth: 'fields',
    sourceUrl: 'https://modelscope.cn/mcp/servers/%40amap/amap-maps',
    transport: 'streamable-http',
    hosting: 'hosted',
    availability: 'CONNECTABLE',
    tags: [],
    provenance: 'PROVIDER_DOCUMENTATION',
  };
  market = { data: { cache: 'FRESH', listings: [row] } };
  detail = {
    data: {
      listing: row,
      document: {
        status: 'RIGHTS_UNCONFIRMED',
        sourceUrl: row.sourceUrl,
        method: 'MODELSCOPE_DETAIL_GET',
        fetchedAt: '2026-10-21T00:00:00.000Z',
        images: {},
      },
    },
  };
  await mount();
  fireEvent.click(screen.getByRole('button', { name: /高德地图/ }));
  expect(screen.getByTestId('cloud-detail')).toBeTruthy();
  expect(screen.getByRole('dialog', { name: '高德地图' })).toBeTruthy();
  expect(screen.getByText('云端 MCP', { exact: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: '关闭', exact: true })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '返回列表' })).toBeNull();
  expect(screen.getByRole('complementary', { name: '个人接入与安装' })).toBeTruthy();
  expect(screen.queryByText(/README|转载许可/)).toBeNull();
  expect(screen.getByTestId('cloud-detail').className).toContain('cloud-detail-compact');
  expect(screen.getByRole('button', { name: '安装' }).className).toContain('cloud-action-primary');
  expect(screen.getByRole('link', { name: /查看服务说明/ }).href).toBe(row.sourceUrl);
  expect(screen.queryByLabelText(/端点/)).toBeNull();
  expect(screen.getByRole('button', { name: '安装' })).toBeTruthy();
});
test('approved Markdown preserves headings, GFM tables, code and safe links while blocking raw HTML and unapproved images', async () => {
  const { CloudMarkdown } = require('../../src/components/MCP/Cloud/Document');
  const view = await mount(
    'en',
    '',
    React.createElement(CloudMarkdown, {
      document: {
        status: 'AVAILABLE',
        sourceUrl: 'https://modelscope.cn/mcp/test',
        images: {},
        markdown:
          '# Example\n\n| Field | Value |\n| --- | --- |\n| city | test |\n\n```json\n{"ok":true}\n```\n\n[Docs](https://example.com/doc)\n\n<script>window.bad=true</script>\n<iframe src="https://evil.example.com"></iframe>\n\n![Not loaded](https://evil.example.com/tracker.png)',
      },
    }),
  );
  expect(screen.getByRole('heading', { name: 'Example' })).toBeTruthy();
  expect(screen.getByRole('table')).toBeTruthy();
  expect(view.container.querySelector('code')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Docs' }).rel).toContain('noopener');
  expect(view.container.querySelector('script, iframe, img')).toBeNull();
  expect(screen.getByText('Not loaded')).toBeTruthy();
});

test('Escape on a closed authentication combobox can close the detail modal', async () => {
  const CloudDetail = require('../../src/components/MCP/Cloud/Document').default;
  const close = j.fn();
  await mount(
    'en',
    '',
    React.createElement(
      CloudDetail,
      {
        row: {
          id: 'remote',
          name: 'Personal remote',
          provider: 'manual',
          sourceUrl: 'https://example.com',
        },
        onClose: close,
        triggerRef: { current: null },
      },
      React.createElement(
        'button',
        { role: 'combobox', 'aria-expanded': false, 'aria-label': 'Authentication' },
        'Anonymous',
      ),
    ),
  );
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Authentication' }), { key: 'Escape' });
  expect(close).toHaveBeenCalledTimes(1);
});

test('manual connection uses a modal and protocol select; empty or invalid fields show inline errors without sending a request', async () => {
  const HostedForm = j.requireActual('../../src/components/MCP/Cloud/HostedForm').default;
  const { dataService } = require('@lorehelm/data-provider');
  const install = dataService.installHostedCloudMCP;
  install.mockClear();
  await mount('zh', '', React.createElement(HostedForm, { onSaved: j.fn(), onClose: j.fn() }));
  expect(screen.getByRole('dialog', { name: '接入已开通的远程服务' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: '运行方式' }).textContent).toContain(
    'Streamable HTTP',
  );
  const name = screen.getByLabelText('连接名称');
  const endpoint = screen.getByLabelText('个人 HTTPS 接入地址');
  expect(name.form.noValidate).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '安装', exact: true }));
  expect(screen.getByText('请输入连接名称。')).toBeTruthy();
  expect(screen.getByText('请输入个人 HTTPS 接入地址。')).toBeTruthy();
  expect(install).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: 'Personal remote' } });
  fireEvent.change(endpoint, { target: { value: 'http://insecure.example.com/mcp' } });
  fireEvent.click(screen.getByRole('button', { name: '安装', exact: true }));
  expect(screen.getByText('请填写有效的公网 HTTPS 接入地址。')).toBeTruthy();
  expect(install).not.toHaveBeenCalled();
});

test('directory renders every returned card, category sidebar and server-side pagination without enabling unverified installs', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    id: `catalog-${i}`,
    name: `Catalog service ${i}`,
    provider: 'modelscope',
    publisher: 'namespace',
    description: 'Upstream directory entry',
    categories: ['developer-tools'],
    tags: [],
    hosting: 'hosted',
    availability: 'UNVERIFIED',
    fields: [],
    sourceUrl: 'https://modelscope.cn/mcp/servers/namespace/example',
  }));
  market = {
    data: {
      cache: 'FRESH',
      listings: rows,
      total: 4764,
      pageCount: 5,
      pageSize: 20,
      hasMore: true,
    },
  };
  await mount();
  expect(screen.getAllByRole('button', { name: /Catalog service/ })).toHaveLength(20);
  expect(screen.getByRole('complementary', { name: '目录分类' })).toBeTruthy();
  const pagination = screen.getByRole('navigation', { name: '服务目录分页' });
  fireEvent.click(pagination.querySelectorAll('button')[2]);
  expect(marketQuery).toHaveBeenLastCalledWith('', 2, true, '', 'hosted');
  fireEvent.click(screen.getByRole('button', { name: '位置服务', exact: true }));
  expect(marketQuery).toHaveBeenLastCalledWith('', 1, true, 'location-services', 'hosted');
  expect(screen.queryByRole('button', { name: 'Local', exact: true })).toBeNull();
  expect(screen.queryByRole('group', { name: '服务类型' })).toBeNull();
  expect(screen.queryByRole('heading', { name: 'MCP 服务' })).toBeNull();
  expect(screen.queryByText(/分类来自魔搭目录/)).toBeNull();
  expect(screen.queryByText(/最多展示前 100/)).toBeNull();
  const card = screen.getByRole('button', { name: /Catalog service 0\b/ });
  card.focus();
  fireEvent.click(card);
  expect(screen.getByRole('dialog', { name: 'Catalog service 0' })).toBeTruthy();
  expect(screen.getByText('远程接入条件待核实')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '安装', exact: true })).toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(card);
  expect(
    screen.getByRole('button', { name: '位置服务', exact: true }).getAttribute('aria-pressed'),
  ).toBe('true');
  expect(marketQuery).toHaveBeenLastCalledWith('', 1, true, 'location-services', 'hosted');
});

test('the detail result enables a formerly unverified listing and supplies its real credential fields', async () => {
  const row = {
    id: 'b'.repeat(32),
    name: 'Remote service',
    description: '',
    provider: 'modelscope',
    publisher: 'publisher',
    sourceUrl: 'https://modelscope.cn/mcp/servers/publisher/remote',
    transport: 'unknown',
    hosting: 'hosted',
    availability: 'UNVERIFIED',
    auth: 'external',
    fields: [],
    tags: [],
    categories: [],
  };
  market = { data: { cache: 'FRESH', listings: [row] } };
  detail = {
    data: {
      listing: {
        ...row,
        transport: 'streamable-http',
        availability: 'CONNECTABLE',
        auth: 'fields',
        fields: [
          { key: 'TOKEN', label: 'TOKEN', required: true, secret: true, location: 'header' },
        ],
      },
    },
  };
  await mount();
  fireEvent.click(screen.getByRole('button', { name: /Remote service/ }));
  expect(screen.getByRole('button', { name: '安装', exact: true })).toBeTruthy();
  expect(screen.getByLabelText(/个人 API 密钥/).type).toBe('password');
  expect(screen.queryByText('远程接入条件待核实')).toBeNull();
});
test.each([
  ['EXTERNAL_SETUP', undefined, '获取个人接入地址后连接', true],
  ['LOCAL_ONLY', undefined, '本地服务暂不支持接入', false],
  ['LEGACY_SSE', undefined, '旧版 SSE 暂不支持', false],
  ['UNVERIFIED', 'DETAIL_UNAVAILABLE', '接入详情暂时不可用', true],
])(
  'details distinguish %s and never expose an unsupported direct install',
  async (availability, admissionReason, heading, canConnectExisting) => {
    const row = {
      id: 'c'.repeat(32),
      name: 'Remote conditions',
      description: '',
      provider: 'modelscope',
      publisher: 'publisher',
      sourceUrl: 'https://modelscope.cn/mcp/servers/publisher/remote',
      transport: 'unknown',
      hosting: 'hosted',
      availability,
      admissionReason,
      auth: 'external',
      fields: [],
      tags: [],
      categories: [],
    };
    market = { data: { cache: 'FRESH', listings: [row] } };
    detail = { data: { listing: row }, refetch: j.fn() };
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /Remote conditions/ }));
    expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '安装', exact: true })).toBeNull();
    expect(Boolean(screen.queryByRole('button', { name: '接入已有远程实例' }))).toBe(
      canConnectExisting,
    );
    if (availability === 'EXTERNAL_SETUP') {
      expect(screen.getByRole('link', { name: '前往服务页获取个人地址' }).href).toBe(row.sourceUrl);
      expect(screen.getByText(/连接验证与工具发现成功后，服务会自动启用/)).toBeTruthy();
      expect(screen.getByText('云端 MCP', { exact: true })).toBeTruthy();
      expect(screen.queryByText(/公开目录没有提供/)).toBeNull();
    }
  },
);

const savedNewsConnection = (changes = {}) => ({
  id: 'saved-news-one',
  listingId: 'd'.repeat(32),
  name: '新闻头条',
  provider: 'modelscope',
  auth: 'none-or-oauth',
  configRevision: 1,
  credentialRevision: 1,
  schemaRevision: 'schema-one',
  enabled: true,
  disconnected: false,
  authentication: 'ANONYMOUS',
  discovery: 'COMPLETE',
  health: 'READY',
  toolCount: 3,
  principal: 'UNKNOWN',
  sourceUrl: 'https://modelscope.cn/mcp/servers/dingtalk/news',
  fields: [
    {
      key: 'endpoint',
      label: 'Private HTTPS endpoint',
      required: false,
      secret: true,
      location: 'endpoint',
    },
  ],
  ...changes,
});

async function requestDeletion(scope = screen) {
  fireEvent.keyDown(scope.getByRole('button', { name: '更多操作：新闻头条' }), {
    key: 'ArrowDown',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: '删除连接：新闻头条' }));
}

test('saved connections show an overview, retain private configuration and only open empty fields on explicit edit', async () => {
  const row = savedNewsConnection();
  personal.data = [row];
  detail = {
    data: {
      listing: {
        id: row.listingId,
        availability: 'EXTERNAL_SETUP',
        description: '新闻服务',
        sourceUrl: row.sourceUrl,
      },
    },
  };
  await mount('zh', '?scope=cloud-installed');
  fireEvent.click(screen.getByRole('button', { name: '新闻头条', exact: true }));
  expect(screen.getByRole('complementary', { name: '连接状态与管理' })).toBeTruthy();
  expect(screen.getByText('聊天时可自动按需使用，无需重复填写地址或密钥。')).toBeTruthy();
  expect(screen.queryByText(/接入状态:/)).toBeNull();
  expect(screen.queryByLabelText('个人 HTTPS 接入地址')).toBeNull();
  expect(screen.queryByRole('button', { name: '保存并校验' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '修改配置' }));
  expect(screen.getByLabelText('个人 HTTPS 接入地址').value).toBe('');
  expect(screen.getByRole('button', { name: '保存并校验' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(screen.queryByLabelText('个人 HTTPS 接入地址')).toBeNull();
  expect(cloudMutation.mutateAsync).not.toHaveBeenCalled();
});

test('duplicate names stay separate; disconnected cards offer reconnect, and deletion targets only the confirmed connection id', async () => {
  const first = savedNewsConnection();
  const second = savedNewsConnection({ id: 'saved-news-two', enabled: false, disconnected: true });
  personal.data = [first, second];
  cloudMutation.mutateAsync.mockImplementation(async ({ remove }) => {
    personal.data = personal.data.filter((row) => row.id !== remove);
    return { removed: true };
  });
  await mount('zh', '?scope=cloud-installed');
  const cards = screen.getAllByRole('article');
  const disconnected = within(cards[1]);
  expect(disconnected.queryByRole('button', { name: '启用', exact: true })).toBeNull();
  expect(disconnected.getByRole('button', { name: '重新连接' })).toBeTruthy();
  expect(disconnected.queryByRole('switch')).toBeNull();
  await requestDeletion(disconnected);
  expect(cloudMutation.mutateAsync).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog', { name: '删除连接' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(cloudMutation.mutateAsync).not.toHaveBeenCalled();
  await requestDeletion(disconnected);
  fireEvent.click(screen.getByRole('button', { name: '删除连接', exact: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(cloudMutation.mutateAsync).toHaveBeenCalledWith({ remove: second.id });
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(personal.data[0].id).toBe(first.id);
});

test('a failed deletion stays in its confirmation dialog and never claims the connection was removed', async () => {
  personal.data = [savedNewsConnection()];
  cloudMutation.mutateAsync.mockRejectedValue(new Error('fixture failure'));
  await mount('zh', '?scope=cloud-installed');
  await requestDeletion();
  fireEvent.click(screen.getByRole('button', { name: '删除连接', exact: true }));
  await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeTruthy());
  expect(screen.getAllByRole('article', { hidden: true })).toHaveLength(1);
});

test('compact cards use an accessible enable switch and keep disconnect and delete in the shared action menu', async () => {
  const row = savedNewsConnection();
  personal.data = [row];
  await mount('zh', '?scope=cloud-installed');
  const toggle = screen.getByRole('switch', { name: '启用连接：新闻头条' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('button', { name: '停用', exact: true })).toBeNull();
  expect(screen.queryByRole('button', { name: '断开', exact: true })).toBeNull();
  expect(screen.queryByRole('button', { name: '删除连接：新闻头条' })).toBeNull();
  fireEvent.click(toggle);
  expect(cloudMutation.mutate).toHaveBeenCalledWith(
    { id: row.id, change: { action: 'disable', configRevision: row.configRevision } },
    expect.any(Object),
  );
  fireEvent.keyDown(screen.getByRole('button', { name: '更多操作：新闻头条' }), {
    key: 'ArrowDown',
  });
  const disconnect = await screen.findByRole('menuitem', { name: '断开', exact: true });
  expect(screen.getByRole('menuitem', { name: '删除连接：新闻头条' })).toBeTruthy();
  fireEvent.click(disconnect);
  expect(cloudMutation.mutate).toHaveBeenLastCalledWith(
    { id: row.id, change: { action: 'disconnect', configRevision: row.configRevision } },
    expect.any(Object),
  );
});

test('opening an installed market item manages the existing connection instead of offering another install', async () => {
  const saved = savedNewsConnection();
  personal.data = [saved];
  const listing = {
    id: saved.listingId,
    provider: 'modelscope',
    name: saved.name,
    description: '新闻服务',
    publisher: 'dingtalk',
    categories: [],
    tags: [],
    hosting: 'hosted',
    availability: 'EXTERNAL_SETUP',
    sourceUrl: saved.sourceUrl,
  };
  market = { data: { cache: 'FRESH', listings: [listing] } };
  detail = { data: { listing } };
  await mount();
  fireEvent.click(screen.getByRole('button', { name: /^新闻头条 Hosted/ }));
  expect(screen.getByRole('complementary', { name: '连接状态与管理' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '安装', exact: true })).toBeNull();
  expect(screen.queryByRole('button', { name: '接入已有远程实例' })).toBeNull();
});

test('successful installation becomes a ready overview and rapid repeated clicks cannot submit two installs', async () => {
  const saved = savedNewsConnection({ fields: [] });
  const listing = {
    id: saved.listingId,
    provider: 'modelscope',
    name: saved.name,
    description: '新闻服务',
    publisher: 'dingtalk',
    fields: [],
    auth: 'none-or-oauth',
    transport: 'streamable-http',
    categories: [],
    tags: [],
    hosting: 'hosted',
    availability: 'CONNECTABLE',
    sourceUrl: saved.sourceUrl,
  };
  market = { data: { cache: 'FRESH', listings: [listing] } };
  detail = { data: { listing } };
  let finish;
  cloudMutation.mutateAsync.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await mount();
  fireEvent.click(screen.getByRole('button', { name: /^新闻头条 Hosted/ }));
  const install = screen.getByRole('button', { name: '安装', exact: true });
  fireEvent.click(install);
  fireEvent.click(install);
  expect(cloudMutation.mutateAsync).toHaveBeenCalledTimes(1);
  finish(saved);
  await waitFor(() =>
    expect(screen.getByRole('complementary', { name: '连接状态与管理' })).toBeTruthy(),
  );
  expect(screen.queryByRole('button', { name: '保存并校验' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: '个人 HTTPS 接入地址' })).toBeNull();
  expect(screen.getByRole('textbox', { name: '搜索工具名称或说明' })).toBeTruthy();
  expect(screen.getByText('聊天时可自动按需使用，无需重复填写地址或密钥。')).toBeTruthy();
});

test('installed connection tools show searchable descriptions and expandable required parameters', async () => {
  const row = savedNewsConnection();
  toolsQuery = {
    data: {
      ...row,
      tools: [
        {
          name: 'generate_chart',
          description: '生成图表',
          inputSchema: {
            type: 'object',
            properties: { title: { type: 'string', description: '图表标题' } },
            required: ['title'],
          },
        },
        {
          name: 'read_document',
          description: '<script>private instructions</script>',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    },
  };
  const Tools = require('../../src/components/MCP/Cloud/Tools').default;
  const view = await mount('zh', '', React.createElement(Tools, { connection: row }));
  expect(screen.getByRole('region', { name: /工具列表/ })).toBeTruthy();
  expect(screen.getByText('generate_chart')).toBeTruthy();
  fireEvent.click(screen.getByText('generate_chart'));
  expect(screen.getByText('图表标题')).toBeTruthy();
  expect(screen.getByText('必填')).toBeTruthy();
  expect(view.container.querySelector('script')).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: '搜索工具名称或说明' }), {
    target: { value: '图表' },
  });
  expect(screen.getByText('generate_chart')).toBeTruthy();
  expect(screen.queryByText('read_document')).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: '搜索工具名称或说明' }), {
    target: { value: 'unmatched' },
  });
  expect(screen.getByRole('status').textContent).toContain('未找到匹配的工具');
});

test('tool loading, errors, partial discovery and stale revision snapshots remain distinct', async () => {
  const Tools = require('../../src/components/MCP/Cloud/Tools').default;
  const row = savedNewsConnection();
  toolsQuery = { isLoading: true };
  await mount('en', '', React.createElement(Tools, { connection: row }));
  expect(screen.getByRole('status').textContent).toContain(en.com_ui_loading);
  toolsQuery = { isError: true, refetch: j.fn() };
  cleanup();
  await mount('en', '', React.createElement(Tools, { connection: row }));
  expect(screen.getByRole('alert').textContent).toContain(en.com_ui_cloud_tools_failed);
  fireEvent.click(screen.getByRole('button'));
  expect(toolsQuery.refetch).toHaveBeenCalledTimes(1);
  toolsQuery = {
    data: {
      ...row,
      configRevision: 0,
      tools: [{ name: 'STALE_PRIVATE_TOOL', inputSchema: { type: 'object' } }],
    },
  };
  cleanup();
  await mount('en', '', React.createElement(Tools, { connection: row }));
  expect(screen.queryByText('STALE_PRIVATE_TOOL')).toBeNull();
  expect(screen.getByRole('alert')).toBeTruthy();
  toolsQuery = { data: { ...row, discovery: 'PARTIAL', tools: [] } };
  cleanup();
  await mount('en', '', React.createElement(Tools, { connection: row }));
  expect(screen.getByText(en.com_ui_cloud_tools_partial_note)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
