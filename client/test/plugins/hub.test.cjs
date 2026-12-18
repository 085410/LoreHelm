const React = require('react');
HTMLElement.prototype.scrollIntoView ??= () => {};
HTMLElement.prototype.hasPointerCapture ??= () => false;
HTMLElement.prototype.releasePointerCapture ??= () => {};
const { jest: jestApi, test, expect, afterEach, beforeEach } = require('@jest/globals');
const {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  within,
  act,
} = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');
const { QueryClient, QueryClientProvider, focusManager } = require('@tanstack/react-query');
const { I18nextProvider } = require('react-i18next');
const i18next = require('i18next');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');
jestApi.mock('../../src/components/Plugins/hub.css', () => ({}));
jestApi.mock('~/hooks', () => ({
  useLocalize: jestApi.requireActual('../../src/hooks/useLocalize').default,
}));
jestApi.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { tenantId: 'tenant', id: 'executor' } }),
}));
jestApi.mock('@lorehelm/data-provider', () => {
  const actual = jestApi.requireActual('@lorehelm/data-provider');
  return { ...actual, dataService: { ...actual.dataService } };
});
jestApi.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => <div>{children}</div>,
}));
jestApi.mock('~/components/Chat/Menus/OpenSidebar', () => ({
  __esModule: true,
  default: () => null,
}));
const { dataService } = require('@lorehelm/data-provider');
const Hub = require('../../src/components/Plugins/View').default;
const clients = [];
const backend = {
  codeExecutionAllowed: false,
  executionBackendReady: 'NOT_CONFIGURED',
  explicitBackend: false,
  reason: 'EXECUTION_BACKEND_NOT_CONFIGURED',
};
const metadata = {
  source: 'skillhub',
  externalId: 'fixture-plugin',
  name: '测试插件 Fixture',
  description: 'Fixture package',
  publisher: 'Fixture Author',
  distributionSource: 'official',
  category: 'fixture',
  version: '1.0.0',
  downloads: 12345,
  stars: 0,
  updatedAt: '2026-10-19T05:20:00.000Z',
};
let records;
beforeEach(() => {
  records = [];
  jestApi
    .spyOn(dataService, 'searchPluginMarket')
    .mockResolvedValue({ items: [metadata], total: 1, page: 1, pageSize: 20 });
  jestApi
    .spyOn(dataService, 'getPluginCategories')
    .mockResolvedValue([{ key: 'fixture', name: '测试分类', nameEn: 'Fixture' }]);
  jestApi.spyOn(dataService, 'getPluginMarketDetail').mockResolvedValue({
    item: metadata,
    versions: [
      { version: '1.0.0', versionId: 1, changelog: '' },
      { version: '2.0.0', versionId: 2, changelog: '' },
    ],
  });
  jestApi.spyOn(dataService, 'getPluginMarketFiles').mockResolvedValue({
    manifest: { files: [], version: '1.0.0', count: 0 },
    body: 'Fixture markdown <script>window.bad=1</script>\n\n![tracking](https://invalid.example/image)',
  });
  jestApi
    .spyOn(dataService, 'getPersonalPluginBody')
    .mockResolvedValue({ body: 'Installed fixture body', version: '1.0.0' });
  jestApi.spyOn(dataService, 'getPersonalPlugins').mockImplementation(async () => ({
    total: records.length,
    installations: records.map((r) => ({ ...r })),
    backend,
  }));
  jestApi.spyOn(dataService, 'getPersonalPluginForSlug').mockImplementation(async (slug) => ({
    installation: records.find((row) => row.externalId === slug)
      ? { ...records.find((row) => row.externalId === slug) }
      : null,
  }));
  jestApi.spyOn(dataService, 'getPersonalPluginStatuses').mockImplementation(async () =>
    records.map(({ externalId, version, enabled, runtimeStatus }) => ({
      externalId,
      version,
      enabled,
      runtimeStatus,
    })),
  );
  jestApi.spyOn(dataService, 'installPersonalPlugin').mockImplementation(async (_slug, version) => {
    const row = {
      ...metadata,
      id: 'installation',
      version,
      revision: 1,
      digest: 'a'.repeat(64),
      enabled: false,
      installationStatus: 'INSTALLED',
      runtimeStatus: 'INSTRUCTIONS_READY',
      pluginDependenciesReady: 'READY',
      requirements: {
        mode: 'INSTRUCTIONS',
        dependencies: [],
        reasons: [],
        compatible: true,
        license: 'MIT',
        licenseStatus: 'DECLARED',
      },
      files: [],
      backend,
      verification: 'FILES_VERIFIED',
      signatureStatus: 'NOT_VERIFIED',
      updatedAt: '2026-10-16',
    };
    records = [row];
    return row;
  });
  jestApi.spyOn(dataService, 'changePersonalPlugin').mockImplementation(async (_id, change) => {
    records = [{ ...records[0], ...change, revision: records[0].revision + 1 }];
    return records[0];
  });
  jestApi.spyOn(dataService, 'uninstallPersonalPlugin').mockImplementation(async () => {
    records = [];
  });
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  focusManager.setFocused(undefined);
  jestApi.useRealTimers();
  jestApi.restoreAllMocks();
});
async function show(language, path = '/plugin-hub?tab=market') {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: language,
    fallbackLng: 'en',
    initImmediate: false,
    resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, cacheTime: 0 }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter
          initialEntries={[path]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Hub />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
async function chooseVersion(copy, value) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: copy.com_ui_plugins_version }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name: value, exact: true }));
}
test.each(['zh-Hans', 'en'])(
  '%s installed icons use public detail metadata and share the detail cache without changing installations',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    await dataService.installPersonalPlugin(metadata.externalId, metadata.version);
    dataService.installPersonalPlugin.mockClear();
    const iconUrl = 'https://cloudcache.tencent-cloud.com/installed-skill.png';
    dataService.getPluginMarketDetail.mockResolvedValue({
      item: { ...metadata, iconUrl, category: 'document' },
      versions: [{ version: metadata.version, versionId: 1, changelog: '' }],
    });
    expect(records[0].iconUrl).toBeUndefined();
    const view = await show(language, '/plugin-hub?tab=installed');
    const market = screen.getByRole('button', { name: copy.com_ui_plugins_market, exact: true });
    const installed = screen.getByRole('button', { name: copy.com_ui_plugins_my, exact: true });
    expect(installed.getAttribute('aria-pressed')).toBe('true');
    expect(market.getAttribute('aria-pressed')).toBe('false');
    const list = await screen.findByRole('list', { name: copy.com_ui_plugins_my });
    await waitFor(() => expect(list.querySelector('img')?.getAttribute('src')).toBe(iconUrl));
    expect(dataService.getPluginMarketDetail).toHaveBeenCalledTimes(1);
    fireEvent.click(within(list).getByRole('button', { name: /测试插件 Fixture/ }));
    await screen.findByRole('heading', { level: 1, name: metadata.name });
    expect(view.container.querySelector('img').getAttribute('src')).toBe(iconUrl);
    expect(dataService.getPluginMarketDetail).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_plugins_back }));
    await screen.findByRole('list', { name: copy.com_ui_plugins_my });
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_plugins_market, exact: true }));
    expect(
      screen
        .getByRole('button', { name: copy.com_ui_plugins_market, exact: true })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen
        .getByRole('button', { name: copy.com_ui_plugins_my, exact: true })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    expect(dataService.installPersonalPlugin).not.toHaveBeenCalled();
    expect(dataService.changePersonalPlugin).not.toHaveBeenCalled();
    expect(dataService.uninstallPersonalPlugin).not.toHaveBeenCalled();
  },
);

