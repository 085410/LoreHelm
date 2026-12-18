import { useMemo } from 'react';
import { ArrowLeft, Bot, Search, UserRoundCheck } from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, Spinner } from '@lorehelm/client';
import type { TAgentInventoryItem } from '@lorehelm/data-provider';
import { useAgentInventoryQuery } from '~/data-provider';
import AssistantAccessDialog from './AssistantAccessDialog';
import { getAssistantAuthorLabel, getAssistantProvenance, sortAssistantsForDisplay } from './utils';
import { useAuthContext, useLocalize } from '~/hooks';
import { cn, renderAgentAvatar } from '~/utils';
import { hasBlockingReadError } from '~/utils/errors';
import Badge from './Badge';

function OrganizationDetail({ agent }: { agent: TAgentInventoryItem }) {
  const localize = useLocalize();
  const { user } = useAuthContext();

  return (
    <section className="lorehelm-content-surface flex min-h-0 flex-1 flex-col gap-5 p-4 md:p-6">
      <div className="flex min-w-0 items-start gap-3 border-b border-border-light pb-5">
        <div className="shrink-0">
          {renderAgentAvatar(agent, { size: 'xs', showBorder: false, showShadow: false })}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="break-words text-lg font-semibold md:text-xl">
              {agent.name || localize('com_ui_agent_unnamed')}
            </h2>
            <Badge provenance={getAssistantProvenance(agent, user?.id)} />
          </div>
          {agent.description ? (
            <p className="mt-1.5 line-clamp-2 break-words text-sm text-text-secondary">
              {agent.description}
            </p>
          ) : null}
          <p className="mt-2 text-xs leading-5 text-text-secondary">
            {localize('com_ui_agent_permissions_direct_help')}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 text-sm font-semibold">
        <UserRoundCheck className="size-4 text-[var(--rate-accent)]" aria-hidden="true" />
        <h3>{localize('com_ui_agent_manage_access')}</h3>
      </div>
      <AssistantAccessDialog key={agent._id} resourceDbId={agent._id} inline />
    </section>
  );
}

export default function Organization() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const { agentId } = useParams<{ agentId: string }>();
  const [params, setParams] = useSearchParams();
  const query = useAgentInventoryQuery();
  const agents = useMemo(
    () => sortAssistantsForDisplay(query.data?.agents ?? []),
    [query.data?.agents],
  );
  const search = params.get('q') ?? '';
  const needle = search.trim().toLocaleLowerCase();
  const shown = agents.filter(
    (agent) =>
      !needle ||
      [agent.name, agent.description].some((text) => text?.toLocaleLowerCase().includes(needle)),
  );
  const selected = agents.find(({ id }) => id === agentId);
  const route = (id?: string) => {
    const searchParams = params.toString();
    return `/permissions/agents${id ? `/${encodeURIComponent(id)}` : ''}${searchParams ? `?${searchParams}` : ''}`;
  };

  if (query.isLoading) {
    return <Spinner className="mx-auto my-16 size-8" />;
  }
  if (hasBlockingReadError(query)) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <p className="text-sm text-text-secondary">
          {localize('com_ui_agent_inventory_load_error')}
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => query.refetch()}
        >
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }
  if (agents.length === 0) {
    return (
      <div className="flex min-h-80 flex-col items-center justify-center gap-3 rounded-xl border border-border-light text-text-secondary">
        <Bot className="size-9" aria-hidden="true" />
        {localize('com_ui_agent_no_organization_assistants')}
      </div>
    );
  }

  return (
    <div
      data-testid="organization-assistants-panel"
      className="grid h-[min(760px,calc(100dvh-12rem))] min-h-[360px] grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl border border-border-light bg-surface-primary shadow-sm md:min-h-[420px] md:grid-cols-[320px_minmax(0,1fr)]"
    >
      <aside
        className={cn(
          'lorehelm-index-surface flex min-h-0 flex-col border-border-light md:border-r',
          selected && 'hidden md:flex',
        )}
        aria-label={localize('com_ui_agent_permissions_list')}
      >
        <div className="border-b border-border-light px-4 py-3 text-sm font-semibold">
          {localize('com_ui_agent_permissions_list')}
          <span className="ml-2 text-xs font-normal text-text-secondary">{agents.length}</span>
        </div>
        <div className="p-2 pb-0">
          <label className="flex items-center gap-2 rounded-lg border border-border-light bg-surface-primary px-3 py-2 text-text-secondary focus-within:bg-[color-mix(in_srgb,var(--rate-accent)_4%,var(--surface-primary))]">
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <input
              type="search"
              value={search}
              maxLength={160}
              aria-label={localize('com_ui_agents_search')}
              placeholder={localize('com_ui_agents_search')}
              onChange={(event) => {
                const next = new URLSearchParams(params);
                if (event.target.value) next.set('q', event.target.value);
                else next.delete('q');
                setParams(next, { replace: true });
              }}
              className="w-full min-w-0 border-0 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-secondary focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
            />
          </label>
        </div>
        <div
          data-testid="organization-assistant-list"
          className="lorehelm-directory-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain p-2"
        >
          {shown.map((agent) => (
            <button
              key={agent.id}
              type="button"
              aria-current={selected?.id === agent.id ? 'page' : undefined}
              className="lorehelm-resource-item flex w-full items-start gap-3 rounded-xl border p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rate-accent)]"
              onClick={() => navigate(route(agent.id))}
            >
              <div className="lorehelm-index-item-avatar shrink-0">
                {renderAgentAvatar(agent, { size: 'xs', showBorder: false, showShadow: false })}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-semibold">
                    {agent.name || localize('com_ui_agent_unnamed')}
                  </span>
                </div>
                {agent.description ? (
                  <p className="mt-1 line-clamp-1 text-xs leading-5 text-text-secondary">
                    {agent.description}
                  </p>
                ) : null}
                <p className="mt-1 truncate text-xs text-text-secondary">
                  {getAssistantAuthorLabel(agent, localize)}
                </p>
                <Badge
                  provenance={getAssistantProvenance(agent, user?.id)}
                  className="!top-0 mt-1"
                />
              </div>
            </button>
          ))}
          {shown.length === 0 ? (
            <p className="p-4 text-center text-sm text-text-secondary">
              {localize('com_ui_agent_permissions_no_matches')}
            </p>
          ) : null}
        </div>
      </aside>
      {selected ? (
        <div className="flex min-h-0 min-w-0 flex-col">
          <div className="shrink-0 border-b border-border-light p-2 md:hidden">
            <Button type="button" variant="ghost" onClick={() => navigate(route())}>
              <ArrowLeft className="size-4" aria-hidden="true" />
              {localize('com_ui_back')}
            </Button>
          </div>
          <OrganizationDetail key={selected.id} agent={selected} />
        </div>
      ) : (
        <div className="hidden flex-col items-center justify-center gap-3 p-8 text-center text-text-secondary md:flex">
          <UserRoundCheck className="size-8" aria-hidden="true" />
          <p className="text-sm">{localize('com_ui_agent_permissions_select')}</p>
        </div>
      )}
    </div>
  );
}
