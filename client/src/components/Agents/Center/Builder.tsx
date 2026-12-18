import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Spinner, useToastContext } from '@lorehelm/client';
import { Permissions, PermissionTypes, WORKFLOW_MAINTENANCE } from '@lorehelm/data-provider';
import { useHasAccess, useLocalize, useSelectAgent } from '~/hooks';
import { useAgentManagementQuery } from '~/data-provider';
import useAgentEditor from '~/hooks/Agents/useAgentEditor';
import WorkbenchEditor from './WorkbenchEditor';
import Creation from './Creation';
import RateWeaveEditor from './RateWeaveEditor';
import WorkbenchShell from './WorkbenchShell';
import './style.css';

export default function Builder() {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const scope =
    params.get('scope') ?? (params.get('mode') === 'organization' ? 'organization' : undefined);
  const close = () =>
    navigate(scope ? `/assistants?scope=${encodeURIComponent(scope)}` : '/assistants');
  const { agentId } = useParams<{ agentId: string }>();
  const management = useAgentManagementQuery({ enabled: !agentId });
  const { agentQuery, canEdit, isLoading, loadFailed } = useAgentEditor(agentId);
  const { onSelect } = useSelectAgent();
  const { showToast } = useToastContext();
  const hasUse = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.USE,
  });
  const chat = async () => {
    if (!agentQuery.data) return;
    try {
      await onSelect(agentQuery.data.id, agentQuery.data);
    } catch (error) {
      if (error instanceof Error && 'silent' in error && error.silent) return;
      showToast({ status: 'error', message: localize('com_ui_agent_start_chat_error') });
    }
  };
  if ((!agentId && management.isInitialLoading) || isLoading)
    return (
      <WorkbenchShell title={localize('com_ui_agents_workspace')} onClose={close}>
        <Spinner className="mx-auto my-16 size-7" />
      </WorkbenchShell>
    );
  if (!agentId)
    return (management.data?.personal ?? hasUse) ? (
      <Creation />
    ) : (
      <p className="p-6">{localize('com_ui_access_denied')}</p>
    );
  if (loadFailed || !agentQuery.data)
    return (
      <WorkbenchShell title={localize('com_ui_agents_workspace')} onClose={close}>
        <div className="space-y-4 text-sm">
          <p>{localize('com_ui_agent_configuration_load_error')}</p>
          <Button
            variant="outline"
            disabled={agentQuery.isFetching}
            onClick={() => agentQuery.refetch()}
          >
            {localize('com_ui_retry')}
          </Button>
        </div>
      </WorkbenchShell>
    );
  const workflowUnavailable = WORKFLOW_MAINTENANCE && agentQuery.data.workflowRequired === true;
  if (canEdit && agentQuery.data.sourceType !== 'PLATFORM_MANAGED') {
    if (agentQuery.data.workflowRequired !== true)
      return <RateWeaveEditor key={agentId} agent={agentQuery.data} />;
    const canvas = `/rateweave?assistantId=${encodeURIComponent(agentQuery.data.id)}`;
    if (!workflowUnavailable && params.get('focus') === 'debug') {
      return (
        <WorkbenchEditor
          key={agentId}
          agent={agentQuery.data}
          onChat={() => void chat()}
          debugOnly
          onDebugClose={() => navigate(canvas, { replace: true })}
        />
      );
    }
    return <Navigate to={canvas} replace />;
  }
  return (
    <WorkbenchShell
      title={agentQuery.data.name ?? localize('com_ui_agent_unnamed')}
      status={localize('com_ui_agents_readonly')}
      onClose={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {localize('com_ui_close')}
          </Button>
          {!workflowUnavailable && (
            <Button variant="outline" onClick={() => void chat()}>
              {localize('com_ui_agent_open_chat')}
            </Button>
          )}
        </>
      }
    >
      <p className="text-xs leading-6 text-text-secondary">
        {workflowUnavailable
          ? localize('com_ui_workflow_maintenance')
          : localize(
              'com_ui_agents_readonly_help',
              /^zh(?:-|$)/i.test(i18n?.language ?? '')
                ? {
                    defaultValue: '你可以查看此智能体并开始对话。只有创建者可以编辑。',
                    fallbackLng: [],
                  }
                : undefined,
            )}
      </p>
      {!workflowUnavailable &&
      agentQuery.data.sourceType === 'PLATFORM_MANAGED' &&
      agentQuery.data.workflowRequired === true ? (
        <p className="rounded-lg border border-border-light p-3 text-xs leading-6">
          {localize('com_ui_agent_official_migration_help')}
        </p>
      ) : null}
      <p className="text-sm leading-7">{agentQuery.data.description}</p>
      <section className="space-y-3 rounded-xl border border-border-light p-4">
        <h2 className="text-sm font-semibold">{localize('com_ui_agents_greeting')}</h2>
        <p className="whitespace-pre-wrap text-sm leading-7">{agentQuery.data.greeting}</p>
        {!workflowUnavailable &&
          agentQuery.data.conversation_starters?.map((text, index) => (
            <button
              key={index}
              type="button"
              className="block w-full rounded-md border border-border-light px-3 py-2 text-left text-xs"
              onClick={() => void chat()}
            >
              {text}
            </button>
          ))}
      </section>
    </WorkbenchShell>
  );
}
