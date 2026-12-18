import {
  Compass,
  CalendarClock,
  Bot,
  CloudCog,
  Users,
  Workflow,
  ShieldCheck,
  Landmark,
  Radio,
  ArrowLeft,
} from 'lucide-react';
import { Button, MCPIcon } from '@lorehelm/client';
import Guide from './brand/Guide';
import { useLocation, useNavigate } from 'react-router-dom';
import AccountSettings from '~/components/Nav/AccountSettings';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import OntologyIcon from '~/components/RemoteKnowledge/Icon';
import { useAuthContext, useLocalize } from '~/hooks';
import useWorkspaceResourceTitle from '~/hooks/Nav/useWorkspaceResourceTitle';

const pages = [
  ['/automations', 'com_ui_automations', 'com_ui_automations_description'],
  ['/assistants', 'com_ui_agent_applications', 'com_ui_agent_creation_description'],
  ['/business-skills', 'com_ui_business_skills', 'com_ui_agent_rateweave_description'],
  ['/rateweave', 'com_ui_agent_mode_workflow', 'com_ui_agent_workflow_description'],
  ['/skills', 'com_ui_mcp_directory', 'com_ui_mcp_directory_description'],
  ['/mcp', 'com_ui_mcp_brand_name', 'com_ui_mcp_center_description'],
  ['/integrations/api', 'com_ui_integration_api', 'com_ui_integrations_description'],
  ['/model-services', 'com_ui_model_services', 'com_ui_model_services_description'],
  ['/tenant-management', 'com_ui_tenant_management', 'com_ui_workspace_accounts_description'],
  ['/permissions', 'com_ui_permission_management', 'com_ui_permission_management_description'],
  [
    '/official-platform',
    'com_ui_official_platform_management',
    'com_ui_official_platform_description',
  ],
  ['/admin/tenants', 'com_ui_tenants', 'com_ui_workspace_accounts_description'],
  ['/admin/users', 'com_ui_users', 'com_ui_workspace_accounts_description'],
  [
    '/admin/mcp-permissions',
    'com_ui_mcp_permissions',
    'com_ui_mcp_organization_management_description',
  ],
  ['/admin/mcp-products', 'com_ui_mcp_service_catalog', 'com_ui_workspace_mcp_catalog_description'],
  ['/knowledge', 'com_ui_knowledge_base', 'com_ui_workspace_knowledge_description'],
  ['/remote-knowledge', 'com_ui_remote_knowledge', 'com_ui_remote_knowledge_description'],
] as const;

export default function Header() {
  const localize = useLocalize();
  const resourceTitle = useWorkspaceResourceTitle();
  const { user } = useAuthContext();
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const isIntegrationDetail =
    pathname === '/integrations/api' && Boolean(new URLSearchParams(search).get('channel'));
  const isChat = pathname === '/c' || pathname.startsWith('/c/');
  const isRateWeaveDomain =
    pathname === '/business-skills' || pathname.startsWith('/business-skills/');
  const page = pages.find(([path]) => pathname === path || pathname.startsWith(`${path}/`));
  const PageIcon =
    (
      [
        ['/assistants', Bot],
        ['/automations', CalendarClock],
        ['/business-skills', Workflow],
        ['/rateweave', Workflow],
        ['/mcp', MCPIcon],
        ['/integrations/api', Radio],
        ['/model-services', CloudCog],
        ['/remote-knowledge', OntologyIcon],
        ['/tenant-management', Users],
        ['/permissions', ShieldCheck],
        ['/official-platform', Landmark],
        ['/admin', Users],
      ] as const
    ).find(([path]) => pathname.startsWith(path))?.[1] ?? Compass;
  if (isChat) return null;
  return (
    <header className="rate-app-header">
      <div className="rate-app-heading">
        <span className="md:hidden">
          <OpenSidebar />
        </span>
        {page && (
          <>
            {isIntegrationDetail && (
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label={localize('com_ui_back')}
                onClick={() => {
                  const params = new URLSearchParams(search);
                  params.delete('channel');
                  const remaining = params.toString();
                  navigate({ pathname, search: remaining ? `?${remaining}` : '', hash });
                }}
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </Button>
            )}
            <span
              className={
                isRateWeaveDomain ? 'rate-page-emblem rateweave-page-emblem' : 'rate-page-emblem'
              }
            >
              <PageIcon aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="rate-app-title">
                {resourceTitle(
                  user?.isTenantAdministrator && page[0] === '/assistants'
                    ? 'com_ui_tenant_agent_applications'
                    : user?.isTenantAdministrator && page[0] === '/mcp'
                      ? 'com_ui_tenant_mcp_center'
                      : page[1],
                )}
              </h1>
              <p className="rate-app-description">{localize(page[2])}</p>
            </div>
          </>
        )}
      </div>
      <div className="rate-header-actions">
        <Guide />
        <AccountSettings />
      </div>
    </header>
  );
}
