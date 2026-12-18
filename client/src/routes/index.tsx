import { createBrowserRouter, Navigate, Outlet } from 'react-router-dom';
import {
  Login,
  VerifyEmail,
  Registration,
  ResetPassword,
  ApiErrorWatcher,
  TwoFactorScreen,
  RequestPasswordReset,
} from '~/components/Auth';
import { MarketplaceProvider } from '~/components/Agents/MarketplaceContext';
import { ModelAccessGate } from '~/Providers/ModelAccessContext';
import AgentMarketplace from '~/components/Agents/Marketplace';
import KnowledgeView from '~/components/Knowledge/View';
import RemoteKnowledgeView from '~/components/RemoteKnowledge/View';
import { KnowledgeBaseDetail } from '~/components/Knowledge/KnowledgeBases';
import MCPCenter from '~/components/MCP/Center';
import RetiredMarket from '~/components/Agents/Center/RetiredMarket';
import AgentCenter from '~/components/Agents/Center/Center';
import AgentBuilder from '~/components/Agents/Center/Builder';
import Management from '~/components/Admin/Management';
import { OAuthSuccess, OAuthError } from '~/components/OAuth';
import { AuthContextProvider } from '~/hooks/AuthContext';
import WithRum from '~/lib/rum/WithRum';
import RouteErrorBoundary from './RouteErrorBoundary';
import StartupLayout from './Layouts/Startup';
import LoginLayout from './Layouts/Login';
import dashboardRoutes from './Dashboard';
import ChatRoute from './ChatRoute';
import Search from './Search';
import Root from './Root';

const AuthLayout = () => (
  <AuthContextProvider>
    <WithRum>
      <Outlet />
    </WithRum>
    <ApiErrorWatcher />
  </AuthContextProvider>
);


const loadAutomations = () =>
  import('~/components/Automations/View').then((module) => ({ Component: module.default }));

const loadIntegrationsView = () =>
  import('~/components/Integrations').then((m) => ({ Component: m.default }));

const loadModelServicesView = () =>
  import('~/components/ModelServices').then((m) => ({ Component: m.default }));

const loadTenantsView = () =>
  import('~/components/Admin/Tenants').then((m) => ({
    Component: m.default,
  }));

const loadUsersView = () =>
  import('~/components/Admin/Users').then((m) => ({
    Component: m.default,
  }));

const loadTenantManagement = () =>
  import('~/components/Admin/TenantManagement').then((m) => ({
    Component: m.default,
  }));

const loadRateWeave = () =>
  import('~/components/BusinessSkills/Workflows/Page').then((m) => ({ Component: m.default }));

const loadBusinessSkillsView = () =>
  import('~/components/BusinessSkills').then((m) => ({ Component: m.default }));

const baseEl = document.querySelector('base');
const baseHref = baseEl?.getAttribute('href') || '/';

/** RouterProvider holds a location snapshot; replacing its router during HMR must remount it. */
export const routerGeneration: number = (import.meta.hot?.data.routerGeneration ?? 0) + 1;
if (import.meta.hot) {
  import.meta.hot.data.routerGeneration = routerGeneration;
}