test('a removed market listing does not hide an installed skill or block its installed instructions', async () => {
  await dataService.installPersonalPlugin(metadata.externalId, metadata.version);
  dataService.getPluginMarketDetail.mockRejectedValue({ response: { status: 404 } });
  await show('en', '/plugin-hub?tab=installed');
  const list = await screen.findByRole('list', { name: en.com_ui_plugins_my });
  const button = await within(list).findByRole('button', { name: /测试插件 Fixture/ });
  await waitFor(() => expect(dataService.getPluginMarketDetail).toHaveBeenCalledTimes(1));
  expect(list.querySelector('[data-plugin-fallback]')).toBeTruthy();
  expect(list.querySelector('img')).toBeNull();
  fireEvent.click(button);
  await screen.findByText('Installed fixture body');
  expect(screen.getByRole('button', { name: en.com_ui_plugins_enable }).disabled).toBe(false);
});

test.each(['zh-Hans', 'en'])(
  '%s actual query/mutation UI supports search, install, toggle, update and personal uninstall',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const view = await show(language);
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: language === 'en' ? 'Skill Market' : 'Skill 市场',
      }),
    ).toBeTruthy();
    expect(view.container.textContent).toContain('LoreHelm');
    expect(view.container.textContent).toContain('SkillHub');
    expect(view.container.textContent).not.toMatch(/Tencent|腾讯/);
    fireEvent.change(screen.getByLabelText(copy.com_ui_plugins_search), {
      target: { value: 'fixture' },
    });
    fireEvent.submit(screen.getByLabelText(copy.com_ui_plugins_search).closest('form'));
    await waitFor(() =>
      expect(dataService.searchPluginMarket).toHaveBeenCalledWith(
        expect.objectContaining({ keyword: 'fixture' }),
        expect.anything(),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: /测试插件 Fixture/ }));
    await screen.findByText(/Fixture markdown/);
    expect(view.container.querySelector('script')).toBeNull();
    expect(view.container.querySelector('img')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: copy.com_ui_plugins_install }).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_plugins_install }));
    await screen.findByRole('button', { name: copy.com_ui_plugins_enable });
    expect(dataService.installPersonalPlugin).toHaveBeenCalledWith('fixture-plugin', '1.0.0');
    expect(view.container.querySelector('script')).toBeNull();
    expect(view.container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_plugins_enable }));
    await screen.findByRole('button', { name: copy.com_ui_plugins_disable });
    expect(dataService.changePersonalPlugin).toHaveBeenCalledWith('installation', {
      revision: 1,
      enabled: true,
    });
    await chooseVersion(copy, '2.0.0');
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_plugins_update }));
    await waitFor(() =>
      expect(dataService.changePersonalPlugin).toHaveBeenCalledWith('installation', {
        revision: 2,
        version: '2.0.0',
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: copy.com_ui_plugins_update }).disabled).toBe(true),
    );
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_plugins_uninstall }));
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_confirm }));
    await screen.findByRole('button', { name: copy.com_ui_plugins_install });
    expect(dataService.uninstallPersonalPlugin).toHaveBeenCalledWith('installation', 3);
  },
);

