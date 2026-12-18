import React from 'react';
import { Link } from 'lucide-react';
import { OGDialogContent, Button, useToastContext } from '@lorehelm/client';
import { WORKFLOW_MAINTENANCE } from '@lorehelm/data-provider';
import type t from '@lorehelm/data-provider';
import { useLocalize, useSelectAgent } from '~/hooks';
import { renderAgentAvatar } from '~/utils';

interface SupportContact {
  name?: string;
  email?: string;
}

interface AgentWithSupport extends t.Agent {
  support_contact?: SupportContact;
}

interface AgentDetailContentProps {
  agent: AgentWithSupport;
}

/**
 * Dialog content for displaying agent details
 * Used inside OGDialog with OGDialogTrigger for proper focus management
 */
const AgentDetailContent: React.FC<AgentDetailContentProps> = ({ agent }) => {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { onSelect } = useSelectAgent();
  const workflowUnavailable =
    WORKFLOW_MAINTENANCE && (agent.workflowRequired === true || Boolean(agent.workbench));
  /**
   * Navigate to chat with the selected agent
   */
  const handleStartChat = async () => {
    try {
      await onSelect(agent.id, agent);
    } catch (error) {
      if ((error as { silent?: boolean })?.silent) return;
      showToast({ status: 'error', message: localize('com_ui_agent_start_chat_error') });
    }
  };

  /**
   * Copy the agent's shareable link to clipboard
   */
  const handleCopyLink = () => {
    const baseUrl = new URL(window.location.origin);
    const chatUrl = `${baseUrl.origin}/c/new?agent_id=${agent.id}`;
    navigator.clipboard
      .writeText(chatUrl)
      .then(() => {
        showToast({
          message: localize('com_agents_link_copied'),
        });
      })
      .catch(() => {
        showToast({
          message: localize('com_agents_link_copy_failed'),
        });
      });
  };

  const formatContact = () => {
    if (!agent?.support_contact) return null;
    const { name, email } = agent.support_contact;
    if (!name && !email) return null;
    return <span>{[name, email].filter(Boolean).join(' · ')}</span>;
  };

  return (
    <OGDialogContent className="max-h-[90vh] w-11/12 max-w-lg overflow-y-auto">
      {/* Agent avatar */}
      <div className="mt-6 flex justify-center">{renderAgentAvatar(agent, { size: 'xl' })}</div>

      {/* Agent name */}
      <div className="mt-3 text-center">
        <h2 className="text-2xl font-bold text-text-primary">
          {agent?.name || localize('com_agents_loading')}
        </h2>
      </div>

      {/* Contact info */}
      {agent?.support_contact && formatContact() && (
        <div className="mt-1 text-center text-sm text-text-secondary">
          {localize('com_agents_contact')}: {formatContact()}
        </div>
      )}

      {/* Agent description */}
      <div className="mt-4 whitespace-pre-wrap px-6 text-center text-base text-text-primary">
        {agent?.description}
      </div>

      {workflowUnavailable ? (
        <p role="status" className="my-5 px-4 text-center text-sm text-text-secondary">
          {localize('com_ui_workflow_maintenance')}
        </p>
      ) : (
        <div className="mb-4 mt-6 flex justify-center gap-2">
          <Button
            variant="outline"
            size="icon"
            onClick={handleCopyLink}
            title={localize('com_agents_copy_link')}
            aria-label={localize('com_agents_copy_link')}
          >
            <Link className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            variant="submit"
            className="w-full max-w-xs"
            onClick={() => void handleStartChat()}
            disabled={!agent}
          >
            {localize('com_agents_start_chat')}
          </Button>
        </div>
      )}
    </OGDialogContent>
  );
};

export default AgentDetailContent;
