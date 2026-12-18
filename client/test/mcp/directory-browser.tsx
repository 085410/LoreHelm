import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, RouterProvider, useNavigate, useLocation } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';
import Directory from '../../src/components/MCP/Directory';
import WorkflowsView from '../../src/components/BusinessSkills/Workflows/View';
import useSideNavLinks from '../../src/hooks/Nav/useSideNavLinks';
import useLocalize from '../../src/hooks/useLocalize';
import en from '../../src/locales/en/translation.json';
import zh from '../../src/locales/zh-Hans/translation.json';
import '../../src/style.css';
void i18next.init({
  lng: 'zh-Hans',
  fallbackLng: 'en',
  initImmediate: false,
  resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
  interpolation: { escapeValue: false },
});
function App() {
  const links = useSideNavLinks({
    keyProvided: true,
    endpointsConfig: {},
    includeHidePanel: false,
  });
  const localize = useLocalize();
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <div className="flex h-dvh bg-surface-primary text-text-primary">
      <aside className="hidden w-56 shrink-0 border-r border-border-light bg-surface-secondary p-3 md:block">
        <div className="px-3 py-5 text-xl font-bold">LoreHelm</div>
        {links.map(({ id, title, icon: Icon, onClick, isActive }) => (
          <button
            key={id}
            type="button"
            className={`my-1 flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm ${isActive ? 'bg-surface-tertiary font-semibold' : ''}`}
            onClick={id === 'skills-directory' ? () => navigate('/skills') : onClick}
          >
            <Icon className="size-4" />
            {localize(title)}
          </button>
        ))}
        <p className="mt-8 px-3 text-xs leading-5 text-text-secondary">
          隔离验收环境
          <br />
          真实授权 / 数据库 / MCP SDK
          <br />
          合成数据 · 普通用户
        </p>
      </aside>
      <div className="min-h-0 min-w-0 flex-1">
        {location.pathname === '/rateweave' ? <WorkflowsView scope="TENANT" /> : <Directory />}
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  <I18nextProvider i18n={i18next}>
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={createBrowserRouter([{path:'*',element:<App />}])} />
    </QueryClientProvider>
  </I18nextProvider>,
);