test('failed market query offers retry, hides the old alert during loading and clears it after success', async () => {
  let resolveRetry;
  dataService.searchPluginMarket
    .mockRejectedValueOnce({
      response: { status: 502, data: { error: 'MARKET_RESPONSE_INVALID' } },
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRetry = resolve;
        }),
    );
  const view = await show('en');
  await screen.findByText(en.com_ui_plugins_market_load_error);
  expect(screen.getByRole('alert').textContent).toContain(en.com_ui_plugins_response_invalid);
  fireEvent.click(screen.getByRole('button', { name: en.com_ui_plugins_retry }));
  await screen.findByText(en.com_ui_plugins_loading_market);
  expect(screen.queryByRole('alert')).toBeNull();
  resolveRetry({ items: [metadata], total: 1, page: 1, pageSize: 20 });
  await screen.findByRole('button', { name: /测试插件 Fixture/ });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(view.container.querySelector('.plugin-hub-grid')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('personal-status failures do not turn a successful marketplace into a marketplace error', async () => {
  dataService.getPersonalPlugins.mockRejectedValue({
    response: { status: 503, data: { error: 'PLUGIN_OPERATION_FAILED' } },
  });
  await show('en');
  await screen.findByRole('button', { name: /测试插件 Fixture/ });
  await screen.findByText(en.com_ui_plugins_personal_status_error);
  expect(screen.queryByText(en.com_ui_plugins_market_load_error)).toBeNull();
});

test('transient network failure retries once and succeeds without a lingering alert', async () => {
  dataService.searchPluginMarket.mockRejectedValueOnce({ code: 'ERR_NETWORK' });
  await show('en');
  await screen.findByRole('button', { name: /测试插件 Fixture/ }, { timeout: 3000 });
  expect(dataService.searchPluginMarket).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each(['zh-Hans', 'en'])(
  '%s custom category menu filters, paginates, and resets the actual market query',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    dataService.searchPluginMarket.mockResolvedValue({
      items: [metadata],
      total: 45,
      page: 1,
      pageSize: 20,
    });
    await show(language);
    await screen.findByRole('button', { name: /测试插件 Fixture/ });
    expect(dataService.getPluginMarketDetail).not.toHaveBeenCalled();
    const category = screen.getByRole('combobox', { name: copy.com_ui_plugins_category });
    expect(category.tagName).toBe('BUTTON');
    fireEvent.keyDown(category, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: '测试分类', exact: true }));
    await waitFor(() =>
      expect(dataService.searchPluginMarket).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'fixture', page: 1 }),
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: copy.com_ui_plugins_next }).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_plugins_next }));
    await waitFor(() =>
      expect(dataService.searchPluginMarket).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'fixture', page: 2 }),
        expect.anything(),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: /测试插件 Fixture/ }));
    await screen.findByRole('heading', { level: 1, name: metadata.name });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: copy.com_ui_plugins_market })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: copy.com_ui_plugins_back }));
    await screen.findByRole('button', { name: /测试插件 Fixture/ });
    expect(screen.getByRole('combobox', { name: copy.com_ui_plugins_category }).textContent).toBe(
      '测试分类',
    );
    await waitFor(() =>
      expect(dataService.searchPluginMarket).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'fixture', page: 2 }),
        expect.anything(),
      ),
    );
    expect(dataService.getPluginMarketDetail).toHaveBeenCalledWith(
      'fixture-plugin',
      expect.anything(),
    );
    fireEvent.keyDown(screen.getByRole('combobox', { name: copy.com_ui_plugins_category }), {
      key: 'Enter',
    });
    fireEvent.click(
      await screen.findByRole('option', { name: copy.com_ui_plugins_all_categories, exact: true }),
    );
    await waitFor(() =>
      expect(dataService.searchPluginMarket).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: '', page: 1 }),
        expect.anything(),
      ),
    );
  },
);

