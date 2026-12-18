import { Link, useLocation } from 'react-router-dom';
import { ArrowUpRight, MessageSquare, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@lorehelm/client';
import { WORKFLOW_MAINTENANCE } from '@lorehelm/data-provider';
import type { Agent, TAgentInventoryItem } from '@lorehelm/data-provider';
import type { ReactNode } from 'react';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import { useAuthContext, useLocalize } from '~/hooks';
import { getAgentAvatarUrl } from '~/utils/agents';
import { renderAgentAvatar } from '~/utils';
import { getAssistantAuthorLabel, getAssistantProvenance } from './utils';
import Badge from './Badge';

type CardAgent =
  | Pick<Agent, 'id' | 'name' | 'description' | 'avatar' | 'author' | 'authorName' | 'sourceType'>
  | Pick<
      TAgentInventoryItem,
      'id' | 'name' | 'description' | 'avatar' | 'author' | 'authorName' | 'sourceType'
    >;

export default function Card({
  agent,
  canEdit,
  href,
  onChat,
  onDelete,
  actions,
}: {
  agent: CardAgent & { workbench?: Agent['workbench']; workflowRequired?: boolean };
  canEdit?: boolean;
  href?: string;
  onChat?: () => void;
  onDelete?: () => void;
  actions?: ReactNode;
}) {
  const localize = useLocalize();
  const location = useLocation();
  const { user } = useAuthContext();
  const owned =
    Boolean(user?.id && agent.author === user.id) && agent.sourceType !== 'PLATFORM_MANAGED';
  const editable = canEdit ?? owned;
  const workflow = agent.workflowRequired === true || Boolean(agent.workbench);
  const workflowUnavailable = WORKFLOW_MAINTENANCE && workflow;
  const chat = workflowUnavailable ? undefined : onChat;
  const targetPath =
    href ??
    (workflow && (!workflowUnavailable || editable)
      ? `/rateweave?assistantId=${encodeURIComponent(agent.id)}`
      : `/assistants/${encodeURIComponent(agent.id)}/edit`);
  const target = targetPath.includes('?') ? targetPath : targetPath + location.search;
  let statusKey:
    | 'com_ui_workbench_previous'
    | 'com_ui_workbench_published'
    | 'com_ui_workbench_draft'
    | 'com_ui_rw_unpublished_changes'
    | 'com_ui_agent_status_migration' = 'com_ui_workbench_previous';
  if (agent.workbench) statusKey = 'com_ui_workbench_draft';
  if (agent.workbench?.status === 'PUBLISHED') statusKey = 'com_ui_workbench_published';
  if (
    agent.workbench?.status === 'PUBLISHED' &&
    agent.workbench.draftRevision !== undefined &&
    agent.workbench.draftRevision !== agent.workbench.publishedRevision
  )
    statusKey = 'com_ui_rw_unpublished_changes';
  if (agent.workbench?.status === 'MIGRATION_REQUIRED') statusKey = 'com_ui_agent_status_migration';
  const content = (
    <>
      {' '}
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-semibold">
            {agent.name || localize('com_ui_agent_unnamed')}
          </h3>
          <p className="mt-2 line-clamp-2 min-h-9 break-words text-xs leading-5 text-text-secondary">
            {agent.description || localize('com_ui_agents_no_description')}
          </p>
        </div>
        <div className="shrink-0">
          {renderAgentAvatar(agent, { size: 'sm', showBorder: false, showShadow: false })}
        </div>
      </div>
      <div className="mt-auto flex items-center justify-between gap-2">
        <Badge
          className="rateweave-card-provenance"
          provenance={getAssistantProvenance(agent, user?.id)}
        />
        <span className="text-[10px] text-text-secondary">
          {localize(workflow ? 'com_ui_agent_mode_workflow' : 'com_ui_agent_mode_rateweave')}
          {workflow
            ? ` · ${localize(workflowUnavailable ? 'com_ui_workflow_maintenance' : statusKey)}`
            : ''}
        </span>
      </div>
    </>
  );
  const bodyClass =
    'rateweave-agent-card-link relative z-10 flex min-h-[128px] min-w-0 flex-1 flex-col gap-3 p-4 text-left';
  const bodyLabel = localize('com_ui_agents_open_named', {
    0: agent.name || localize('com_ui_agent_unnamed'),
  });
  const authorLabel = getAssistantAuthorLabel(agent, localize);
  return (
    <article
      className="rateweave-agent-card rate-ui-card resource-card-surface relative isolate flex min-w-0 flex-col overflow-hidden"
      data-testid="my-assistant-card"
    >
      <ResourceCardBackdrop avatar={getAgentAvatarUrl(agent) ?? undefined} />
      {!editable && chat ? (
        <button type="button" className={bodyClass} onClick={chat} aria-label={bodyLabel}>
          {content}
        </button>
      ) : (
        <Link to={target} className={bodyClass} aria-label={bodyLabel}>
          {content}
        </Link>
      )}
      <footer className="relative z-10 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border-light px-3 py-2.5">
        <div className="min-w-[min(18%,5rem)] shrink-0">
          {actions ??
            (editable || !onChat ? (
              <Link
                to={target}
                className="rateweave-agent-action inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-text-secondary"
              >
                {editable ? (
                  <Pencil className="size-3.5" aria-hidden="true" />
                ) : (
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                )}
                {localize(editable ? 'com_ui_agents_edit' : 'com_ui_agents_open')}
              </Link>
            ) : (
              <span className="text-[10px] text-text-secondary">
                {localize('com_ui_agents_readonly')}
              </span>
            ))}
        </div>
        <span
          className="min-w-0 flex-[1_1_4rem] truncate text-xs text-text-secondary"
          title={authorLabel}
        >
          {authorLabel}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {chat ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="rateweave-agent-chat h-8 gap-1.5 px-2 text-xs"
              disabled={
                Boolean(agent.workbench) &&
                (agent.workbench?.status === 'MIGRATION_REQUIRED' ||
                  (!agent.workbench?.publishedRevision && agent.workbench?.status !== 'PUBLISHED'))
              }
              title={
                agent.workbench?.status === 'MIGRATION_REQUIRED'
                  ? localize('com_ui_agent_status_migration')
                  : undefined
              }
              onClick={chat}
            >
              <MessageSquare className="size-3.5" aria-hidden="true" />
              {localize('com_ui_agent_open_chat')}
            </Button>
          ) : null}
          {onDelete && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="rateweave-agent-more size-8"
                  aria-label={`${agent.name || localize('com_ui_agent_unnamed')} · ${localize('com_ui_more_options')}`}
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                  <Trash2 className="mr-2 size-4" aria-hidden="true" />
                  {localize('com_ui_delete_agent')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </footer>
    </article>
  );
}