export const router = createBrowserRouter(
  [
    {
      path: 'oauth',
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: 'success',
          element: <OAuthSuccess />,
        },
        {
          path: 'error',
          element: <OAuthError />,
        },
      ],
    },
    {
      path: '/',
      element: <StartupLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: 'register',
          element: <Registration />,
        },
        {
          path: 'forgot-password',
          element: <RequestPasswordReset />,
        },
        {
          path: 'reset-password',
          element: <ResetPassword />,
        },
      ],
    },
    {
      path: 'verify',
      element: <VerifyEmail />,
      errorElement: <RouteErrorBoundary />,
    },
    {
      element: <AuthLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: '/',
          element: <LoginLayout />,
          children: [
            {
              path: 'login',
              element: <Login />,
            },
            {
              path: 'login/2fa',
              element: <TwoFactorScreen />,
            },
          ],
        },
        dashboardRoutes,
        {
          path: '/',
          element: <Root />,
          children: [
            {
              index: true,
              element: <Navigate to="/c/new" replace={true} />,
            },
            {
              path: 'c/:conversationId?',
              element: (
                <ModelAccessGate allowSavedConversation>
                  <ChatRoute />
                </ModelAccessGate>
              ),
            },
            {
              path: 'search',
              element: (
                <ModelAccessGate>
                  <Search />
                </ModelAccessGate>
              ),
            },
            {
              path: 'integrations',
              element: <Navigate to="/integrations/api" replace />,
            },
            {
              path: 'integrations/api',
              lazy: loadIntegrationsView,
            },
            {
              path: 'model-services',
              lazy: loadModelServicesView,
            },
            {
              path: 'skills',
              element: <Navigate to="/rateweave" replace />,
            },
            {
              path: 'skills/new',
              element: <Navigate to="/rateweave" replace />,
            },
            {
              path: 'skills/:skillId',
              element: <Navigate to="/rateweave" replace />,
            },
            {
              path: 'skills/:skillId/edit',
              element: <Navigate to="/rateweave" replace />,
            },
            {
              path: 'plugin-hub',
              element: <RetiredMarket />,
            },
            { path: 'automations', lazy: loadAutomations },
            {
              path: 'rateweave',
              lazy: loadRateWeave,
            },
            {
              path: 'business-skills',
              lazy: loadBusinessSkillsView,
            },
            {
              path: 'business-skills/:skillId',
              lazy: loadBusinessSkillsView,
            },
            {
              path: 'mcp',
              element: <MCPCenter />,
            },
            {
              path: 'mcp/servers/:serverId',
              element: <MCPCenter />,
            },
            { path: 'permissions', element: <Management /> },
            { path: 'permissions/mcp', element: <Management /> },
            { path: 'permissions/mcp/:serverId', element: <Management /> },
            { path: 'permissions/agents', element: <Management /> },
            { path: 'permissions/agents/:agentId', element: <Management /> },
            { path: 'permissions/ontology', element: <Management /> },
            { path: 'official-platform', element: <Management platform /> },
            {
              path: 'assistants',
              element: <AgentCenter />,
              children: [
                { path: 'builder', element: <AgentBuilder /> },
                { path: ':agentId/edit', element: <AgentBuilder /> },
                { path: ':agentId', element: <AgentBuilder /> },
              ],
            },
            {
              path: 'remote-knowledge',
              element: <RemoteKnowledgeView />,
            },
            {
              path: 'knowledge',
              element: <KnowledgeView />,
            },
            {
              path: 'knowledge/:knowledgeBaseId',
              element: <KnowledgeBaseDetail />,
            },
            {
              path: 'knowledge/shared/:knowledgeBaseId',
              element: <KnowledgeBaseDetail shared />,
            },
            {
              path: 'knowledge/platform/:knowledgeBaseId',
              element: <KnowledgeBaseDetail platform />,
            },
            {
              path: 'tenant-management',
              lazy: loadTenantManagement,
            },
            {
              path: 'admin/tenants',
              lazy: loadTenantsView,
            },
            {
              path: 'admin/users',
              lazy: loadUsersView,
            },
            {
              path: 'admin/mcp-permissions',
              element: <Navigate replace to="/permissions/mcp" />,
            },
            {
              path: 'admin/mcp-products',
              element: <Navigate replace to="/official-platform?tab=mcp" />,
            },
            {
              path: 'agents',
              element: (
                <MarketplaceProvider>
                  <AgentMarketplace />
                </MarketplaceProvider>
              ),
            },
            {
              path: 'agents/:category',
              element: (
                <MarketplaceProvider>
                  <AgentMarketplace />
                </MarketplaceProvider>
              ),
            },
          ],
        },
      ],
    },
  ],
  { basename: baseHref },
);

if (import.meta.hot) {
  import.meta.hot.dispose(() => router.dispose());
}