test('market badges use the batch owner status even when the installation is on a different management page', async () => {
  dataService.getPersonalPluginStatuses.mockResolvedValue([
    { externalId: metadata.externalId, version: '1.0.0', enabled: true, runtimeStatus: 'BLOCKED' },
  ]);
  await show('en');
  const card = await screen.findByRole('button', { name: /测试插件 Fixture/ });
  await waitFor(() => expect(card.textContent).toContain(en.com_ui_plugins_installed));
  expect(card.textContent).not.toContain(en.com_ui_plugins_enabled);
  expect(card.textContent).not.toContain(en.com_ui_plugins_instructions_ready);
});

test('shareable detail view uses safe documentation without frontmatter or modal; history switches the pinned preview', async () => {
  dataService.getPluginMarketDetail.mockResolvedValue({
    item: metadata,
    versions: [
      { version: '1.0.0', versionId: 1, changelog: 'First release' },
      { version: '2.0.0', versionId: 2, changelog: 'Improved fixture documentation' },
    ],
  });
  dataService.getPluginMarketFiles.mockImplementation(async (_slug, version) => ({
    manifest: {
      files: [{ path: 'SKILL.md', size: 100, sha256: 'b'.repeat(64) }],
      version,
      count: 1,
    },
    body: `---
name: private-fixture-metadata
description: YAML text must not become headings
---
# Documentation ${version}

Readable body

| Type | Value |
| --- | --- |
| fixture | safe |

<script>window.bad=1</script>

![tracking](https://invalid.example/image)

[unsafe](javascript:alert(1))`,
  }));
  const view = await show('en', '/plugin-hub?tab=market&slug=fixture-plugin');
  await screen.findByRole('heading', { level: 1, name: metadata.name });
  await screen.findByRole('heading', { level: 3, name: 'Documentation 1.0.0' });
  expect(view.container.querySelectorAll('h1').length).toBe(1);
  expect(screen.queryByText(/private-fixture-metadata/)).toBeNull();
  expect(view.container.querySelector('.plugin-hub-markdown script')).toBeNull();
  expect(view.container.querySelector('.plugin-hub-markdown img')).toBeNull();
  expect(view.container.querySelector('.plugin-hub-markdown a')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('table')).toBeTruthy();
  expect(
    view.container.querySelector('.plugin-hub-icon-large [data-plugin-fallback]'),
  ).toBeTruthy();
  expect(dataService.searchPluginMarket).not.toHaveBeenCalled();
  fireEvent.mouseDown(screen.getByRole('tab', { name: en.com_ui_plugins_version_history }), {
    button: 0,
    ctrlKey: false,
  });
  const history = await screen.findByRole('region', { name: en.com_ui_plugins_version_history });
  expect(history.textContent).toContain('Improved fixture documentation');
  fireEvent.click(
    within(history).getAllByRole('button', { name: en.com_ui_plugins_view_version })[1],
  );
  await screen.findByRole('heading', { level: 3, name: 'Documentation 2.0.0' });
  expect(screen.getByRole('combobox', { name: en.com_ui_plugins_version }).textContent).toBe(
    '2.0.0',
  );
  expect(dataService.getPluginMarketFiles).toHaveBeenLastCalledWith(
    'fixture-plugin',
    '2.0.0',
    expect.anything(),
  );
  expect(dataService.installPersonalPlugin).not.toHaveBeenCalled();
  expect(dataService.changePersonalPlugin).not.toHaveBeenCalled();
});

