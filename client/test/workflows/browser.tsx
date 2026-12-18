import { RecoilRoot } from 'recoil';
import store from '../../src/store/user';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, RouterProvider, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';
import Center from '../../src/components/Agents/Center/Center';
import Builder from '../../src/components/Agents/Center/Builder';
import WorkflowsView from '../../src/components/BusinessSkills/Workflows/View';
import WorkflowBinding from '../../src/components/Agents/Center/WorkflowBinding';
import OverlayChecks from '../dialogs/browser';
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
const fixture = (
  window as unknown as {
    __RATEWEAVE_FIXTURE__?: { userId: string; workflowId: string; realApi: boolean };
  }
).__RATEWEAVE_FIXTURE__;
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
function Fixture() {
  const location = useLocation();
  return (
    <div className="flex h-screen flex-col">
      <div className="shrink-0 border-b border-border-light bg-surface-primary px-5 py-3 text-sm text-text-primary">
        <strong>
          {fixture?.realApi
            ? '隔离集成验收 · 真实 API / 执行器 / Sandbox · 受控模型与 MCP'
            : '受控界面验收 · HTTP 接口模拟 · 未调用模型或 MCP'}
        </strong>
        <nav className="mt-2 flex flex-wrap gap-4">
          <Link
            to={`/business-skills?tab=workflows&scope=TENANT&workflowId=${fixture?.workflowId ?? 'f1000000-0000-4000-8000-000000000001'}`}
          >
            工作流画布
          </Link>
          <Link to="/assistants">智能体工作台</Link>
          <Link to="/fixture-overlays">共享控件回归</Link>
          <button
            type="button"
            onClick={() => {
              sessionStorage.setItem('fixture-role', 'admin');
              window.location.href = '/assistants';
            }}
          >
            管理员导航夹具
          </button>
          <button
            type="button"
            onClick={() => {
              sessionStorage.removeItem('fixture-role');
              window.location.href = '/assistants';
            }}
          >
            普通用户夹具
          </button>
        </nav>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {location.pathname === '/fixture-overlays' ? (
          <OverlayChecks />
        ) : location.pathname === '/assistants' || location.pathname.startsWith('/assistants/') ? (
          <Center />
        ) : location.pathname.startsWith('/fixture-chat/') ? (
          <p className="p-8">已打开聊天入口（此界面夹具不执行模型）</p>
        ) : location.pathname === '/assistant' ? (
          <main className="mx-auto w-full max-w-2xl p-6">
            <WorkflowBinding assistantId="fixture-assistant" />
          </main>
        ) : (
          <WorkflowsView scope="TENANT" />
        )}
      </div>
    </div>
  );
}
const router = createBrowserRouter([
  {
    path: '/assistants',
    element: <Fixture />,
    children: [
      { path: 'builder', element: <Builder /> },
      { path: ':agentId/edit', element: <Builder /> },
      { path: ':agentId', element: <Builder /> },
    ],
  },
  { path: '*', element: <Fixture /> },
]);
createRoot(document.getElementById('root')!).render(
  <I18nextProvider i18n={i18next}>
    <RecoilRoot
      initializeState={({ set }) =>
        set(store.user, { id: fixture?.userId ?? 'fixture-author' } as never)
      }
    >
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </RecoilRoot>
  </I18nextProvider>,
);