test.each(['zh-Hans', 'en'])(
  '%s labels upstream publisher identities on cards and details',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    const publisher = 'user_00200da2';
    const item = { ...metadata, publisher };
    dataService.searchPluginMarket.mockResolvedValue({
      items: [item],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    dataService.getPluginMarketDetail.mockResolvedValue({
      item,
      versions: [{ version: '1.0.0', versionId: 1, changelog: '' }],
    });
    await show(language);
    const card = await screen.findByRole('button', { name: /测试插件 Fixture/ });
    const label = copy.com_ui_plugins_publisher_value.replace('{{publisher}}', publisher);
    expect(within(card).getByText(label).title).toBe(label);
    fireEvent.click(card);
    await screen.findByRole('heading', { level: 1, name: metadata.name });
    await screen.findByText(label);
    const info = screen.getByRole('region', { name: copy.com_ui_plugins_information });
    expect(within(info).getByText(copy.com_ui_plugins_publisher).tagName).toBe('DT');
    expect(within(info).getByText(publisher).tagName).toBe('DD');
  },
);

test.each(['zh-Hans', 'en'])(
  '%s displays SkillHub counters and real zero in both market cards and details',
  async (language) => {
    const copy = language === 'en' ? en : zh;
    await show(language);
    const card = await screen.findByRole('button', { name: /测试插件 Fixture/ });
    const full = new Intl.NumberFormat(language).format(metadata.downloads);
    expect(
      within(card).getByTitle(`SkillHub · ${copy.com_ui_plugins_downloads}: ${full}`),
    ).toBeTruthy();
    expect(within(card).getByTitle(`SkillHub · ${copy.com_ui_plugins_stars}: 0`)).toBeTruthy();
    fireEvent.click(card);
    await screen.findByRole('heading', { level: 1, name: metadata.name });
    expect(screen.getByTitle(`SkillHub · ${copy.com_ui_plugins_downloads}: ${full}`)).toBeTruthy();
    const information = screen.getByRole('region', { name: copy.com_ui_plugins_information });
    expect(within(information).getByText('SkillHub').tagName).toBe('DD');
    expect(within(information).getByText(copy.com_ui_plugins_market_updated_at).tagName).toBe('DT');
  },
);

test('missing statistics stay unavailable instead of becoming fictitious zero downloads', async () => {
  dataService.searchPluginMarket.mockResolvedValue({
    items: [{ ...metadata, downloads: undefined, stars: undefined }],
    total: 1,
    page: 1,
    pageSize: 20,
  });
  await show('en');
  const card = await screen.findByRole('button', { name: /测试插件 Fixture/ });
  const metric = within(card).getByTitle(
    `SkillHub · Downloads: ${en.com_ui_plugins_statistics_unavailable}`,
  );
  expect(metric.textContent).toContain('—');
});

test('server-side sort preserves filters, resets pagination and manual refresh discovers a new public entry', async () => {
  dataService.searchPluginMarket.mockResolvedValue({
    items: [metadata],
    total: 60,
    page: 1,
    pageSize: 20,
  });
  await show('en');
  await screen.findByRole('button', { name: /测试插件 Fixture/ });
  fireEvent.change(screen.getByLabelText(en.com_ui_plugins_search), {
    target: { value: 'fixture' },
  });
  fireEvent.submit(screen.getByLabelText(en.com_ui_plugins_search).closest('form'));
  fireEvent.keyDown(screen.getByRole('combobox', { name: en.com_ui_plugins_category }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name: '测试分类', exact: true }));
  await waitFor(() =>
    expect(dataService.searchPluginMarket).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyword: 'fixture', category: 'fixture' }),
      expect.anything(),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: en.com_ui_plugins_next }));
  await waitFor(() =>
    expect(dataService.searchPluginMarket).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
      expect.anything(),
    ),
  );
  fireEvent.keyDown(screen.getByRole('combobox', { name: en.com_ui_plugins_sort }), {
    key: 'Enter',
  });
  fireEvent.click(
    await screen.findByRole('option', { name: en.com_ui_plugins_sort_downloads, exact: true }),
  );
  await waitFor(() =>
    expect(dataService.searchPluginMarket).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: 1,
        keyword: 'fixture',
        category: 'fixture',
        sortBy: 'downloads',
      }),
      expect.anything(),
    ),
  );
  dataService.searchPluginMarket.mockResolvedValue({
    items: [{ ...metadata, externalId: 'new-entry', name: 'New public fixture entry' }],
    total: 1,
    page: 1,
    pageSize: 20,
  });
  fireEvent.click(screen.getByRole('button', { name: en.com_ui_plugins_refresh_market }));
  await screen.findByRole('button', { name: /New public fixture entry/ });
  expect(dataService.installPersonalPlugin).not.toHaveBeenCalled();
  expect(dataService.changePersonalPlugin).not.toHaveBeenCalled();
});

test('market checks for updates while visible; hidden views and My Skills do not poll or upgrade installations', async () => {
  jestApi.useFakeTimers();
  focusManager.setFocused(true);
  await show('en');
  await screen.findByRole('button', { name: /测试插件 Fixture/ });
  expect(dataService.searchPluginMarket).toHaveBeenCalledTimes(1);
  await act(async () => {
    jestApi.advanceTimersByTime(60000);
  });
  await waitFor(() => expect(dataService.searchPluginMarket).toHaveBeenCalledTimes(2));
  focusManager.setFocused(false);
  await act(async () => {
    jestApi.advanceTimersByTime(120000);
  });
  expect(dataService.searchPluginMarket).toHaveBeenCalledTimes(2);
  await act(async () => {
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(dataService.searchPluginMarket).toHaveBeenCalledTimes(3));
  fireEvent.click(screen.getByRole('button', { name: en.com_ui_plugins_my, exact: true }));
  await act(async () => {
    jestApi.advanceTimersByTime(120000);
  });
  expect(dataService.searchPluginMarket).toHaveBeenCalledTimes(3);
  expect(dataService.installPersonalPlugin).not.toHaveBeenCalled();
  expect(dataService.changePersonalPlugin).not.toHaveBeenCalled();
});
